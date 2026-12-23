import type { Bounds } from '@fieldnotes/core';
import type {
  FogBase,
  FogDefinitionV1,
  FogChangeEvent,
  FogOperation,
  FogPatch,
  FogRegion,
  FogStateV1,
  FogTileV1,
  FogViewEvent,
  FogViewMode,
} from './types';
import { FOG_TILE_CELLS } from './types';
import {
  rasterizeRegion,
  applyRasterResult,
  validateFogState,
  recommendedFogCellSize,
  encodeBase64,
  createTileBytes,
  canonicalizeFogTile,
  mergeFogTileCells,
  coveredMask,
} from './tile-codec';
import type { FogConcealPayload, FogConcealTile } from './fog-conceal';
import type { FogStamps } from './fog-provenance';
import { baseTileData, fogTileKey, stampChangedCells, stampMaskedCells } from './fog-provenance';
import { FogRegionCommand, FogResetCommand } from './fog-command';
import type { Command } from '@fieldnotes/core';

export type FogIdFactory = () => string;

function defaultIdFactory(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `fog-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface FogManagerOptions {
  idFactory?: FogIdFactory;
  /** Receives fog commands instead of the viewport's undo history. */
  onCommand?: (command: Command) => void;
}

type ChangeListener = (event: FogChangeEvent) => void;
type ViewListener = (event: FogViewEvent) => void;
type CommandListener = (command: Command) => void;
type ConcealListener = (payload: FogConcealPayload) => void;

export class FogManager {
  private state: FogStateV1 | null = null;
  private viewMode: FogViewMode = 'off';
  private readonly idFactory: FogIdFactory;
  private readonly onCommand: ((command: Command) => void) | undefined;
  private readonly changeListeners = new Set<ChangeListener>();
  private readonly viewListeners = new Set<ViewListener>();
  private readonly commandListeners = new Set<CommandListener>();
  private readonly concealListeners = new Set<ConcealListener>();
  private readonly heldGenerations = new Set<string>();
  // Provenance: commands with serial <= barrier are dead; stamps mark cells changed by others.
  private serial = 0;
  private barrier = 0;
  private lastForeign = 0;
  private readonly stamps: FogStamps = new Map();
  // Cells others hid: a command with serial <= the cell's may cover it but not reveal it.
  private readonly concealed: FogStamps = new Map();
  private revealBarrier = 0;
  constructor(options: FogManagerOptions = {}) {
    this.idFactory = options.idFactory ?? defaultIdFactory;
    this.onCommand = options.onCommand;
  }

  getState(): FogStateV1 | null {
    if (!this.state) return null;
    return {
      definition: { ...this.state.definition, bounds: { ...this.state.definition.bounds } },
      tiles: this.state.tiles.map((t) => ({ ...t })),
    };
  }

  getViewMode(): FogViewMode {
    return this.viewMode;
  }

  initialize(options: { bounds: Bounds; base?: FogBase; cellSize?: number }): FogStateV1 {
    const base = options.base ?? 'covered';
    const cellSize = options.cellSize ?? recommendedFogCellSize(options.bounds);
    const generation = this.idFactory();

    const newState: FogStateV1 = {
      definition: {
        version: 1,
        generation,
        bounds: { ...options.bounds },
        cellSize,
        tileCells: FOG_TILE_CELLS as 128,
        base,
      },
      tiles: [],
    };
    validateFogState(newState);

    const before = this.state;
    this.state = newState;
    this.heldGenerations.add(generation);

    // Setting up fog where there was none is not undoable: one undo too many would bare the map.
    if (before) this.record((serial) => new FogResetCommand(this, serial, before, newState));
    else this.noteForeign(before, newState);
    this.notifyChange({ kind: 'definition' });

    return structuredClone(newState) as FogStateV1;
  }

  loadState(state: FogStateV1 | null, meta?: { origin?: string }): void {
    const before = this.state;
    this.load(state, meta?.origin);
    this.noteForeign(before, this.state);
    this.notifyChange({
      kind: state === null ? 'disable' : 'definition',
      origin: meta?.origin,
    });
  }

  /** Restores a historical visual state without reusing its causal generation id. */
  restoreHistoryState(state: FogStateV1 | null): void {
    this.loadState(this.withFreshGeneration(state));
  }

  /** @internal Replays a reset command's state unless another change came after the command. */
  replayState(serial: number, to: FogStateV1 | null): void {
    if (serial <= Math.max(this.barrier, this.lastForeign)) {
      // Older commands die too, or they could reveal cells the refused reset covered.
      this.barrier = Math.max(this.barrier, serial);
      return;
    }
    this.load(this.withFreshGeneration(to), undefined);
    this.notifyChange({ kind: to === null ? 'disable' : 'definition', origin: undefined });
  }

  /** @internal Replays a region command's cells, skipping cells another change touched since. */
  replayTiles(serial: number, from: readonly FogTileV1[], to: readonly FogTileV1[]): void {
    const state = this.state;
    if (!state || serial <= this.barrier) return;
    const base = baseTileData(state);
    const current = new Map(state.tiles.map((t) => [fogTileKey(t.x, t.y), t.data]));
    const previous = new Map(from.map((t) => [fogTileKey(t.x, t.y), t.data]));
    const changed: FogTileV1[] = [];
    const masks: FogConcealTile[] = [];
    for (const tile of to) {
      const key = fogTileKey(tile.x, tile.y);
      const now = current.get(key) ?? base;
      const before = previous.get(key) ?? base;
      const merged = mergeFogTileCells(
        now,
        before,
        tile.data,
        serial,
        this.stamps.get(key),
        this.concealed.get(key),
        serial <= this.revealBarrier,
      );
      // Canonicalizing clips the tile to the current bounds; a tile wholly outside becomes base.
      const data =
        canonicalizeFogTile({ x: tile.x, y: tile.y, data: merged }, state.definition)?.data ?? base;
      if (data !== now) changed.push({ x: tile.x, y: tile.y, data });
      const mask = coveredMask(before, tile.data);
      if (mask) masks.push({ x: tile.x, y: tile.y, mask });
    }
    if (changed.length > 0) {
      this.state = applyRasterResult(state, { changed, noop: false });
      this.notifyChange({ kind: 'tiles', tiles: changed.map((t) => ({ x: t.x, y: t.y })) });
    }
    if (masks.length > 0) this.notifyConceal(state.definition.generation, masks);
  }

  /** @internal Keeps every command from revealing the masked cells another game master hid. */
  noteConcealed(generation: string, tiles: readonly FogConcealTile[]): void {
    const definition = this.state?.definition;
    if (definition?.generation !== generation) return;
    this.lastForeign = this.serial;
    if (!stampMaskedCells(this.concealed, tiles, definition, this.serial)) this.sealReveals();
  }

  /** @internal Lets every existing command cover cells but never reveal them; resets stop working. */
  sealReveals(): void {
    this.revealBarrier = this.serial;
    this.lastForeign = this.serial;
  }

  /** @internal Receives the cells each local hide, undo or redo covers or would cover. */
  onConceal(listener: ConcealListener): () => void {
    this.concealListeners.add(listener);
    return () => this.concealListeners.delete(listener);
  }

  setBounds(bounds: Bounds): void {
    if (!this.state) return;
    const def = this.state.definition;
    if (sameBounds(bounds, def.bounds)) return;
    validateFogState({
      definition: { ...def, bounds: { ...bounds } },
      tiles: [],
    });

    const shrinks = !containsBounds(bounds, def.bounds);
    const nextDefinition = {
      ...def,
      bounds: { ...bounds },
      generation: shrinks ? this.idFactory() : def.generation,
    };
    const tiles = this.state.tiles.flatMap((tile) => {
      const tileWorldX = tile.x * FOG_TILE_CELLS * def.cellSize;
      const tileWorldY = tile.y * FOG_TILE_CELLS * def.cellSize;
      const tileWorldW = FOG_TILE_CELLS * def.cellSize;
      const tileWorldH = FOG_TILE_CELLS * def.cellSize;
      const intersects = !(
        tileWorldX + tileWorldW <= bounds.x ||
        tileWorldY + tileWorldH <= bounds.y ||
        tileWorldX >= bounds.x + bounds.w ||
        tileWorldY >= bounds.y + bounds.h
      );
      if (!intersects) return [];
      const canonical = canonicalizeFogTile(tile, nextDefinition);
      return canonical ? [canonical] : [];
    });

    const before = this.state;
    const after = { definition: nextDefinition, tiles };
    this.state = after;
    this.heldGenerations.add(nextDefinition.generation);

    this.record((serial) => new FogResetCommand(this, serial, before, after));
    this.notifyChange({ kind: 'definition' });
  }

  reset(base: FogBase): void {
    if (!this.state) return;

    const before = this.state;
    const generation = this.idFactory();

    const after = { definition: { ...this.state.definition, base, generation }, tiles: [] };
    this.state = after;
    this.heldGenerations.add(generation);

    this.record((serial) => new FogResetCommand(this, serial, before, after));
    this.notifyChange({ kind: 'reset' });
  }

  disable(): void {
    if (!this.state) return;

    const before = this.state;
    this.state = null;

    this.record((serial) => new FogResetCommand(this, serial, before, null));
    this.notifyChange({ kind: 'disable' });
  }

  setViewMode(mode: FogViewMode): void {
    if (mode === this.viewMode) return;
    this.viewMode = mode;
    this.notifyView({ mode });
  }

  applyRegion(region: FogRegion, operation: FogOperation): void {
    if (!this.state) return;

    const { generation } = this.state.definition;
    const result = rasterizeRegion(this.state, region, operation);
    if (!result.noop) {
      const before = this.collectTiles(result.changed);
      this.state = applyRasterResult(this.state, result);
      this.record((serial) => new FogRegionCommand(this, serial, before, result.changed));
      this.notifyChange({
        kind: 'tiles',
        tiles: result.changed.map((t) => ({ x: t.x, y: t.y })),
      });
    }
    if (result.masks?.length) this.notifyConceal(generation, result.masks);
  }

  applyPatchDirect(patch: FogPatch, meta?: { origin?: string }): void {
    if (!this.state) return;

    const before = this.state;
    this.state = applyRasterResult(before, { changed: patch.tiles, noop: false });
    this.noteForeign(before, this.state);
    this.notifyChange({
      kind: 'tiles',
      tiles: patch.tiles.map((t) => ({ x: t.x, y: t.y })),
      origin: meta?.origin,
    });
  }

  applyTilesDirect(tiles: readonly FogTileV1[]): void {
    if (!this.state) return;

    const before = this.state;
    this.state = applyRasterResult(before, { changed: tiles, noop: false });
    this.noteForeign(before, this.state);
    this.notifyChange({
      kind: 'tiles',
      tiles: tiles.map((t) => ({ x: t.x, y: t.y })),
    });
  }

  on(event: 'change', listener: ChangeListener): () => void;
  on(event: 'view', listener: ViewListener): () => void;
  on(event: 'command', listener: CommandListener): () => void;
  on(
    event: 'change' | 'view' | 'command',
    listener: ChangeListener | ViewListener | CommandListener,
  ): () => void {
    if (event === 'command') {
      const l = listener as CommandListener;
      this.commandListeners.add(l);
      return () => this.commandListeners.delete(l);
    }
    if (event === 'change') {
      const l = listener as ChangeListener;
      this.changeListeners.add(l);
      return () => this.changeListeners.delete(l);
    }
    const l = listener as ViewListener;
    this.viewListeners.add(l);
    return () => this.viewListeners.delete(l);
  }

  dispose(): void {
    this.changeListeners.clear();
    this.viewListeners.clear();
    this.commandListeners.clear();
    this.concealListeners.clear();
  }

  private load(state: FogStateV1 | null, origin: string | undefined): void {
    if (state === null) {
      this.state = null;
      return;
    }
    validateFogState(state);
    const next = structuredClone(state) as FogStateV1;
    const local = origin === undefined || origin === 'local';
    // A local load must not reuse a generation whose peers hold tiles it cannot replace.
    this.state =
      local && this.reusesGeneration(next.definition)
        ? { ...next, definition: { ...next.definition, generation: this.idFactory() } }
        : next;
    this.heldGenerations.add(this.state.definition.generation);
  }

  private withFreshGeneration(state: FogStateV1 | null): FogStateV1 | null {
    if (state === null) return null;
    return {
      definition: { ...state.definition, generation: this.idFactory() },
      tiles: state.tiles,
    };
  }

  private record(make: (serial: number) => Command): void {
    this.serial += 1;
    const command = make(this.serial);
    if (this.onCommand) {
      this.onCommand(command);
      return;
    }
    for (const listener of this.commandListeners) listener(command);
  }

  // A change no command made: a new geometry kills every command, otherwise its cells are stamped.
  private noteForeign(before: FogStateV1 | null, after: FogStateV1 | null): void {
    if (this.serial === 0) return;
    if (
      !before ||
      !after ||
      before.definition.generation !== after.definition.generation ||
      before.definition.base !== after.definition.base ||
      before.definition.cellSize !== after.definition.cellSize
    ) {
      this.barrier = this.serial;
      this.stamps.clear();
      this.concealed.clear();
      return;
    }
    const stamped = stampChangedCells(this.stamps, before, after, this.serial);
    if (stamped || !sameBounds(before.definition.bounds, after.definition.bounds)) {
      this.lastForeign = this.serial;
    }
  }

  private reusesGeneration(next: FogDefinitionV1): boolean {
    const current = this.state?.definition;
    if (current?.generation !== next.generation) return this.heldGenerations.has(next.generation);
    return (
      current.cellSize !== next.cellSize ||
      current.base !== next.base ||
      !containsBounds(next.bounds, current.bounds)
    );
  }

  private collectTiles(changed: readonly FogTileV1[]): FogTileV1[] {
    if (!this.state) return [];
    const result: FogTileV1[] = [];
    for (const c of changed) {
      const existing = this.state.tiles.find((t) => t.x === c.x && t.y === c.y);
      if (existing) {
        result.push(existing);
      } else {
        const baseVal = this.state.definition.base === 'revealed';
        result.push({
          x: c.x,
          y: c.y,
          data: encodeBase64(createTileBytes(baseVal)),
        });
      }
    }
    return result;
  }

  private notifyChange(event: FogChangeEvent): void {
    for (const listener of this.changeListeners) {
      try {
        listener(event);
      } catch {
        // isolated
      }
    }
  }

  private notifyConceal(generation: string, tiles: readonly FogConcealTile[]): void {
    for (const listener of this.concealListeners) {
      try {
        listener({ generation, tiles });
      } catch {
        // isolated
      }
    }
  }

  private notifyView(event: FogViewEvent): void {
    for (const listener of this.viewListeners) {
      try {
        listener(event);
      } catch {
        // isolated
      }
    }
  }
}

function sameBounds(a: Bounds, b: Bounds): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

function containsBounds(outer: Bounds, inner: Bounds): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.w >= inner.x + inner.w &&
    outer.y + outer.h >= inner.y + inner.h
  );
}

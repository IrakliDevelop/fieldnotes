import type {
  ElementStore,
  ToolContext,
  ExtensionElementEnvelope,
  ElementRegistry,
  ConstraintServiceProxy,
} from '@fieldnotes/core';
import type { GridElement } from '../elements/types';
import { createGrid } from '../elements/element-factory';
import { GridConstraintService } from './grid-constraint-service';
import { gridElementTypeDefinition } from './grid-definition';

/** Minimal interface for history recording (matches core's HistoryRecorder). */
export interface HistoryRecorderLike {
  begin(): void;
  commit(): void;
}

export interface GridInfo {
  gridType: 'square' | 'hex';
  hexOrientation: 'pointy' | 'flat';
  cellSize: number;
  cellRadius: number;
}

export interface GridControllerDeps {
  store: ElementStore;
  recorder: HistoryRecorderLike;
  requestRender: () => void;
  getActiveLayerId: () => string;
  /** @deprecated Never read. */
  toolContext?: ToolContext;
  /** @deprecated Never read. */
  defaultGridSize?: number;
  elementRegistry: ElementRegistry;
  constraintService?: ConstraintServiceProxy;
}

export class GridController {
  private readonly listeners = new Set<(info: GridInfo | null) => void>();
  private readonly constraintService: GridConstraintService;
  private mutating = false;
  private lastSent: GridInfo | null;

  constructor(private readonly deps: GridControllerDeps) {
    this.constraintService = new GridConstraintService(() => this.getInfo());
    deps.constraintService?.setImplementation(this.constraintService);
    this.lastSent = this.getInfo();
  }

  add(input: {
    gridType?: 'square' | 'hex';
    hexOrientation?: 'pointy' | 'flat';
    cellSize?: number;
    strokeColor?: string;
    strokeWidth?: number;
    opacity?: number;
  }): string {
    const adapter = this.deps.elementRegistry.getAdapter('vtt:grid');
    if (!adapter) throw new Error('GridController requires the vtt:grid element definition');
    const existing = this.getGridEnvelope();
    const grid = createGrid({ ...input, layerId: this.deps.getActiveLayerId() });
    this.mutate(() => {
      if (existing) this.deps.store.remove(existing.id);
      this.deps.store.add(adapter.wrap(grid));
    });
    return grid.id;
  }

  update(
    updates: Partial<
      Pick<
        GridElement,
        'gridType' | 'hexOrientation' | 'cellSize' | 'strokeColor' | 'strokeWidth' | 'opacity'
      >
    >,
  ): void {
    const envelope = this.getGridEnvelope();
    if (!envelope) return;
    const grid = this.unwrapGrid(envelope);
    if (!grid) return;
    const updated: GridElement = { ...grid, ...updates };
    const adapter = this.deps.elementRegistry.getAdapter('vtt:grid');
    if (!adapter) throw new Error('GridController requires the vtt:grid element definition');
    const wrapped = adapter.wrap(updated);
    const newEnvelope = { ...wrapped, data: { ...envelope.data, ...wrapped.data } };
    this.mutate(() => this.deps.store.update(envelope.id, newEnvelope));
  }

  remove(): void {
    const envelope = this.getGridEnvelope();
    if (!envelope) return;
    this.mutate(() => this.deps.store.remove(envelope.id));
  }

  getInfo(): GridInfo | null {
    const envelope = this.getGridEnvelope();
    if (!envelope) return null;
    const grid = this.unwrapGrid(envelope);
    if (!grid) return null;
    return {
      gridType: grid.gridType,
      hexOrientation: grid.hexOrientation,
      cellSize: grid.cellSize,
      cellRadius: grid.gridType === 'hex' ? grid.cellSize : grid.cellSize / 2,
    };
  }

  onChange(listener: (info: GridInfo | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  syncContext(): void {
    this.notify();
  }

  /** @internal Notifies only when the grid info differs from the last one sent; ignored during add, update and remove. */
  syncIfChanged(): void {
    if (this.mutating) return;
    const info = this.getInfo();
    if (!sameInfo(info, this.lastSent)) this.send(info);
  }

  private mutate(change: () => void): void {
    this.deps.recorder.begin();
    this.mutating = true;
    try {
      change();
    } finally {
      // A throwing change still leaves no open step, and listeners hear what did apply.
      this.deps.recorder.commit();
      this.mutating = false;
      this.deps.requestRender();
      this.notify();
    }
  }

  private getGridEnvelope(): ExtensionElementEnvelope | null {
    const extensionElements = this.deps.store.getElementsByType('extension');
    return (
      extensionElements.find((el) => el.type === 'extension' && el.extensionType === 'vtt:grid') ??
      null
    );
  }

  private unwrapGrid(envelope: ExtensionElementEnvelope): GridElement | null {
    if (
      envelope.extensionType !== gridElementTypeDefinition.type ||
      !gridElementTypeDefinition.validateData(envelope.data)
    ) {
      return null;
    }
    return gridElementTypeDefinition.unwrap(envelope);
  }
  private notify(): void {
    this.send(this.getInfo());
  }

  private send(info: GridInfo | null): void {
    this.lastSent = info;
    for (const listener of this.listeners) {
      listener(info);
    }
  }
}

function sameInfo(a: GridInfo | null, b: GridInfo | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.gridType === b.gridType &&
    a.hexOrientation === b.hexOrientation &&
    a.cellSize === b.cellSize &&
    a.cellRadius === b.cellRadius
  );
}

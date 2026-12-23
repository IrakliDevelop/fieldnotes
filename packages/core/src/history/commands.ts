import type { CanvasElement } from '../elements/types';
import { forkStore, replayWithoutDerivation, type ElementStore } from '../elements/element-store';
import { jsonEqual } from '../core/json-equal';
import type { Command } from './types';

// A peer may have deleted or moved the parent since; restore the element as a root then.
function addDetachedIfOrphaned(store: ElementStore, element: CanvasElement): void {
  const parentId = element.parentId;
  if (parentId === undefined || store.getById(parentId)?.layerId === element.layerId) {
    return store.add(element);
  }
  const detached = { ...element };
  delete detached.parentId;
  if (detached.type === 'text') delete detached.containerId;
  store.add(detached);
}

export class AddElementCommand implements Command {
  private readonly element: CanvasElement;

  constructor(element: CanvasElement) {
    this.element = { ...element };
  }

  execute(store: ElementStore): void {
    addDetachedIfOrphaned(store, this.element);
  }

  undo(store: ElementStore): void {
    store.remove(this.element.id);
  }
}

export class RemoveElementCommand implements Command {
  private readonly element: CanvasElement;

  constructor(element: CanvasElement) {
    this.element = { ...element };
  }

  execute(store: ElementStore): void {
    store.remove(this.element.id);
  }

  undo(store: ElementStore): void {
    addDetachedIfOrphaned(store, this.element);
  }
}

export class UpdateElementCommand implements Command {
  constructor(
    private readonly id: string,
    private readonly previous: CanvasElement,
    private readonly current: CanvasElement,
  ) {}

  execute(store: ElementStore): void {
    store.update(this.id, diffPatch(this.previous, this.current));
  }

  undo(store: ElementStore): void {
    store.update(this.id, diffPatch(this.current, this.previous));
  }
}

export class UpdateElementsCommand implements Command {
  private readonly updates: readonly { previous: CanvasElement; current: CanvasElement }[];

  constructor(updates: readonly { previous: CanvasElement; current: CanvasElement }[]) {
    if (updates.length === 0) throw new Error('UpdateElementsCommand requires updates');
    this.updates = updates.map(({ previous, current }) => ({
      previous: { ...previous },
      current: { ...current },
    }));
  }

  execute(store: ElementStore): void {
    store.updateMany(
      this.updates.map(({ previous, current }) => ({
        id: current.id,
        partial: diffPatch(previous, current),
      })),
    );
  }

  undo(store: ElementStore): void {
    store.updateMany(
      this.updates.map(({ previous, current }) => ({
        id: previous.id,
        partial: diffPatch(current, previous),
      })),
    );
  }
}

// Only the keys this step changed, so a peer's edit to other keys survives replay;
// keys missing from `to` become `undefined` so a merge-based `update` clears them.
function diffPatch(from: CanvasElement, to: CanvasElement): Partial<CanvasElement> {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(to)) {
    if (!jsonEqual(Reflect.get(from, key), value)) patch[key] = value;
  }
  for (const key of Object.keys(from)) {
    if (!(key in to)) patch[key] = undefined;
  }
  return patch as Partial<CanvasElement>;
}

export class BatchCommand implements Command {
  readonly commands: readonly Command[];

  constructor(commands: Command[]) {
    this.commands = [...commands];
  }

  execute(store: ElementStore): void {
    this.replay(store, 'execute');
  }

  undo(store: ElementStore): void {
    this.replay(store, 'undo');
  }

  // Rehearse on a fork so a step that cannot apply throws before touching the store or layers;
  // only element commands rehearse, as others may mutate state outside the store.
  private replay(store: ElementStore, direction: 'execute' | 'undo'): void {
    const ordered = direction === 'execute' ? this.commands : [...this.commands].reverse();
    const fork = forkStore(store);
    replayWithoutDerivation(fork, () => {
      for (const cmd of ordered) if (isElementCommand(cmd)) cmd[direction](fork);
    });
    for (const cmd of ordered) cmd[direction](store);
  }
}

function isElementCommand(cmd: Command): boolean {
  return (
    cmd instanceof AddElementCommand ||
    cmd instanceof RemoveElementCommand ||
    cmd instanceof UpdateElementCommand ||
    cmd instanceof UpdateElementsCommand
  );
}

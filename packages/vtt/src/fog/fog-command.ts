import type { Command, ElementStore } from '@fieldnotes/core';
import type { FogManager } from './fog-manager';
import type { FogStateV1, FogTileV1 } from './types';

export class FogRegionCommand implements Command {
  constructor(
    private readonly manager: FogManager,
    private readonly serial: number,
    private readonly before: readonly FogTileV1[],
    private readonly after: readonly FogTileV1[],
  ) {}

  execute(_store: ElementStore): void {
    this.manager.replayTiles(this.serial, this.before, this.after);
  }

  undo(_store: ElementStore): void {
    this.manager.replayTiles(this.serial, this.after, this.before);
  }
}

export class FogResetCommand implements Command {
  constructor(
    private readonly manager: FogManager,
    private readonly serial: number,
    private readonly before: FogStateV1 | null,
    private readonly after: FogStateV1 | null,
  ) {}

  execute(_store: ElementStore): void {
    this.manager.replayState(this.serial, this.after);
  }

  undo(_store: ElementStore): void {
    this.manager.replayState(this.serial, this.before);
  }
}

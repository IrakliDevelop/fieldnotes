import type { ElementStore } from '../elements/element-store';
import type { Command } from './types';
import type { LayerManager } from '../layers/layer-manager';
import type { Layer } from '../layers/types';

export class CreateLayerCommand implements Command {
  constructor(
    private readonly manager: LayerManager,
    private readonly layer: Layer,
  ) {}

  execute(_store: ElementStore): void {
    addIfMissing(this.manager, this.layer);
  }

  undo(_store: ElementStore): void {
    removeIfNotLast(this.manager, this.layer.id);
  }
}

export class RemoveLayerCommand implements Command {
  constructor(
    private readonly manager: LayerManager,
    private readonly layer: Layer,
  ) {}

  execute(_store: ElementStore): void {
    removeIfNotLast(this.manager, this.layer.id);
  }

  undo(_store: ElementStore): void {
    addIfMissing(this.manager, this.layer);
  }
}

export class UpdateLayerCommand implements Command {
  constructor(
    private readonly manager: LayerManager,
    private readonly layerId: string,
    private readonly previous: Layer,
    private readonly current: Layer,
  ) {}

  execute(_store: ElementStore): void {
    this.manager.updateLayerDirect(this.layerId, { ...this.current });
  }

  undo(_store: ElementStore): void {
    this.manager.updateLayerDirect(this.layerId, { ...this.previous });
  }
}

// removeLayer moves elements other clients added since; the last layer stays so the canvas keeps one.
function removeIfNotLast(manager: LayerManager, id: string): void {
  if (manager.getLayer(id) && manager.getLayers().length > 1) manager.removeLayer(id);
}

// A layer kept as the last one keeps any later edits, and must not be announced twice.
function addIfMissing(manager: LayerManager, layer: Layer): void {
  if (!manager.getLayer(layer.id)) manager.addLayerDirect(layer);
}

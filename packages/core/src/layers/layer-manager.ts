import { EventBus } from '../core/event-bus';
import type { EventMeta } from '../core/event-bus';
import type { ElementStore } from '../elements/element-store';
import { moveHierarchyToLayer } from '../elements/hierarchy-ops';
import type { Layer } from './types';
import { createId } from '../elements/create-id';

interface LayerManagerEvents {
  change: null;
  create: Layer;
  remove: Layer;
  update: { previous: Layer; current: Layer };
}

export class LayerManager {
  private layers = new Map<string, Layer>();
  private _activeLayerId: string;
  private bus = new EventBus<LayerManagerEvents>();

  constructor(
    private readonly store: ElementStore,
    private readonly layerName: (n: number) => string = (n) => `Layer ${String(n)}`,
  ) {
    const defaultLayer = this.createDefaultLayer();
    this.layers.set(defaultLayer.id, defaultLayer);
    this._activeLayerId = defaultLayer.id;
    this.syncLayerOrder();
  }

  get activeLayer(): Layer {
    const layer = this.layers.get(this._activeLayerId);
    if (!layer) throw new Error('Active layer not found');
    return { ...layer };
  }

  get activeLayerId(): string {
    return this._activeLayerId;
  }

  getLayers(): Layer[] {
    return [...this.layers.values()].sort((a, b) => a.order - b.order).map((l) => ({ ...l }));
  }

  getLayer(id: string): Layer | undefined {
    const layer = this.layers.get(id);
    return layer ? { ...layer } : undefined;
  }

  isLayerVisible(id: string): boolean {
    return this.layers.get(id)?.visible ?? true;
  }

  isLayerLocked(id: string): boolean {
    return this.layers.get(id)?.locked ?? false;
  }

  createLayer(name?: string): Layer {
    const maxOrder = Math.max(...[...this.layers.values()].map((l) => l.order), -1);
    const autoName = name ?? this.layerName(this.layers.size + 1);
    const layer: Layer = {
      id: createId('layer'),
      name: autoName,
      visible: true,
      locked: false,
      order: maxOrder + 1,
      opacity: 1.0,
    };
    this.addLayerDirect(layer);
    return { ...layer };
  }

  removeLayer(id: string): void {
    if (this.layers.size <= 1) {
      throw new Error('Cannot remove the last layer');
    }
    if (this._activeLayerId === id) {
      const fallback = this.findRemainingLayer(id);
      if (fallback) this._activeLayerId = fallback.id;
    }
    moveHierarchyToLayer(
      this.store
        .getAll()
        .filter((element) => element.layerId === id)
        .map((element) => element.id),
      this._activeLayerId,
      this.store,
    );
    this.removeLayerDirect(id);
  }

  renameLayer(id: string, name: string): void {
    this.updateLayerDirect(id, { name });
  }

  reorderLayer(id: string, newOrder: number): void {
    if (!this.layers.has(id)) return;
    this.updateLayerDirect(id, { order: newOrder });
  }

  setLayerVisible(id: string, visible: boolean): boolean {
    if (!visible && id === this._activeLayerId) {
      const fallback = this.findFallbackLayer(id);
      if (!fallback) return false;
      this._activeLayerId = fallback.id;
    }
    this.updateLayerDirect(id, { visible });
    return true;
  }

  setLayerLocked(id: string, locked: boolean): boolean {
    if (locked && id === this._activeLayerId) {
      const fallback = this.findFallbackLayer(id);
      if (!fallback) return false;
      this._activeLayerId = fallback.id;
    }
    this.updateLayerDirect(id, { locked });
    return true;
  }

  setLayerOpacity(id: string, opacity: number): void {
    if (!this.layers.has(id)) return;
    this.updateLayerDirect(id, { opacity: Math.max(0, Math.min(1, opacity)) });
  }

  setActiveLayer(id: string): void {
    if (!this.layers.has(id)) return;
    this._activeLayerId = id;
    this.bus.emit('change', null);
  }

  moveElementToLayer(elementId: string, layerId: string): void {
    if (!this.layers.has(layerId)) return;
    if (moveHierarchyToLayer([elementId], layerId, this.store)) this.bus.emit('change', null);
  }

  snapshot(): Layer[] {
    return this.getLayers();
  }

  loadSnapshot(layers: Layer[]): void {
    this.layers.clear();
    for (const layer of layers) {
      this.layers.set(layer.id, { ...layer });
    }
    if (this.layers.size === 0) {
      const defaultLayer = this.createDefaultLayer();
      this.layers.set(defaultLayer.id, defaultLayer);
    }
    const first = this.getLayers()[0];
    if (first) this._activeLayerId = first.id;
    this.syncLayerOrder();
    this.bus.emit('change', null);
  }

  on<K extends keyof LayerManagerEvents>(
    event: K,
    callback: (data: LayerManagerEvents[K], meta: EventMeta) => void,
  ): () => void {
    return this.bus.on(event, callback);
  }

  suspendNotifications(): { resume(): void; discard(): void } {
    return this.bus.suspendNotifications(() => ({ event: 'change', data: null }));
  }

  addLayerDirect(layer: Layer, meta?: EventMeta): void {
    this.layers.set(layer.id, { ...layer });
    this.syncLayerOrder();
    this.bus.emit('create', { ...layer }, meta);
    this.bus.emit('change', null);
  }

  removeLayerDirect(id: string, meta?: EventMeta): void {
    const layer = this.layers.get(id);
    // Add the replacement first so listeners never see zero layers.
    if (layer && this.layers.size === 1) {
      const replacement = this.createDefaultLayer();
      this._activeLayerId = replacement.id;
      this.addLayerDirect(replacement, meta);
    } else if (id === this._activeLayerId) {
      const fallback = this.findRemainingLayer(id);
      if (fallback) this._activeLayerId = fallback.id;
    }
    this.layers.delete(id);
    this.syncLayerOrder();
    if (layer) this.bus.emit('remove', { ...layer }, meta);
    this.bus.emit('change', null);
  }

  updateLayerDirect(id: string, props: Omit<Partial<Layer>, 'id'>, meta?: EventMeta): void {
    const layer = this.layers.get(id);
    if (!layer) return;
    const previous = { ...layer };
    Object.assign(layer, props);
    if ('order' in props) this.syncLayerOrder();
    if (id === this._activeLayerId && isUsable(previous) && !isUsable(layer)) {
      const fallback = this.findFallbackLayer(id);
      if (fallback) this._activeLayerId = fallback.id;
    }
    this.bus.emit('update', { previous, current: { ...layer } }, meta);
    this.bus.emit('change', null);
  }

  private syncLayerOrder(): void {
    const order = new Map<string, number>();
    for (const layer of this.layers.values()) {
      order.set(layer.id, layer.order);
    }
    this.store.setLayerOrder(order);
  }

  private createDefaultLayer(): Layer {
    return {
      id: createId('layer'),
      name: this.layerName(1),
      visible: true,
      locked: false,
      order: 0,
      opacity: 1.0,
    };
  }

  private findRemainingLayer(excludeId: string): Layer | undefined {
    return (
      this.findFallbackLayer(excludeId) ??
      [...this.layers.values()]
        .filter((l) => l.id !== excludeId)
        .sort((a, b) => b.order - a.order)[0]
    );
  }

  private findFallbackLayer(excludeId: string): Layer | undefined {
    return [...this.layers.values()]
      .filter((l) => l.id !== excludeId && isUsable(l))
      .sort((a, b) => b.order - a.order)[0];
  }
}

function isUsable(layer: Layer): boolean {
  return layer.visible && !layer.locked;
}

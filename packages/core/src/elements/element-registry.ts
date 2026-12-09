import type {
  BaseElement,
  ElementTypeAdapter,
  ElementTypeDefinition,
  ElementTypeKey,
} from './types';
import { pickBaseFields } from './base-fields';
import { FRAME_ELEMENT_TYPE, frameElementDefinition } from './frame-element';

interface RegistryState {
  ownRevision: number;
  parent: ElementRegistry | undefined;
}

const registryStates = new WeakMap<ElementRegistry, RegistryState>();

/** Internal cache token for consumers that must observe registry mutations. */
export function getRegistryToken(registry: ElementRegistry): string {
  const state = registryStates.get(registry);
  if (!state) return '';
  return `${state.parent ? getRegistryToken(state.parent) : ''}/${state.ownRevision}`;
}

export class ElementRegistry {
  private readonly definitions = new Map<string, ElementTypeDefinition<BaseElement>>();
  private readonly adapters = new Map<string, ElementTypeAdapter>();
  private readonly legacyIndex = new Map<string, ElementTypeAdapter>();
  /** Lookups fall back to `parent`; registration and removal touch only this registry. */
  constructor(private readonly parent?: ElementRegistry) {
    registryStates.set(this, { ownRevision: 0, parent });
    this.register(frameElementDefinition);
  }

  register<T extends BaseElement>(def: ElementTypeDefinition<T>): ElementTypeKey<T> {
    if (def.renderMode === 'dom') {
      throw new Error(
        `Element type "${def.type}": renderMode 'dom' is not supported for extension elements; draw it on the canvas or use an html element`,
      );
    }
    if (this.definitions.has(def.type)) {
      throw new Error(`ElementType "${def.type}" is already registered`);
    }
    if (def.type !== FRAME_ELEMENT_TYPE && this.parent?.has(def.type)) {
      console.warn(
        `[fieldnotes] ElementType "${def.type}" shadows a type registered on the parent registry`,
      );
    }
    if (def.dataVersion !== undefined) {
      if (!Number.isSafeInteger(def.dataVersion) || def.dataVersion < 1) {
        throw new Error(`ElementType "${def.type}": dataVersion must be a positive integer`);
      }
      if (def.dataVersion > 1 && !def.migrate) {
        throw new Error(`ElementType "${def.type}": dataVersion above 1 requires migrate`);
      }
    }

    const erased = def as unknown as ElementTypeDefinition<BaseElement>;
    this.definitions.set(def.type, erased);
    const rewrapPreservingData = (
      original: Parameters<ElementTypeAdapter['unwrap']>[0],
      typed: T,
    ): ReturnType<ElementTypeAdapter['wrap']> => {
      const wrapped = def.wrap(typed);
      return { ...pickBaseFields(typed), ...wrapped, data: { ...original.data, ...wrapped.data } };
    };
    const validateElement = def.validateElement
      ? (el: Parameters<ElementTypeAdapter['validateEnvelope']>[0]) => {
          try {
            return def.validateElement?.(def.unwrap(el)) ?? true;
          } catch {
            return false;
          }
        }
      : undefined;

    const adapter: ElementTypeAdapter = {
      type: def.type,
      legacyTypes: def.legacyTypes,
      renderMode: def.renderMode ?? 'canvas',
      fullCanvas: def.fullCanvas ?? false,
      validateElement,
      validateEnvelope: (el) => {
        try {
          if (
            el.type !== 'extension' ||
            el.extensionType !== def.type ||
            !def.validateData(el.data)
          ) {
            return false;
          }
          return validateElement ? validateElement(el) : (def.unwrap(el), true);
        } catch {
          return false;
        }
      },
      decodeLegacy: (raw) => {
        const wrapped = def.wrap(def.decodeLegacy(raw));
        // Decoded legacy data is current; stamp it so no load path migrates it again.
        return def.dataVersion === undefined
          ? wrapped
          : { ...wrapped, dataVersion: def.dataVersion };
      },
      wrap: (el) => def.wrap(el as never),
      unwrap: (el) => def.unwrap(el),
      bounds: (el) => {
        const typed = def.unwrap(el);
        return def.bounds(typed);
      },
      clipBounds: def.clipBounds ? (el) => def.clipBounds?.(def.unwrap(el)) ?? null : undefined,
      searchText: def.searchText ? (el) => def.searchText?.(def.unwrap(el)) ?? null : undefined,
      describe: def.describe ? (el) => def.describe?.(def.unwrap(el)) ?? '' : undefined,
      boundTextLayout: def.boundTextLayout
        ? (el) => {
            const layout = def.boundTextLayout?.(def.unwrap(el));
            if (!layout) return null;
            const grow = layout.grow;
            return {
              box: layout.box,
              grow: grow
                ? (envelope, boxHeight) =>
                    rewrapPreservingData(envelope, grow(def.unwrap(envelope), boxHeight))
                : undefined,
            };
          }
        : undefined,
      hitTest: def.hitTest
        ? (el, point) => {
            const fn = def.hitTest;
            return fn ? fn(def.unwrap(el), point) : false;
          }
        : undefined,
      hitTestHandle: def.interaction?.hitTestHandle
        ? (el, point, context) => {
            const hitTestHandle = def.interaction?.hitTestHandle;
            return hitTestHandle ? hitTestHandle(def.unwrap(el), point, context) : null;
          }
        : undefined,
      updateHandle: def.interaction?.updateHandle
        ? (el, handleId, point, context) => {
            const updateHandle = def.interaction?.updateHandle;
            const typed = def.unwrap(el);
            return rewrapPreservingData(
              el,
              updateHandle ? updateHandle(typed, handleId, point, context) : typed,
            );
          }
        : undefined,
      renderSelection: def.interaction?.renderSelection
        ? (ctx, el, context) => {
            const renderSelection = def.interaction?.renderSelection;
            if (renderSelection) renderSelection(ctx, def.unwrap(el), context);
          }
        : undefined,
      rotate: def.interaction?.rotate
        ? (el, pivot, delta) => {
            const rotate = def.interaction?.rotate;
            const typed = def.unwrap(el);
            return rewrapPreservingData(el, rotate ? rotate(typed, pivot, delta) : typed);
          }
        : undefined,
      flip: def.interaction?.flip
        ? (el, axis) => {
            const flip = def.interaction?.flip;
            const typed = def.unwrap(el);
            return rewrapPreservingData(el, flip ? flip(typed, axis) : typed);
          }
        : undefined,
      render: def.render
        ? (ctx, envelope, allElements, worldBounds, context) => {
            const fn = def.render;
            if (fn) fn(ctx, def.unwrap(envelope), allElements, worldBounds, context);
          }
        : undefined,
      emitSvg: def.emitSvg
        ? (envelope, allElements, viewBox, context) => {
            const fn = def.emitSvg;
            if (fn) return fn(def.unwrap(envelope), allElements, viewBox, context);
            return '';
          }
        : undefined,
      dataVersion: def.dataVersion,
      migrate: def.migrate?.bind(def),
      cloneRemap: def.cloneRemap
        ? (el, idMap) => {
            const fn = def.cloneRemap;
            // Base fields come from the clone; the def only owns the ids inside `data`.
            return fn ? { ...el, data: def.wrap(fn(def.unwrap(el), idMap)).data } : el;
          }
        : undefined,
    };

    this.adapters.set(def.type, adapter);
    for (const legacy of def.legacyTypes) {
      this.legacyIndex.set(legacy, adapter);
    }
    const state = registryStates.get(this);
    if (state) state.ownRevision++;

    const key: ElementTypeKey<T> = {
      type: def.type,
      matches: (envelope) => envelope.extensionType === def.type && def.validateData(envelope.data),
      validateData: def.validateData,
      unwrap: (envelope) => {
        if (envelope.extensionType !== def.type) {
          throw new Error(
            `ElementTypeKey.unwrap: extensionType mismatch — expected "${def.type}", got "${envelope.extensionType}"`,
          );
        }
        if (!def.validateData(envelope.data)) {
          throw new Error(`ElementTypeKey.unwrap: data validation failed for "${def.type}"`);
        }
        return def.unwrap(envelope);
      },
      wrap: def.wrap,
    };

    return key;
  }

  unregister(type: string): void {
    if (type === FRAME_ELEMENT_TYPE) return;
    const def = this.definitions.get(type);
    if (!def) return;
    this.definitions.delete(type);
    this.adapters.delete(type);
    for (const legacy of def.legacyTypes) {
      this.legacyIndex.delete(legacy);
    }
    const state = registryStates.get(this);
    if (state) state.ownRevision++;
  }

  has(type: string): boolean {
    return this.adapters.has(type) || (this.parent?.has(type) ?? false);
  }

  getAdapter(type: string): ElementTypeAdapter | undefined {
    return this.adapters.get(type) ?? this.parent?.getAdapter(type);
  }

  getAdapterByLegacyType(legacyType: string): ElementTypeAdapter | undefined {
    return this.legacyIndex.get(legacyType) ?? this.parent?.getAdapterByLegacyType(legacyType);
  }

  getTypes(): string[] {
    const own = [...this.adapters.keys()];
    const inherited = this.parent?.getTypes().filter((type) => !this.adapters.has(type)) ?? [];
    return [...own, ...inherited];
  }
}

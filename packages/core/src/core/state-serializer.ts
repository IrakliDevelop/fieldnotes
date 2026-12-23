import type {
  CanvasElement,
  ElementTypeAdapter,
  ExtensionElementEnvelope,
} from '../elements/types';
import { MAX_ARROW_FIXED_SEGMENTS } from '../elements/types';
import type { Point } from './types';
import type { Layer } from '../layers/types';
import { escapePlainTextHtml, sanitizeNoteHtml } from '../elements/note-sanitizer';
import type { ElementRegistry } from '../elements/element-registry';
import { getDefaultElementRegistry } from '../elements/default-registry';
import type { PersistedPluginState } from './plugin-state-manager';
import { isValidIndexKey } from './fractional-index';
import { assignLegacyOrder } from './legacy-order';
import { MAX_HIERARCHY_DEPTH, validateHierarchy } from '../elements/element-hierarchy';
import { getArrowLabelAnchor } from '../elements/arrow-geometry';
import { getArrowEndBounds } from '../elements/element-bounds';
import { measureText } from '../elements/text-measure';

export interface CanvasState {
  version: 6;
  camera: {
    position: Point;
    zoom: number;
  };
  elements: CanvasElement[];
  layers?: Layer[];
  activeLayerId?: string;
  extensions?: Record<string, PersistedPluginState>;
}

export interface LegacyCanvasState extends Omit<CanvasState, 'version' | 'elements'> {
  version: 1 | 2 | 3 | 4 | 5;
  elements: unknown[];
  [key: string]: unknown;
}

export type ImportableCanvasState = CanvasState | LegacyCanvasState;

/**
 * A domain-package hook that migrates legacy top-level fields into the
 * extension state map before core finalises the v4 upgrade. Core calls every
 * registered migrator in registration order; each one may mutate `legacy`
 * (typically moving a domain field into `legacy.extensions`).
 */
export type LegacyStateMigrator = (legacy: LegacyCanvasState) => void;

const legacyStateMigrators: LegacyStateMigrator[] = [];

export function registerLegacyStateMigrator(m: LegacyStateMigrator): void {
  legacyStateMigrators.push(m);
}

export function unregisterLegacyStateMigrator(m: LegacyStateMigrator): void {
  const i = legacyStateMigrators.indexOf(m);
  if (i >= 0) legacyStateMigrators.splice(i, 1);
}

export const CANVAS_STATE_VERSION = 6;
const INDEXED_STATE_VERSION = 5;
const CORE_ELEMENT_TYPES = ['stroke', 'note', 'arrow', 'image', 'html', 'text', 'shape'] as const;
const ELEMENT_TYPES = [...CORE_ELEMENT_TYPES, 'extension'] as const;

export function exportState(
  elements: CanvasElement[],
  camera: { position: Point; zoom: number },
  layers: Layer[] = [],
  activeLayerId?: string,
  extensions?: Record<string, PersistedPluginState>,
  registry: ElementRegistry = getDefaultElementRegistry(),
): CanvasState {
  const state: CanvasState = {
    version: CANVAS_STATE_VERSION,
    camera: {
      position: { ...camera.position },
      zoom: camera.zoom,
    },
    elements: elements
      // Host-owned transient html elements belong to the embedding app, not the document.
      .filter((el) => !(el.type === 'html' && el.transient === true))
      .map((el) => {
        const clone = structuredClone(el);
        if (clone.type === 'arrow') {
          delete clone.cachedControlPoint;
        }
        // Only true flags and non-empty alt are written so a plain image saves exactly as before.
        if (clone.type === 'image') {
          if (clone.flipX !== true) delete clone.flipX;
          if (clone.flipY !== true) delete clone.flipY;
          if (typeof clone.alt !== 'string' || clone.alt === '') delete clone.alt;
        }
        if (clone.type === 'extension' && clone.dataVersion === undefined) {
          const dataVersion = registry.getAdapter(clone.extensionType)?.dataVersion;
          if (dataVersion !== undefined) return { ...clone, dataVersion };
        }
        return clone;
      }),
    layers: layers.map((l) => ({ ...l })),
  };
  if (activeLayerId) state.activeLayerId = activeLayerId;
  if (extensions && Object.keys(extensions).length > 0) {
    state.extensions = structuredClone(extensions);
  }
  return state;
}

export function parseState(json: string, registry?: ElementRegistry): CanvasState {
  return parseStateValue(JSON.parse(json), registry);
}

/** Validates an already-parsed persisted state, then migrates it to the current version. */
export function parseStateValue(data: unknown, registry?: ElementRegistry): CanvasState {
  const reg = registry ?? getDefaultElementRegistry();
  validateState(data, reg);
  return migrateState(data, reg);
}

/** Validates and migrates untrusted elements as one synthetic single-layer state; throws if invalid. */
export function parseElements(
  raw: unknown[],
  stateVersion: number,
  registry: ElementRegistry,
): CanvasElement[] {
  const state: unknown = {
    version: stateVersion,
    camera: { position: { x: 0, y: 0 }, zoom: 1 },
    layers: [
      { id: 'default-layer', name: 'Layer 1', visible: true, locked: false, order: 0, opacity: 1 },
    ],
    elements: raw.map((el) => (isRecord(el) ? { ...el, layerId: 'default-layer' } : el)),
  };
  // validateState checks hierarchy only at v6; older envelopes rely on the insertClones preflight.
  validateState(state, registry);
  const migrated = migrateState(state, registry);
  return migrated.elements.filter(
    (el) => el.type !== 'extension' || registry.getAdapter(el.extensionType) !== undefined,
  );
}

/**
 * Upgrades an importable state to the current (v6) persistence model.
 * The input is mutated only after callers have cloned or parsed it.
 */
export function migrateState(
  state: ImportableCanvasState,
  registry: ElementRegistry = getDefaultElementRegistry(),
): CanvasState {
  // loadState skips validateState, so order keys are assigned here too; already-keyed elements pass.
  if (state.version < INDEXED_STATE_VERSION) {
    state.elements = assignLegacyOrder(state.elements as Record<string, unknown>[]);
  }
  // Runs before legacy decoding: decoded envelopes are already current.
  const elements: unknown[] = state.elements;
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!isRecord(el) || el['type'] !== 'extension' || !isString(el['extensionType'])) continue;
    if (!isOptional(el['dataVersion'], isPositiveInteger)) {
      throw new Error(`Invalid element "${el['id']}": invalid dataVersion`);
    }
    const adapter = registry.getAdapter(el['extensionType']);
    elements[i] = migrateEnvelope(el as unknown as ExtensionElementEnvelope, adapter);
  }
  if (state.version < CANVAS_STATE_VERSION) {
    const legacy = state as LegacyCanvasState;
    for (const element of legacy.elements) {
      if (isRecord(element)) delete element['parentId'];
    }
    convertLegacyToEnvelopes(legacy.elements, registry);
    for (const migrator of legacyStateMigrators) {
      migrator(legacy);
    }
    (legacy as { version: number }).version = CANVAS_STATE_VERSION;
  }
  const current = state as CanvasState;
  if (current.layers && current.layers.length > 0) repairLayerIds(current);
  migrateArrowLabels(current.elements, registry);
  return current;
}

// Deleting a layer could strand ids in a save; reattach them so the board still opens.
function repairLayerIds(state: CanvasState): void {
  const layers = [...(state.layers ?? [])].sort((a, b) => a.order - b.order);
  const layerIds = new Set(layers.map((layer) => layer.id));
  const active = state.activeLayerId;
  const activeIsKnown = active !== undefined && layerIds.has(active);
  const target = activeIsKnown
    ? active
    : (layers.find((layer) => layer.visible && !layer.locked) ?? layers[0])?.id;
  if (target === undefined) return;
  if (active !== undefined && !activeIsKnown) state.activeLayerId = target;
  for (const element of state.elements) {
    if (!layerIds.has(element.layerId)) element.layerId = target;
  }
}

function migrateArrowLabels(elements: CanvasElement[], registry: ElementRegistry): void {
  const elementsById = new Map(elements.map((element) => [element.id, element]));
  const boundTextIds = new Set<string>();
  for (const element of elements) {
    if (element.type === 'text' && element.parentId === element.containerId && element.parentId) {
      boundTextIds.add(element.parentId);
    }
  }
  const resolveBounds = (id: string) => {
    const element = elementsById.get(id);
    return element ? getArrowEndBounds(element, registry) : null;
  };

  for (const arrow of elements) {
    if (
      arrow.type !== 'arrow' ||
      !arrow.label ||
      arrow.id.length > 250 ||
      boundTextIds.has(arrow.id) ||
      elementsById.has(`${arrow.id}_label`) ||
      !canAddBoundText(arrow, elementsById)
    ) {
      continue;
    }
    const text = escapePlainTextHtml(arrow.label);
    const size = measureText(text, 14, null);
    const anchor = getArrowLabelAnchor(arrow, resolveBounds);
    elements.push({
      id: `${arrow.id}_label`,
      type: 'text',
      position: { x: anchor.x - size.w / 2, y: anchor.y - size.h / 2 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: arrow.layerId,
      parentId: arrow.id,
      containerId: arrow.id,
      size,
      text,
      fontSize: 14,
      color: '#1a1a1a',
      textAlign: 'center',
      wrap: false,
    });
    delete arrow.label;
  }
}

function canAddBoundText(
  element: CanvasElement,
  elementsById: ReadonlyMap<string, CanvasElement>,
): boolean {
  let current: CanvasElement | undefined = element;
  let depth = 0;
  while (current?.parentId !== undefined) {
    if (++depth >= MAX_HIERARCHY_DEPTH) return false;
    current = elementsById.get(current.parentId);
  }
  return true;
}

export function convertLegacyToEnvelopes(elements: unknown[], registry: ElementRegistry): void {
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!isRecord(el) || !isString(el['type'])) continue;
    const legacyType = el['type'];
    if (legacyType === 'extension' || isEnum(legacyType, CORE_ELEMENT_TYPES)) continue;
    const adapter = registry.getAdapterByLegacyType(legacyType);
    if (!adapter) {
      throw new Error(
        `Cannot migrate legacy element type "${legacyType}" without a registered adapter`,
      );
    }
    elements[i] = adapter.decodeLegacy(structuredClone(el));
  }
}

function validateState(
  data: unknown,
  registry: ElementRegistry,
): asserts data is ImportableCanvasState {
  if (!isRecord(data)) {
    throw new Error('Invalid state: expected an object');
  }

  const obj = data;

  if (!Number.isInteger(obj['version']) || (obj['version'] as number) < 1) {
    throw new Error('Invalid state: missing or invalid version');
  }
  if ((obj['version'] as number) > CANVAS_STATE_VERSION) {
    throw new Error(`Invalid state: unsupported version ${String(obj['version'])}`);
  }

  if (!isRecord(obj['camera'])) {
    throw new Error('Invalid state: missing camera');
  }

  const cam = obj['camera'];
  if (!isRecord(cam['position'])) {
    throw new Error('Invalid state: missing camera.position');
  }

  if (!isPoint(cam['position'])) {
    throw new Error('Invalid state: camera.position must have finite x and y numbers');
  }

  if (!isFiniteNumber(cam['zoom']) || cam['zoom'] <= 0) {
    throw new Error('Invalid state: camera.zoom must be a positive finite number');
  }

  if (!Array.isArray(obj['elements'])) {
    throw new Error('Invalid state: elements must be an array');
  }
  if (obj['layers'] !== undefined && !Array.isArray(obj['layers'])) {
    throw new Error('Invalid state: layers must be an array');
  }

  const version = obj['version'] as number;
  const hasLayers = Array.isArray(obj['layers']) && obj['layers'].length > 0;
  const records: Record<string, unknown>[] = [];
  for (const el of obj['elements'] as unknown[]) {
    if (!isRecord(el)) throw new Error('Invalid element: expected an object');
    if (version < CANVAS_STATE_VERSION) delete el['parentId'];
    if (version < INDEXED_STATE_VERSION && !isFiniteNumber(el['zIndex'])) {
      throw new Error(`Invalid element "${String(el['id'])}": missing or invalid zIndex`);
    }
    migrateElement(el, !hasLayers);
    records.push(el);
  }
  // Legacy files were written in getAll() order, so (zIndex, position) reproduces each layer's order.
  const elements: unknown[] =
    version < INDEXED_STATE_VERSION ? assignLegacyOrder(records) : records;
  obj['elements'] = elements;

  if (!hasLayers) {
    obj['layers'] = [
      {
        id: 'default-layer',
        name: 'Layer 1',
        visible: true,
        locked: false,
        order: 0,
        opacity: 1.0,
      },
    ];
  }

  const layers = obj['layers'] as unknown[];
  const layerIds = new Set<string>();
  for (const layer of layers) {
    validateLayer(layer);
    if (layerIds.has(layer.id)) throw new Error(`Invalid state: duplicate layer id "${layer.id}"`);
    layerIds.add(layer.id);
  }

  const elementIds = new Set<string>();
  const unknownTypes = new Set<string>();
  for (let i = 0; i < elements.length; i++) {
    // Validation already decodes a legacy element to prove it well-formed;
    // keep that envelope so migration need not decode it a second time.
    const el = validateElement(elements[i], version, registry, unknownTypes);
    elements[i] = el;
    if (elementIds.has(el.id)) throw new Error(`Invalid state: duplicate element id "${el.id}"`);
    elementIds.add(el.id);
  }

  if (obj['activeLayerId'] !== undefined && typeof obj['activeLayerId'] !== 'string') {
    throw new Error('Invalid state: activeLayerId must reference an existing layer');
  }
  repairLayerIds(obj as unknown as CanvasState);

  cleanBindings(elements as Record<string, unknown>[]);

  if (version === CANVAS_STATE_VERSION) {
    validateHierarchy(
      new Map((elements as CanvasElement[]).map((element) => [element.id, element])),
      registry,
    );
  }

  if (obj['extensions'] !== undefined) {
    validateExtensions(obj['extensions']);
  }
}

function validateExtensions(value: unknown): asserts value is Record<string, PersistedPluginState> {
  if (!isRecord(value)) {
    throw new Error('Invalid state: extensions must be an object');
  }
  for (const [name, entry] of Object.entries(value)) {
    if (!isRecord(entry)) {
      throw new Error(`Invalid state: extensions.${name} must be an object`);
    }
    if (!Number.isInteger(entry['version']) || (entry['version'] as number) < 1) {
      throw new Error(`Invalid state: extensions.${name}.version must be a positive integer`);
    }
  }
}

/**
 * Validates one persisted element and returns its runtime form: the element
 * itself for core and v4 extension types, or the decoded envelope for a
 * registered legacy type.
 */
function validateElement(
  el: unknown,
  version: number,
  registry: ElementRegistry,
  unknownTypes: Set<string>,
): CanvasElement {
  if (!isRecord(el)) {
    throw new Error('Invalid element: expected an object');
  }

  if (typeof el['id'] !== 'string' || el['id'].length === 0) {
    throw new Error('Invalid element: missing id');
  }
  if (!isString(el['type'])) {
    throw new Error(`Invalid element: unknown type "${String(el['type'])}"`);
  }
  if (typeof el['index'] !== 'string' || !isValidIndexKey(el['index'])) {
    throw new Error(`Invalid element "${el['id']}": missing or invalid index`);
  }
  if (!isPositiveInteger(el['version'])) {
    throw new Error(`Invalid element "${el['id']}": missing or invalid version`);
  }
  if (!isOptional(el['editor'], isString)) {
    throw new Error(`Invalid element "${el['id']}": invalid editor`);
  }
  if (
    !isPoint(el['position']) ||
    typeof el['locked'] !== 'boolean' ||
    typeof el['layerId'] !== 'string' ||
    !isOptional(el['groupId'], isString) ||
    !isOptional(el['parentId'], isString) ||
    !isOptional(el['rotation'], isFiniteNumber)
  ) {
    throw new Error(`Invalid element "${el['id']}": invalid base fields or geometry`);
  }

  if (isEnum(el['type'], ELEMENT_TYPES)) {
    const valid = validateTypeFields(el, el['type']);
    if (!valid) throw new Error(`Invalid element "${el['id']}": malformed ${el['type']} data`);
    if (el['type'] === 'extension') {
      // The envelope shape is generic; the owning adapter validates the
      // domain data so a malformed payload cannot reach the store and index.
      const extensionType = el['extensionType'] as string;
      const adapter = registry.getAdapter(extensionType);
      if (!adapter && !unknownTypes.has(extensionType)) {
        unknownTypes.add(extensionType);
        console.warn(
          `[fieldnotes] Unknown extension element type "${extensionType}" kept without validation`,
        );
      }
      if (!isOptional(el['dataVersion'], isPositiveInteger)) {
        throw new Error(`Invalid element "${el['id']}": invalid dataVersion`);
      }
      const envelope = migrateEnvelope(el as unknown as ExtensionElementEnvelope, adapter);
      if (adapter && !adapter.validateEnvelope(envelope)) {
        throw new Error(`Invalid element "${el['id']}": malformed ${extensionType} data`);
      }
      return envelope;
    }
    return el as unknown as CanvasElement;
  }

  const adapter =
    version < INDEXED_STATE_VERSION ? registry.getAdapterByLegacyType(el['type']) : undefined;
  if (!adapter) {
    if (version < INDEXED_STATE_VERSION) {
      throw new Error(
        `Cannot migrate legacy element type "${el['type']}" without a registered adapter`,
      );
    }
    throw new Error(`Invalid element: unknown type "${el['type']}"`);
  }
  let envelope;
  try {
    envelope = adapter.decodeLegacy(structuredClone(el));
  } catch {
    throw new Error(`Invalid element "${el['id']}": malformed ${el['type']} data`);
  }
  if (!adapter.validateEnvelope(envelope)) {
    throw new Error(`Invalid element "${el['id']}": malformed ${el['type']} data`);
  }
  return envelope;
}

/** Migrates one element's extension data; returns the same reference when nothing changes. */
export function migrateElementData(
  element: CanvasElement,
  registry: ElementRegistry = getDefaultElementRegistry(),
): CanvasElement {
  if (element.type !== 'extension') return element;
  if (!isOptional(element.dataVersion, isPositiveInteger)) {
    throw new Error(`Invalid element "${element.id}": invalid dataVersion`);
  }
  const adapter = registry.getAdapter(element.extensionType);
  const envelope = migrateEnvelope(element, adapter);
  if (adapter && !adapter.validateEnvelope(envelope)) {
    throw new Error(`Invalid element "${element.id}": malformed ${element.extensionType} data`);
  }
  return envelope;
}

function migrateEnvelope(
  envelope: ExtensionElementEnvelope,
  adapter: ElementTypeAdapter | undefined,
): ExtensionElementEnvelope {
  const stored = envelope.dataVersion ?? 1;
  if (!adapter?.migrate || adapter.dataVersion === undefined || stored >= adapter.dataVersion) {
    return envelope;
  }
  const { id, extensionType } = envelope;
  let migrated: unknown;
  try {
    migrated = adapter.migrate(envelope.data, stored);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid element "${id}": ${extensionType} migrate failed: ${message}`, {
      cause: error,
    });
  }
  if (!isRecord(migrated)) {
    throw new Error(`Invalid element "${id}": malformed ${extensionType} data`);
  }
  return { ...envelope, data: migrated, dataVersion: adapter.dataVersion };
}

function validateTypeFields(
  el: Record<string, unknown>,
  type: (typeof ELEMENT_TYPES)[number],
): boolean {
  switch (type) {
    case 'stroke':
      return (
        Array.isArray(el['points']) &&
        el['points'].every(isStrokePoint) &&
        isString(el['color']) &&
        isFiniteNumber(el['width']) &&
        isFiniteNumber(el['opacity']) &&
        isOptionalEnum(el['blendMode'], ['multiply'])
      );
    case 'note':
      return (
        isSize(el['size']) &&
        isString(el['text']) &&
        isString(el['backgroundColor']) &&
        isString(el['textColor']) &&
        isOptional(el['fontSize'], isFiniteNumber)
      );
    case 'arrow':
      return (
        isPoint(el['from']) &&
        isPoint(el['to']) &&
        isFiniteNumber(el['bend']) &&
        isString(el['color']) &&
        isFiniteNumber(el['width']) &&
        isOptional(el['fromBinding'], isBinding) &&
        isOptional(el['toBinding'], isBinding) &&
        isOptional(el['cachedControlPoint'], isPoint) &&
        isOptional(el['label'], isString) &&
        isOptionalEnum(el['strokeStyle'], ['solid', 'dashed', 'dotted']) &&
        isOptionalEnum(el['routing'], ['bezier', 'elbow']) &&
        isOptional(el['fixedSegments'], isFixedSegments)
      );
    case 'image':
      return (
        isSize(el['size']) &&
        isString(el['src']) &&
        isOptional(el['flipX'], isBoolean) &&
        isOptional(el['flipY'], isBoolean) &&
        isOptional(el['alt'], isString)
      );
    case 'html':
      return (
        isSize(el['size']) &&
        isOptional(el['domId'], isString) &&
        isOptional(el['interactive'], isBoolean) &&
        isOptional(el['htmlType'], isString) &&
        isOptional(el['data'], isRecord) &&
        isOptional(el['transient'], isBoolean)
      );
    case 'text':
      return (
        isSize(el['size']) &&
        isString(el['text']) &&
        isFiniteNumber(el['fontSize']) &&
        isString(el['color']) &&
        isEnum(el['textAlign'], ['left', 'center', 'right']) &&
        isOptional(el['wrap'], isBoolean) &&
        isOptional(el['autoResize'], isBoolean) &&
        isOptional(el['containerId'], isNonEmptyString)
      );
    case 'shape':
      return (
        isEnum(el['shape'], ['rectangle', 'ellipse', 'diamond', 'line']) &&
        isSize(el['size']) &&
        isString(el['strokeColor']) &&
        isFiniteNumber(el['strokeWidth']) &&
        isString(el['fillColor']) &&
        isOptional(el['flip'], isBoolean)
      );
    case 'extension':
      return (
        isString(el['extensionType']) && isRecord(el['data']) && isOptional(el['size'], isSize)
      );
  }
}

function validateLayer(layer: unknown): asserts layer is Layer {
  if (
    !isRecord(layer) ||
    typeof layer['id'] !== 'string' ||
    layer['id'].length === 0 ||
    typeof layer['name'] !== 'string' ||
    typeof layer['visible'] !== 'boolean' ||
    typeof layer['locked'] !== 'boolean' ||
    !isFiniteNumber(layer['order']) ||
    !isFiniteNumber(layer['opacity']) ||
    layer['opacity'] < 0 ||
    layer['opacity'] > 1
  ) {
    throw new Error('Invalid state: malformed layer');
  }
}

function cleanBindings(elements: Record<string, unknown>[]): void {
  const ids = new Set(elements.map((el) => el['id'] as string));

  for (const el of elements) {
    if (el['type'] !== 'arrow') continue;

    const fromBinding = el['fromBinding'] as Record<string, unknown> | undefined;
    if (fromBinding && !ids.has(fromBinding['elementId'] as string)) {
      el['fromBinding'] = undefined;
    }

    const toBinding = el['toBinding'] as Record<string, unknown> | undefined;
    if (toBinding && !ids.has(toBinding['elementId'] as string)) {
      el['toBinding'] = undefined;
    }
  }
}

function migrateElement(obj: Record<string, unknown>, useDefaultLayer: boolean): void {
  if (obj['layerId'] === undefined || (useDefaultLayer && obj['layerId'] === '')) {
    obj['layerId'] = 'default-layer';
  }

  if (obj['type'] === 'arrow' && obj['bend'] === undefined) {
    obj['bend'] = 0;
  }

  if (obj['type'] === 'stroke' && Array.isArray(obj['points'])) {
    for (const pt of obj['points'] as Record<string, unknown>[]) {
      if (pt['pressure'] === undefined) {
        pt['pressure'] = 0.5;
      }
    }
  }

  if (obj['type'] === 'shape' && obj['shape'] === undefined) {
    obj['shape'] = 'rectangle';
  }

  if (obj['type'] === 'note' && obj['textColor'] === undefined) {
    obj['textColor'] = '#000000';
  }

  if ((obj['type'] === 'note' || obj['type'] === 'text') && typeof obj['text'] === 'string') {
    obj['text'] = sanitizeNoteHtml(obj['text']);
  }
}

type Validator = (value: unknown) => boolean;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNonEmptyString(value: unknown): value is string {
  return isString(value) && value.length > 0;
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isOptional(value: unknown, validate: Validator): boolean {
  return value === undefined || validate(value);
}

function isEnum<const T extends readonly string[]>(value: unknown, values: T): value is T[number] {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function isOptionalEnum<const T extends readonly string[]>(value: unknown, values: T): boolean {
  return value === undefined || isEnum(value, values);
}

function isPoint(value: unknown): boolean {
  return isRecord(value) && isFiniteNumber(value['x']) && isFiniteNumber(value['y']);
}

function isFixedSegments(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= MAX_ARROW_FIXED_SEGMENTS &&
    value.every(
      (segment) =>
        isRecord(segment) &&
        isEnum(segment['axis'], ['x', 'y']) &&
        isFiniteNumber(segment['value']),
    )
  );
}

function isSize(value: unknown): boolean {
  return isRecord(value) && isFiniteNumber(value['w']) && isFiniteNumber(value['h']);
}

function isStrokePoint(value: unknown): boolean {
  return isRecord(value) && isPoint(value) && isFiniteNumber(value['pressure']);
}

function isBinding(value: unknown): boolean {
  return isRecord(value) && typeof value['elementId'] === 'string';
}

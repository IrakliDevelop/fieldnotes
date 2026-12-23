import { isAllowedLink, isValidIndexKey, MAX_ARROW_FIXED_SEGMENTS } from '@fieldnotes/core';
import type { CanvasElement, ElementType, Layer, ShapeKind } from '@fieldnotes/core';
import type { AuthorityExtensionManifestEntry, DeepReadonly } from './authority-protocol';
import {
  FOG_SYNC_PROTOCOL_VERSION,
  FOG_PATCH_MAX_TILES,
  isValidFogMetaRecord,
  isValidFogTileRecord,
  isValidFogSnapshot,
  isNewerFogRecord,
} from './fog-wire';
import type { FogMetaRecord, FogTileRecord, FogSnapshot } from './fog-wire';
import { SYNC_LIMITS, hasJsonDepthAtMost } from './limits';

const {
  maxIdLength,
  maxShortStringLength,
  maxSnapshotElements,
  maxReceivedJsonDepth,
  maxBatchOps,
} = SYNC_LIMITS;

// Matches core's `MAX_IMAGE_ALT_LENGTH`; kept local so the core peer floor stays.
const MAX_IMAGE_ALT_LENGTH = 2000;

export {
  FOG_SYNC_PROTOCOL_VERSION,
  FOG_PATCH_MAX_TILES,
  isValidFogMetaRecord,
  isValidFogTileRecord,
  isValidFogSnapshot,
  isNewerFogRecord,
};
export type { FogMetaRecord, FogTileRecord, FogSnapshot };

export type SyncElement = CanvasElement & { audience?: string; ownerId?: string };

export interface SyncCapabilities {
  protocolVersion: number;
  extensionKinds: string[];
  elementEnvelope: true;
  readonly elementHierarchy?: 1;
  readonly authority?: 1;
  readonly authorityExtensions?: readonly AuthorityExtensionManifestEntry[];
  readonly opBatching?: 1;
  /** How long the relay keeps a layer removal, in ms; absent means forever. */
  readonly tombstoneRetentionMs?: number;
}

/**
 * Revision of the optional layer-definition sync addition (the `layer-upsert`
 * and `layer-remove` op kinds plus the snapshot `layers` field). Peers that
 * predate it reject the new op kinds in `isValidEnvelope` and ignore the extra
 * snapshot field, so mixed rooms degrade to today's element-only behavior.
 */
export const LAYER_SYNC_PROTOCOL_VERSION = 1;

/** Current legacy protocol revision for element parent-child relationships. */
export const LEGACY_SYNC_PROTOCOL_VERSION = 3;

/** Revision of the element hierarchy capability marker. */
export const ELEMENT_HIERARCHY_CAPABILITY_VERSION = 1;

/**
 * A versioned layer definition (or its tombstone, when `definition` is
 * absent). `version` is a per-layer monotonic edit counter and `editor` is the
 * stable client id of the last editor; together they totally order edits:
 * higher version wins, equal versions resolve by lexicographic editor. The
 * ordering is explicit and deterministic — never wall-clock or arrival-order.
 */
export interface LayerRecord {
  id: string;
  version: number;
  editor: string;
  definition?: Layer;
}

/** Whether record `a` is strictly newer than `b` under the layer ordering. */
export function isNewerLayerRecord(a: LayerRecord, b: LayerRecord): boolean {
  if (a.version !== b.version) return a.version > b.version;
  return a.editor > b.editor;
}

/** A deleted element's last version and the peer that deleted it. */
export interface Tombstone {
  readonly id: string;
  readonly version: number;
  readonly editor: string;
}

/** Whether `a` wins over `b`: higher version, then the later editor; an absent editor sorts first. */
export function isNewerVersion(
  a: { version: number; editor?: string },
  b: { version: number; editor?: string } | undefined,
): boolean {
  if (b === undefined) return true;
  if (a.version !== b.version) return a.version > b.version;
  if (a.editor === undefined) return false;
  return b.editor === undefined || a.editor > b.editor;
}

type ElementBatchOp<TElement> =
  | { kind: 'upsert'; element: TElement }
  | { kind: 'remove'; id: string; version: number; editor: string };

/** One element op inside a `batch`: a v2 upsert or a versioned remove. */
export type BatchOp = ElementBatchOp<SyncElement>;

type ElementSyncOp<TElement> =
  | { kind: 'upsert'; element: TElement }
  | { kind: 'batch'; ops: ElementBatchOp<TElement>[] }
  | {
      kind: 'snapshot';
      to: string;
      elements: TElement[];
      layers?: LayerRecord[];
      /** Relay's id for this room's layer store; it changes when the store's records are lost. */
      layerStoreId?: string;
      tombstones?: Tombstone[];
      extensions?: Record<string, { pluginName: string; version: number; data: unknown }>;
    };

type NonElementSyncOp =
  | { kind: 'remove'; id: string; version?: number; editor?: string }
  | { kind: 'clear'; tombstones?: Tombstone[] }
  | { kind: 'request-snapshot' }
  | { kind: 'presence'; data: unknown }
  | { kind: 'presence-leave' }
  // Outside `capabilities`: the relay disconnects a peer whose capabilities hash changes.
  | { kind: 'capabilities'; capabilities: SyncCapabilities; session?: string }
  | { kind: 'layer-upsert'; layer: Layer; version: number; editor: string }
  | { kind: 'layer-remove'; id: string; version: number; editor: string }
  | { kind: 'fog-meta'; record: FogMetaRecord }
  | { kind: 'fog-patch'; generation: string; tiles: FogTileRecord[] }
  | { kind: 'extension'; extensionKind: string; payload: unknown }
  | { kind: 'unsupported'; protocolVersion: number; minProtocolVersion: number; reason: string };

export type SyncOp = ElementSyncOp<SyncElement> | NonElementSyncOp;

export interface SyncEnvelope {
  from: string;
  op: SyncOp;
}

const ELEMENT_TYPES = [
  'stroke',
  'note',
  'arrow',
  'image',
  'html',
  'text',
  'shape',
  'extension',
] as const;
// Compile-time exhaustiveness: errors if a core ElementType is missing from the allowlist above.
type _ExhaustiveCheck = ElementType extends (typeof ELEMENT_TYPES)[number] ? true : never;
const _elementTypesCoverAll: _ExhaustiveCheck = true;
void _elementTypesCoverAll;
const SHAPE_KINDS = ['rectangle', 'ellipse', 'diamond', 'line'] as const;
// Compile-time exhaustiveness: errors if a core ShapeKind is missing from the allowlist above.
const _shapeKindsCoverAll: ShapeKind extends (typeof SHAPE_KINDS)[number] ? true : never = true;
void _shapeKindsCoverAll;

export function isValidElement(el: unknown): el is SyncElement {
  if (!isRecord(el)) return false;
  if (
    typeof el['id'] !== 'string' ||
    !(ELEMENT_TYPES as readonly unknown[]).includes(el['type']) ||
    !isPoint(el['position']) ||
    !hasValidOrder(el) ||
    typeof el['locked'] !== 'boolean' ||
    typeof el['layerId'] !== 'string' ||
    !isOptional(el['groupId'], isString) ||
    !isOptional(
      el['parentId'],
      (value) => typeof value === 'string' && value.length > 0 && value.length <= maxIdLength,
    ) ||
    !isOptional(el['rotation'], isFiniteNumber) ||
    !isOptional(el['audience'], isString) ||
    !isOptional(el['ownerId'], isString)
  ) {
    return false;
  }

  switch (el['type']) {
    case 'stroke':
      return (
        Array.isArray(el['points']) &&
        el['points'].every(isStrokePoint) &&
        typeof el['color'] === 'string' &&
        isFiniteNumber(el['width']) &&
        isFiniteNumber(el['opacity']) &&
        isOptionalEnum(el['blendMode'], ['multiply'])
      );
    case 'note':
      return (
        isSize(el['size']) &&
        typeof el['text'] === 'string' &&
        typeof el['backgroundColor'] === 'string' &&
        typeof el['textColor'] === 'string' &&
        isOptional(el['fontSize'], isFiniteNumber)
      );
    case 'arrow':
      return (
        isPoint(el['from']) &&
        isPoint(el['to']) &&
        isFiniteNumber(el['bend']) &&
        typeof el['color'] === 'string' &&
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
        typeof el['src'] === 'string' &&
        isOptional(el['flipX'], isBoolean) &&
        isOptional(el['flipY'], isBoolean) &&
        isOptional(el['alt'], (v) => typeof v === 'string' && v.length <= MAX_IMAGE_ALT_LENGTH)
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
        typeof el['text'] === 'string' &&
        isFiniteNumber(el['fontSize']) &&
        typeof el['color'] === 'string' &&
        isEnum(el['textAlign'], ['left', 'center', 'right']) &&
        isOptional(
          el['containerId'],
          (value) => typeof value === 'string' && value.length > 0 && value.length <= maxIdLength,
        ) &&
        isOptional(el['wrap'], isBoolean) &&
        isOptional(el['autoResize'], isBoolean)
      );
    case 'shape':
      return (
        isEnum(el['shape'], SHAPE_KINDS) &&
        isSize(el['size']) &&
        typeof el['strokeColor'] === 'string' &&
        isFiniteNumber(el['strokeWidth']) &&
        typeof el['fillColor'] === 'string' &&
        isOptional(el['flip'], isBoolean)
      );
    case 'extension':
      return (
        typeof el['extensionType'] === 'string' &&
        isRecord(el['data']) &&
        isOptional(el['dataVersion'], isPositiveInteger) &&
        isOptional(el['size'], isSize)
      );
    default:
      return false;
  }
}

// v2 elements carry index+version; the legacy zIndex shape survives only in stored data.
function hasValidOrder(el: Record<string, unknown>): boolean {
  const index = el['index'];
  if (index === undefined) return isFiniteNumber(el['zIndex']);
  return (
    typeof index === 'string' &&
    isValidIndexKey(index) &&
    isPositiveInteger(el['version']) &&
    isOptional(el['editor'], isString)
  );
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

function isSize(value: unknown): boolean {
  return isRecord(value) && isFiniteNumber(value['w']) && isFiniteNumber(value['h']);
}

function isStrokePoint(value: unknown): boolean {
  return isPoint(value) && isFiniteNumber((value as Record<string, unknown>)['pressure']);
}

function isBinding(value: unknown): boolean {
  return isRecord(value) && typeof value['elementId'] === 'string';
}

function isFixedSegments(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= MAX_ARROW_FIXED_SEGMENTS &&
    Array.from(value).every(
      (segment) =>
        isRecord(segment) &&
        isEnum(segment['axis'], ['x', 'y']) &&
        isFiniteNumber(segment['value']),
    )
  );
}

export function isValidLayerDefinition(layer: unknown): layer is Layer {
  if (!isRecord(layer)) return false;
  return (
    typeof layer['id'] === 'string' &&
    typeof layer['name'] === 'string' &&
    typeof layer['visible'] === 'boolean' &&
    typeof layer['locked'] === 'boolean' &&
    isFiniteNumber(layer['order']) &&
    isFiniteNumber(layer['opacity'])
  );
}

function isValidLayerVersion(version: unknown): version is number {
  return typeof version === 'number' && Number.isSafeInteger(version) && version >= 1;
}

export function isValidLayerRecord(record: unknown): record is LayerRecord {
  if (!isRecord(record)) return false;
  if (
    typeof record['id'] !== 'string' ||
    !isValidLayerVersion(record['version']) ||
    typeof record['editor'] !== 'string'
  ) {
    return false;
  }
  const definition = record['definition'];
  if (definition === undefined) return true;
  return isValidLayerDefinition(definition) && definition.id === record['id'];
}

function isValidBatchOp(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value['kind'] === 'upsert') return isValidElement(value['element']);
  return (
    value['kind'] === 'remove' &&
    typeof value['id'] === 'string' &&
    isPositiveInteger(value['version']) &&
    typeof value['editor'] === 'string'
  );
}

function isNonNegativeInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isBoundedString(value: unknown, maxLen: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLen &&
    /^[\x20-\x7e]+$/.test(value)
  );
}

export function isValidEnvelope(env: unknown): env is SyncEnvelope {
  if (typeof env !== 'object' || env === null) return false;
  const e = env as {
    from?: unknown;
    op?: {
      kind?: unknown;
      id?: unknown;
      to?: unknown;
      elements?: unknown;
      element?: unknown;
      layer?: unknown;
      layers?: unknown;
      version?: unknown;
      editor?: unknown;
    };
  };
  if (typeof e.from !== 'string' || typeof e.op !== 'object' || e.op === null) return false;
  const op = e.op;
  switch (op.kind) {
    case 'upsert':
      return isValidElement(op.element);
    case 'remove':
      return typeof op.id === 'string' && isOptional(op.editor, isString);
    case 'batch': {
      const ops = (op as Record<string, unknown>)['ops'];
      return (
        Array.isArray(ops) &&
        ops.length >= 1 &&
        ops.length <= maxBatchOps &&
        ops.every(isValidBatchOp)
      );
    }
    case 'unsupported': {
      const reply = op as Record<string, unknown>;
      return (
        isNonNegativeInteger(reply['protocolVersion']) &&
        isNonNegativeInteger(reply['minProtocolVersion']) &&
        typeof reply['reason'] === 'string'
      );
    }
    case 'clear':
    case 'request-snapshot':
    case 'presence':
    case 'presence-leave':
      return true;
    case 'capabilities': {
      const caps = op as Record<string, unknown>;
      const session = caps['session'];
      return (
        isValidCapabilities(caps['capabilities']) &&
        (session === undefined || (typeof session === 'string' && session.length <= maxIdLength))
      );
    }
    case 'snapshot':
      return (
        typeof op.to === 'string' &&
        Array.isArray(op.elements) &&
        (op.layers === undefined || Array.isArray(op.layers))
      );
    case 'layer-upsert':
      return (
        isValidLayerDefinition(op.layer) &&
        isValidLayerVersion(op.version) &&
        typeof op.editor === 'string'
      );
    case 'layer-remove':
      return (
        typeof op.id === 'string' &&
        isValidLayerVersion(op.version) &&
        typeof op.editor === 'string'
      );
    case 'fog-meta':
      return isValidFogMetaRecord((op as Record<string, unknown>)['record']);
    case 'fog-patch': {
      const patchOp = op as Record<string, unknown>;
      if (!isBoundedString(patchOp['generation'], 128)) return false;
      if (!Array.isArray(patchOp['tiles'])) return false;
      const patchTiles = patchOp['tiles'] as unknown[];
      if (patchTiles.length > FOG_PATCH_MAX_TILES) return false;
      const patchSeen = new Set<string>();
      for (const tile of patchTiles) {
        if (!isValidFogTileRecord(tile)) return false;
        if ((tile as FogTileRecord).generation !== patchOp['generation']) return false;
        const key = `${(tile as FogTileRecord).x},${(tile as FogTileRecord).y}`;
        if (patchSeen.has(key)) return false;
        patchSeen.add(key);
      }
      return true;
    }
    case 'extension':
      return (
        isBoundedString((op as Record<string, unknown>)['extensionKind'], 128) &&
        Object.prototype.hasOwnProperty.call(op, 'payload')
      );
    default:
      return false;
  }
}

// Lengths are UTF-16 code units, not bytes; undefined is an absent optional field.
function isAtMost(value: string | undefined, max: number): boolean {
  return value === undefined || value.length <= max;
}

export const ELEMENT_LIMIT_NAMES = [
  'maxIdLength',
  'maxShortStringLength',
  'maxTextLength',
  'maxSrcLength',
  'maxStrokePoints',
] as const satisfies readonly (keyof typeof SYNC_LIMITS)[];

export type ElementLimits = Readonly<Record<(typeof ELEMENT_LIMIT_NAMES)[number], number>>;

export function elementWithinLimits(el: DeepReadonly<SyncElement>, limits: ElementLimits): boolean {
  const { maxIdLength, maxShortStringLength, maxTextLength, maxSrcLength, maxStrokePoints } =
    limits;
  if (
    !isAtMost(el.id, maxIdLength) ||
    !isAtMost(el.layerId, maxIdLength) ||
    !isAtMost(el.groupId, maxIdLength) ||
    !isAtMost(el.parentId, maxIdLength) ||
    !isAtMost(el.editor, maxShortStringLength) ||
    !isAtMost(el.audience, maxShortStringLength) ||
    !isAtMost(el.ownerId, maxShortStringLength)
  ) {
    return false;
  }
  switch (el.type) {
    case 'stroke':
      return el.points.length <= maxStrokePoints && isAtMost(el.color, maxShortStringLength);
    case 'note':
      return (
        isAtMost(el.text, maxTextLength) &&
        isAtMost(el.backgroundColor, maxShortStringLength) &&
        isAtMost(el.textColor, maxShortStringLength)
      );
    case 'arrow':
      return (
        isAtMost(el.color, maxShortStringLength) &&
        isAtMost(el.label, maxTextLength) &&
        isAtMost(el.fromBinding?.elementId, maxIdLength) &&
        isAtMost(el.toBinding?.elementId, maxIdLength) &&
        isOptional(el.fixedSegments, isFixedSegments)
      );
    case 'image':
      return isAtMost(el.src, maxSrcLength);
    case 'html':
      return (
        isAtMost(el.domId, maxShortStringLength) && isAtMost(el.htmlType, maxShortStringLength)
      );
    case 'text':
      return (
        isAtMost(el.text, maxTextLength) &&
        isAtMost(el.color, maxShortStringLength) &&
        isAtMost(el.containerId, maxIdLength)
      );
    case 'shape':
      return (
        isAtMost(el.strokeColor, maxShortStringLength) &&
        isAtMost(el.fillColor, maxShortStringLength)
      );
    case 'extension':
      return isAtMost(el.extensionType, maxShortStringLength);
  }
}

/** Returns `el` without a `link` that is not an allowed string of at most 2048 characters. */
export function sanitizeElementLink<T extends SyncElement>(el: T): T {
  // Wire data may carry any value here despite the static type.
  const link: unknown = el.link;
  if (link === undefined) return el;
  if (typeof link === 'string' && isAllowedLink(link)) return el;
  const rest: T = { ...el };
  delete rest.link;
  return rest;
}

/** True for https:, http:, data:image/ and relative URLs; false for every other scheme. */
export function isAllowedImageSrcScheme(src: string): boolean {
  // Browsers strip tabs and newlines inside a scheme, so `java\tscript:` would still run.
  for (let i = 0; i < src.length; i++) {
    const code = src.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  const url = src.replace(/^ +/, '');
  const colon = url.indexOf(':');
  const end = url.search(/[/?#]/);
  if (colon === -1 || (end !== -1 && end < colon)) return true;
  // Case-insensitive match instead of lowercasing: data URLs can be megabytes long.
  return /^(?:https?:|data:image\/)/i.test(url);
}

/** Whether an already-valid legacy envelope stays within `SYNC_LIMITS`; authority:1 does not use it. */
export function isWithinSyncLimits(env: SyncEnvelope): boolean {
  if (!isAtMost(env.from, maxIdLength)) return false;
  const op = env.op;
  switch (op.kind) {
    case 'upsert':
      return elementWithinLimits(op.element, SYNC_LIMITS);
    case 'remove':
      return isAtMost(op.id, maxIdLength) && isAtMost(op.editor, maxIdLength);
    case 'batch':
      return (
        op.ops.length <= maxBatchOps &&
        op.ops.every((inner) =>
          inner.kind === 'upsert'
            ? elementWithinLimits(inner.element, SYNC_LIMITS)
            : isAtMost(inner.id, maxIdLength) && isAtMost(inner.editor, maxIdLength),
        )
      );
    case 'unsupported':
      return isAtMost(op.reason, maxShortStringLength);
    case 'snapshot':
      return (
        isAtMost(op.to, maxIdLength) &&
        op.elements.length <= maxSnapshotElements &&
        (op.layers === undefined || op.layers.length <= maxSnapshotElements)
      );
    case 'layer-upsert':
      return (
        isAtMost(op.layer.id, maxIdLength) &&
        isAtMost(op.layer.name, maxShortStringLength) &&
        isAtMost(op.editor, maxIdLength)
      );
    case 'layer-remove':
      return isAtMost(op.id, maxIdLength) && isAtMost(op.editor, maxIdLength);
    default:
      return true;
  }
}

export function parseEnvelope(message: string): SyncEnvelope | null {
  if (!hasJsonDepthAtMost(message, maxReceivedJsonDepth)) return null;
  try {
    const env: unknown = JSON.parse(message);
    return isValidEnvelope(env) && isWithinSyncLimits(env) ? env : null;
  } catch {
    return null;
  }
}

function isValidTombstones(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > maxSnapshotElements) return false;
  return value.every(
    (tomb: unknown) =>
      isRecord(tomb) &&
      Object.keys(tomb).length === 3 &&
      isBoundedId(tomb['id']) &&
      isPositiveInteger(tomb['version']) &&
      isBoundedId(tomb['editor']),
  );
}

function isBoundedId(value: unknown): boolean {
  return typeof value === 'string' && value.length <= maxIdLength;
}

/** `parseEnvelope` plus the protocol-2 legacy wire rules: v2 elements, versioned removes, valid tombstones. */
export function parseLegacyEnvelope(message: string): SyncEnvelope | null {
  const env = parseEnvelope(message);
  if (!env) return null;
  const op = env.op;
  switch (op.kind) {
    case 'upsert':
      return 'index' in op.element ? env : null;
    case 'remove':
      return isPositiveInteger(op.version) && isBoundedId(op.editor) ? env : null;
    case 'batch':
      // Batch removes are already versioned by isValidEnvelope; upserts must be v2.
      return op.ops.every((inner) => inner.kind === 'remove' || 'index' in inner.element)
        ? env
        : null;
    case 'clear':
    case 'snapshot':
      return isValidTombstones(op.tombstones) ? env : null;
    default:
      return env;
  }
}

export function applyOpToMap<TElement extends SyncElement>(
  map: Map<string, TElement>,
  op: ElementSyncOp<TElement> | NonElementSyncOp,
): void {
  switch (op.kind) {
    case 'upsert':
      map.set(op.element.id, op.element);
      break;
    case 'remove':
      map.delete(op.id);
      break;
    case 'batch':
      for (const inner of op.ops) applyOpToMap(map, inner);
      break;
    case 'clear':
      map.clear();
      break;
    case 'request-snapshot':
    case 'snapshot':
    case 'presence':
    case 'presence-leave':
    case 'capabilities':
    case 'layer-upsert':
    case 'layer-remove':
    case 'fog-meta':
    case 'fog-patch':
    case 'extension':
    case 'unsupported':
      break;
  }
}

function isValidCapabilities(value: unknown): value is SyncCapabilities {
  if (!isRecord(value)) return false;
  if (!Number.isSafeInteger(value['protocolVersion']) || (value['protocolVersion'] as number) < 1) {
    return false;
  }
  if (!Array.isArray(value['extensionKinds'])) {
    return false;
  }
  const kinds = value['extensionKinds'] as unknown[];
  const inventory = value['authorityExtensions'];
  if (inventory !== undefined) {
    if (value['authority'] !== 1 || !Array.isArray(inventory) || inventory.length > 256)
      return false;
    const seen = new Set<string>();
    for (const entry of inventory) {
      if (
        !isRecord(entry) ||
        Object.keys(entry).length !== 3 ||
        !isBoundedString(entry['key'], 128) ||
        !isBoundedString(entry['pluginName'], 128) ||
        typeof entry['version'] !== 'number' ||
        !Number.isSafeInteger(entry['version']) ||
        entry['version'] < 1 ||
        seen.has(entry['key'])
      )
        return false;
      seen.add(entry['key']);
    }
  }
  return (
    value['elementEnvelope'] === true &&
    (value['elementHierarchy'] === undefined || value['elementHierarchy'] === 1) &&
    (!Object.prototype.hasOwnProperty.call(value, 'authority') || value['authority'] === 1) &&
    kinds.length <= 256 &&
    kinds.every((kind) => isBoundedString(kind, 128))
  );
}

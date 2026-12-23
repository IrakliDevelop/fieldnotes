import { createHash } from 'node:crypto';
import {
  ELEMENT_COUNT_SCRIPT,
  ELEMENT_MIGRATE_SCRIPT,
  ELEMENT_SNAPSHOT_SCRIPT,
  ELEMENT_WRITE_SCRIPT,
  FIELD_REPLACE_SCRIPT,
  LAYER_COUNT_SCRIPT,
  LAYER_STORE_ID_SCRIPT,
  LAYER_WRITE_SCRIPT,
  TOMBSTONE_EXPIRE_SCRIPT,
} from '../element-scripts';

type Store = Map<string, Map<string, string>>;
interface Stamp {
  version: number;
  editor?: string;
}

/** Like cjson: arrays decode to tables, a lone surrogate escape fails to decode. */
function decode(raw: string | undefined): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(raw, (_key, item: unknown) => {
      if (typeof item === 'string' && /\p{Surrogate}/u.test(item)) throw new Error('surrogate');
      return item;
    });
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

const sha1 = (value: string) => createHash('sha1').update(value).digest('hex');

function digest(values: (string | undefined)[]): string {
  return sha1(values.map((value) => (value === undefined ? '-' : sha1(value))).join(''));
}

function hash(store: Store, key: string): Map<string, string> {
  let fields = store.get(key);
  if (!fields) {
    fields = new Map();
    store.set(key, fields);
  }
  return fields;
}

function write(store: Store, [elementsKey, tombstonesKey]: string[], argv: string[]): unknown {
  if (!elementsKey || !tombstonesKey) throw new Error('element write takes two keys');
  const [mode = '', id = '', expectedRaw = '', payload = '', given] = argv;
  if (mode === 'clear') {
    const expected = JSON.parse(argv[1] ?? '') as Record<string, Stamp>;
    const pairs = argv.slice(3);
    const ids = pairs.filter((_, i) => i % 2 === 0);
    if (
      ids.length !== Object.keys(expected).length ||
      pairs.length % 2 !== 0 ||
      new Set(ids).size !== ids.length ||
      ids.some((tombstoneId) => !Object.hasOwn(expected, tombstoneId))
    ) {
      throw new Error('clear tombstones must match the expected ids');
    }
    const fields = [...(store.get(elementsKey) ?? [])];
    const sorted = [...fields].sort(([a], [b]) => (a < b ? -1 : 1)).flat();
    const conflict = [0, digest(sorted), fields.flat()];
    if (argv[2]) {
      if (argv[2] !== conflict[1]) return conflict;
    } else {
      for (const [field, raw] of fields) {
        const element = decode(raw);
        const want = expected[field];
        if (
          !element ||
          want?.version !== element['version'] ||
          want?.editor !== element['editor']
        ) {
          return conflict;
        }
      }
      if (fields.length !== ids.length) return conflict;
    }
    store.delete(elementsKey);
    for (let i = 0; i < pairs.length; i += 2) {
      hash(store, tombstonesKey).set(pairs[i] ?? '', pairs[i + 1] ?? '');
    }
    return [1];
  }
  const element = store.get(elementsKey)?.get(id);
  const tombstone = store.get(tombstonesKey)?.get(id);
  const conflict = [0, digest([element, tombstone]), element ?? null, tombstone ?? null];
  if (given !== undefined) {
    if (given !== conflict[1]) return conflict;
  } else {
    const raw = element ?? tombstone;
    const expected = expectedRaw === '' ? undefined : (JSON.parse(expectedRaw) as Stamp);
    const current = decode(raw);
    if (raw !== undefined && (!current || !expected)) return conflict;
    if (current?.['version'] !== expected?.version || current?.['editor'] !== expected?.editor) {
      return conflict;
    }
  }
  const [target, other] =
    mode === 'upsert' ? [elementsKey, tombstonesKey] : [tombstonesKey, elementsKey];
  hash(store, target).set(id, payload);
  store.get(other)?.delete(id);
  return [1];
}

function migrate(store: Store, [elementsKey]: string[], argv: string[]): unknown {
  if (!elementsKey) throw new Error('element migration takes one key');
  const fields = store.get(elementsKey);
  for (let i = 0; i < argv.length; i += 2) {
    const element = decode(fields?.get(argv[i] ?? ''));
    if (element && element['index'] === undefined) fields?.set(argv[i] ?? '', argv[i + 1] ?? '');
  }
  return 1;
}

/**
 * Runs the TypeScript twin of an element Lua script over a fake store; undefined for other scripts.
 * `ttls` holds key expiries in seconds; a key without an entry has none.
 */
export function emulateElementScript(
  store: Store,
  script: string,
  options: { keys: string[]; arguments: string[] },
  ttls = new Map<string, number>(),
): unknown {
  if (script === LAYER_STORE_ID_SCRIPT) {
    const [key = ''] = options.keys;
    const [field = '', candidate = '', ttl] = options.arguments;
    const fields = hash(store, key);
    if (!fields.has(field)) fields.set(field, candidate);
    if (ttl !== undefined && !ttls.has(key)) ttls.set(key, Number(ttl));
    return fields.get(field);
  }
  if (script === LAYER_COUNT_SCRIPT) {
    const fields = store.get(options.keys[0] ?? '');
    return (fields?.size ?? 0) - (fields?.has(options.arguments[0] ?? '') ? 1 : 0);
  }
  if (script === ELEMENT_WRITE_SCRIPT) return write(store, options.keys, options.arguments);
  if (script === ELEMENT_MIGRATE_SCRIPT) return migrate(store, options.keys, options.arguments);
  if (script === ELEMENT_SNAPSHOT_SCRIPT) {
    return options.keys.map((key) => [...(store.get(key) ?? [])].flat());
  }
  if (script === LAYER_WRITE_SCRIPT) {
    const [id = '', expected = '', payload = ''] = options.arguments;
    const current = store.get(options.keys[0] ?? '')?.get(id);
    const found = current === undefined ? '' : sha1(current);
    if (found !== expected) return [0, found, current ?? null];
    hash(store, options.keys[0] ?? '').set(id, payload);
    return [1];
  }
  if (script === ELEMENT_COUNT_SCRIPT) return store.get(options.keys[0] ?? '')?.size ?? 0;
  if (script === TOMBSTONE_EXPIRE_SCRIPT) {
    const tombstones = store.get(options.keys[0] ?? '');
    const argv = options.arguments;
    for (let i = 0; i < argv.length; i += 2) {
      if (tombstones?.get(argv[i] ?? '') === argv[i + 1]) tombstones?.delete(argv[i] ?? '');
    }
    return 1;
  }
  if (script === FIELD_REPLACE_SCRIPT) {
    const fields = store.get(options.keys[0] ?? '');
    const argv = options.arguments;
    for (let i = 0; i < argv.length; i += 3) {
      if (fields?.get(argv[i] ?? '') === argv[i + 1]) fields?.set(argv[i] ?? '', argv[i + 2] ?? '');
    }
    return 1;
  }
  return undefined;
}

/**
 * Versioned element compare-and-set. KEYS[1] is the room element hash, KEYS[2] its tombstone hash.
 * upsert/remove ARGV: mode, id, expected JSON {version, editor?} ('' = no record), JSON to store,
 * optional digest. Without a digest the current record is the element, else the tombstone; it must
 * decode to a table and match the expected version and editor. With a digest the write applies
 * while the digest of both raw values is unchanged. Returns {1} or {0, digest, element, tombstone}.
 * clear ARGV: 'clear', JSON {id: {version, editor?}}, digest ('' = none), then id and tombstone
 * JSON pairs whose ids must equal the expected ids. Without a digest every element field must
 * decode and match its expected entry; with one, the digest of all fields must be unchanged.
 * Returns {1} or {0, digest, HGETALL}. A conflict leaves decoding to the caller, whose validators
 * accept records cjson rejects (a lone surrogate escape).
 */
export const ELEMENT_WRITE_SCRIPT = `
local function decode(raw)
  local ok, value = pcall(cjson.decode, raw)
  if ok and type(value) == 'table' then return value end
  return nil
end

-- sha1hex over the sha1hex of each value; '-' (never a hash) marks an absent one.
local function digest(values, n)
  local parts = {}
  for i = 1, n do
    if values[i] then parts[i] = redis.sha1hex(values[i]) else parts[i] = '-' end
  end
  return redis.sha1hex(table.concat(parts))
end

if ARGV[1] == 'clear' then
  local expected = cjson.decode(ARGV[2])
  local count = 0
  for _ in pairs(expected) do count = count + 1 end
  if (#ARGV - 3) ~= count * 2 then
    return redis.error_reply('clear tombstones must match the expected ids')
  end
  local seen = {}
  for i = 4, #ARGV, 2 do
    local id = ARGV[i]
    if expected[id] == nil or seen[id] then
      return redis.error_reply('clear tombstones must match the expected ids')
    end
    seen[id] = true
  end
  local fields = redis.call('HGETALL', KEYS[1])
  local function conflict()
    local values, names = {}, {}
    for i = 1, #fields, 2 do
      values[fields[i]] = fields[i + 1]
      names[#names + 1] = fields[i]
    end
    table.sort(names)
    local sorted = {}
    for _, name in ipairs(names) do
      sorted[#sorted + 1] = name
      sorted[#sorted + 1] = values[name]
    end
    return {0, digest(sorted, #sorted), fields}
  end
  if ARGV[3] ~= '' then
    local reply = conflict()
    if reply[2] ~= ARGV[3] then return reply end
  else
    for i = 1, #fields, 2 do
      local element = decode(fields[i + 1])
      local want = expected[fields[i]]
      if not element or not want or want.version ~= element.version or want.editor ~= element.editor then
        return conflict()
      end
    end
    if #fields / 2 ~= count then return conflict() end
  end
  redis.call('DEL', KEYS[1])
  for i = 4, #ARGV, 2 do redis.call('HSET', KEYS[2], ARGV[i], ARGV[i + 1]) end
  return {1}
end

local id = ARGV[2]
local element = redis.call('HGET', KEYS[1], id)
local tombstone = redis.call('HGET', KEYS[2], id)
local function conflict() return {0, digest({element, tombstone}, 2), element, tombstone} end
if ARGV[5] then
  local reply = conflict()
  if ARGV[5] ~= reply[2] then return reply end
else
  local raw = element or tombstone
  local expected = nil
  if ARGV[3] ~= '' then expected = cjson.decode(ARGV[3]) end
  if raw then
    local current = decode(raw)
    if not current or not expected or current.version ~= expected.version or current.editor ~= expected.editor then
      return conflict()
    end
  elseif expected then
    return conflict()
  end
end
if ARGV[1] == 'upsert' then
  redis.call('HSET', KEYS[1], id, ARGV[4])
  redis.call('HDEL', KEYS[2], id)
else
  redis.call('HDEL', KEYS[1], id)
  redis.call('HSET', KEYS[2], id, ARGV[4])
end
return {1}
`;

/**
 * Pre-F1 room migration. KEYS[1] is the room element hash; ARGV holds id and element JSON pairs.
 * Writes a field only while it still exists without an `index`, so racing instances agree.
 */
export const ELEMENT_MIGRATE_SCRIPT = `
for i = 1, #ARGV, 2 do
  local raw = redis.call('HGET', KEYS[1], ARGV[i])
  if raw then
    local ok, element = pcall(cjson.decode, raw)
    if ok and type(element) == 'table' and element.index == nil then
      redis.call('HSET', KEYS[1], ARGV[i], ARGV[i + 1])
    end
  end
end
return 1
`;

/** Reads KEYS[1] (elements) and KEYS[2] (tombstones) in one step: {elements HGETALL, tombstones HGETALL}. */
export const ELEMENT_SNAPSHOT_SCRIPT = `
return {redis.call('HGETALL', KEYS[1]), redis.call('HGETALL', KEYS[2])}
`;

/** Live element count: KEYS[1] is the room element hash; tombstones live in a separate hash. */
export const ELEMENT_COUNT_SCRIPT = `return redis.call('HLEN', KEYS[1])`;

/** Deletes expired tombstones from KEYS[1]; ARGV holds id and read value pairs, deleted only if unchanged. */
export const TOMBSTONE_EXPIRE_SCRIPT = `
for i = 1, #ARGV, 2 do
  if redis.call('HGET', KEYS[1], ARGV[i]) == ARGV[i + 1] then
    redis.call('HDEL', KEYS[1], ARGV[i])
  end
end
return 1
`;

/** Rewrites fields of KEYS[1]; ARGV holds id, read value and new value triples, written only if unchanged. */
export const FIELD_REPLACE_SCRIPT = `
for i = 1, #ARGV, 3 do
  if redis.call('HGET', KEYS[1], ARGV[i]) == ARGV[i + 1] then
    redis.call('HSET', KEYS[1], ARGV[i], ARGV[i + 2])
  end
end
return 1
`;

// Longer than SYNC_LIMITS.maxIdLength, so no layer op of any relay version can write this field.
export const LAYER_STORE_ID_FIELD = '__fieldnotes_layer_store_id__'.padEnd(300, '_');

/**
 * Layer store id. KEYS[1] is the room layers hash; ARGV: reserved field, candidate id, optional
 * ttlSeconds. Keeps the first id written, gives a key without expiry the TTL and returns the id.
 */
export const LAYER_STORE_ID_SCRIPT = `
redis.call('HSETNX', KEYS[1], ARGV[1], ARGV[2])
if ARGV[3] and redis.call('TTL', KEYS[1]) == -1 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end
return redis.call('HGET', KEYS[1], ARGV[1])
`;

/** Layer record count: KEYS[1] is the room layers hash; ARGV[1] the reserved field it leaves out. */
export const LAYER_COUNT_SCRIPT = `
return redis.call('HLEN', KEYS[1]) - redis.call('HEXISTS', KEYS[1], ARGV[1])
`;

/**
 * Layer compare-and-set. KEYS[1] is the room layer hash; ARGV: id, the expected sha1hex of the stored
 * value ('' = absent), JSON to store. Writes only while the digest matches; returns {1} or
 * {0, digest ('' when absent), raw or nil}. A digest, not the raw value, because clients decode bytes
 * that are not UTF-8 lossily. Ordering stays in TypeScript: Lua string comparison differs from JS.
 */
export const LAYER_WRITE_SCRIPT = `
local current = redis.call('HGET', KEYS[1], ARGV[1])
local digest = ''
if current then digest = redis.sha1hex(current) end
if digest ~= ARGV[2] then return {0, digest, current} end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
return {1}
`;

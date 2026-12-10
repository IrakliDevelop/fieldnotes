/** Every string in `table`, at any depth, wrapped as `[…]`. Functions are kept. */
export function pseudoStrings<T>(table: T): T {
  // The casts rebuild the same shape: strings stay strings, records stay records.
  if (typeof table === 'string') return `[${table}]` as T;
  if (typeof table !== 'object' || table === null) return table;
  return Object.fromEntries(
    Object.entries(table).map(([key, value]) => [key, pseudoStrings<unknown>(value)]),
  ) as T;
}

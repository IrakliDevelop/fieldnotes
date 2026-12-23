/** Reads one cell of a 128x128 fog tile, independently of the tile codec under test. */
export function getBit(bytes: Uint8Array, col: number, row: number): boolean {
  const index = row * 128 + col;
  return (((bytes[index >> 3] ?? 0) >> (7 - (index & 7))) & 1) === 1;
}

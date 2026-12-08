export type LayoutTier = 'wide' | 'narrow' | 'compact';

/** The playground's tiers (`layout.css`), measured on the editor's container. */
export function layoutTier(width: number, finePointer: boolean): LayoutTier {
  if (width >= 901 && finePointer) return 'wide';
  return width <= 600 ? 'compact' : 'narrow';
}

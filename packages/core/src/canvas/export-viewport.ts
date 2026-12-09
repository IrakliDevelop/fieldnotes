import type { ExportDefaults } from './viewport';
import type { ExportImageOptions } from './export-image';
import type { ExportSvgOptions } from './export-svg';
import type { ExportPdfOptions } from './export-pdf';
import type { HtmlPainterRegistry } from './html-painter-registry';
import type { ElementRegistry } from '../elements/element-registry';
import type { RenderHooks } from './render-hooks';
import type { ResolvedTheme } from './theme';

/** Anything the export functions can read a store, layers and option defaults from. */
export interface ExportSource {
  exportDefaults(): ExportDefaults;
}

/** Fills unset export options from the viewport; `expectedCanvasTypes` is unioned with the painters'. */
export function completeExportOptions<
  T extends ExportImageOptions | ExportSvgOptions | ExportPdfOptions,
>(
  options: T | undefined,
  defaults: {
    htmlPainters: HtmlPainterRegistry;
    elementRegistry: ElementRegistry;
    renderHooks: RenderHooks;
    /** Copied as `{ base, tokens }`. */
    theme: Pick<ResolvedTheme, 'base' | 'tokens'>;
  },
): T {
  const base = (options ?? {}) as T;
  const htmlPainters = base.htmlPainters ?? defaults.htmlPainters;
  const declared = htmlPainters.canvasTypes;
  const expectedCanvasTypes = base.expectedCanvasTypes
    ? new Set([...declared, ...base.expectedCanvasTypes])
    : declared;
  return {
    ...base,
    htmlPainters,
    expectedCanvasTypes,
    elementRegistry: base.elementRegistry ?? defaults.elementRegistry,
    renderHooks: base.renderHooks ?? defaults.renderHooks,
    theme: base.theme ?? { base: defaults.theme.base, tokens: defaults.theme.tokens },
  };
}

import type { ArrowStrokeStyle, ElementStyle, Tool, Viewport } from '@fieldnotes/core';
import { createColorPicker, DEFAULT_FILL_SWATCHES } from './color-picker';
import type { ColorPickerOptions, ColorSwatch } from './color-picker';
import { createChoices, createField, createNumberField, createSlider } from './controls';
import { builtinSections, createArrange } from './format-sections';
import type { FormatContext, FormatSection } from './format-sections';
import { createPieceBase } from './piece';
import type { PieceOptions, UiPiece } from './types';

/** A style key the format panel can show. */
export type StyleKey = keyof ElementStyle;

/** Options for createFormatPanel. */
export interface FormatPanelOptions extends PieceOptions {
  /** Only these style keys may appear. Default: all six. */
  keys?: readonly StyleKey[];
  /** Swatches for the stroke and fill pickers. */
  swatches?: { color?: readonly ColorSwatch[]; fillColor?: readonly ColorSwatch[] };
  /** Host sections, shown after the package's own. */
  sections?: readonly FormatSection[];
  /** False leaves out the arrange section. Default true. */
  arrange?: boolean;
  /** Called after every render with whether the panel shows anything. */
  onContentChange?(hasContent: boolean): void;
}

const STYLE_KEYS: readonly StyleKey[] = [
  'color',
  'fillColor',
  'strokeWidth',
  'opacity',
  'fontSize',
  'strokeStyle',
];

interface StyleControl {
  readonly element: HTMLElement;
  show(style: ElementStyle, mixed: boolean): void;
}

/** Shows the style controls for the selection, or for the active tool when nothing is selected. */
export function createFormatPanel(
  viewport: Viewport,
  options: FormatPanelOptions = {},
): UiPiece<FormatPanelOptions> {
  const base = createPieceBase(
    viewport,
    'fieldnotes-ui-format-panel fieldnotes-ui-panel fieldnotes-ui-island',
    options,
  );
  const root = base.element;
  const doc = root.ownerDocument;
  const { toolManager } = viewport;
  root.setAttribute('role', 'region');
  let current = options;
  let controls = new Map<StyleKey, StyleControl>();
  let arrange: ReturnType<typeof createArrange> | null = null;
  const sectionElements: HTMLElement[] = [];
  const sectionCleanups: (() => void)[] = [];
  let reported = false;
  let shown = '';
  let subscribedTool: Tool | null = null;
  let renderedTool: Tool | null = null;
  let unsubscribeTool: (() => void) | undefined;
  let frame = 0;
  let destroyed = false;

  const selectionMode = () => viewport.getSelectedIds().length > 0;
  const apply = (style: ElementStyle) => {
    if (selectionMode()) viewport.applyStyleToSelection(style);
    else toolManager.activeTool?.setStyle?.(style);
  };

  const colorControl = (key: 'color' | 'fillColor'): StyleControl => {
    const strings = base.strings;
    const fill = key === 'fillColor';
    const swatches = fill
      ? (current.swatches?.fillColor ?? DEFAULT_FILL_SWATCHES)
      : current.swatches?.color;
    const pickerOptions: ColorPickerOptions = {
      label: fill ? strings.styleFill : strings.styleColor,
      ...(swatches ? { swatches } : {}),
      allowNone: fill,
      strings: current.strings,
      document: doc,
      injectStyles: false,
      onChange: (color) => apply({ [key]: color }),
    };
    const picker = createColorPicker(pickerOptions);
    picker.element.dataset.styleKey = key;
    return {
      element: picker.element,
      show: (style, mixed) => {
        const value = style[key];
        picker.update({ ...pickerOptions, mixed, ...(value === undefined ? {} : { value }) });
      },
    };
  };

  const fieldControl = (
    key: StyleKey,
    label: string,
    control: HTMLElement,
    show: (style: ElementStyle, mixed: boolean) => void,
  ): StyleControl => {
    const made = createField(doc, label);
    made.element.dataset.styleKey = key;
    made.body.append(control);
    return {
      element: made.element,
      show: (style, mixed) => {
        made.setMixed(mixed, base.strings.mixed);
        show(style, mixed);
      },
    };
  };

  const makeControl = (key: StyleKey): StyleControl => {
    const strings = base.strings;
    switch (key) {
      case 'color':
      case 'fillColor':
        return colorControl(key);
      case 'strokeWidth': {
        const slider = createSlider(doc, {
          label: strings.styleStrokeWidth,
          min: 1,
          max: 24,
          step: 1,
          onCommit: (strokeWidth) => apply({ strokeWidth }),
        });
        return fieldControl(key, strings.styleStrokeWidth, slider.element, (style) =>
          slider.show(style.strokeWidth),
        );
      }
      case 'opacity': {
        const slider = createSlider(doc, {
          label: strings.styleOpacity,
          min: 10,
          max: 100,
          step: 10,
          onCommit: (value) => apply({ opacity: value / 100 }),
        });
        return fieldControl(key, strings.styleOpacity, slider.element, (style) =>
          slider.show(style.opacity === undefined ? undefined : Math.round(style.opacity * 100)),
        );
      }
      case 'fontSize': {
        const number = createNumberField(doc, {
          label: strings.styleFontSize,
          min: 8,
          max: 200,
          placeholder: strings.mixed,
          onCommit: (fontSize) => apply({ fontSize }),
        });
        return fieldControl(key, strings.styleFontSize, number.element, (style) =>
          number.show(style.fontSize),
        );
      }
      case 'strokeStyle': {
        const choices = createChoices<ArrowStrokeStyle>(
          doc,
          [
            { label: strings.strokeSolid, value: 'solid' },
            { label: strings.strokeDashed, value: 'dashed' },
            { label: strings.strokeDotted, value: 'dotted' },
          ],
          (strokeStyle) => apply({ strokeStyle }),
        );
        return fieldControl(key, strings.styleStrokeStyle, choices.element, (style, mixed) =>
          choices.show(mixed ? undefined : (style.strokeStyle ?? 'solid')),
        );
      }
    }
  };

  const sync = () => {
    if (controls.size === 0) return;
    const details = selectionMode() ? viewport.getSelectionStyleDetails() : null;
    const style = details ? details.common : (toolManager.activeTool?.getStyle?.() ?? {});
    for (const [key, control] of controls) {
      control.show(style, details?.mixed.includes(key) ?? false);
    }
  };

  const clearSections = () => {
    for (const dispose of sectionCleanups.splice(0)) dispose();
    for (const element of sectionElements.splice(0)) element.remove();
  };

  const renderSections = (tool: Tool | null) => {
    const ctx: FormatContext = {
      viewport,
      toolName: tool?.name ?? '',
      tool: tool ?? undefined,
      selectedIds: viewport.getSelectedIds(),
    };
    for (const section of [...builtinSections(base.strings), ...(current.sections ?? [])]) {
      let made: ReturnType<FormatSection['render']>;
      try {
        if (!section.when(ctx)) continue;
        made = section.render(ctx);
      } catch {
        // A broken host section hides itself, not the panel.
        continue;
      }
      const element = 'element' in made ? made.element : made;
      if ('destroy' in made) sectionCleanups.push(() => made.destroy());
      element.dataset.section = section.id;
      root.insertBefore(element, arrange?.element ?? null);
      sectionElements.push(element);
    }
  };

  const hasContent = () =>
    controls.size > 0 || sectionElements.length > 0 || arrange?.element.hidden === false;
  const report = () => {
    reported = hasContent();
    root.toggleAttribute('data-empty', !reported);
    current.onContentChange?.(reported);
  };

  const render = () => {
    if (destroyed) return;
    clearSections();
    const selection = selectionMode();
    const tool = toolManager.activeTool;
    if (tool !== subscribedTool) {
      unsubscribeTool?.();
      unsubscribeTool = tool?.onOptionsChange?.(sync);
      subscribedTool = tool;
    }
    const available = selection
      ? viewport.getSelectionStyleSupport()
      : Object.keys(tool?.getStyle?.() ?? {});
    const allowed = current.keys ?? STYLE_KEYS;
    const keys = STYLE_KEYS.filter((key) => allowed.includes(key) && available.includes(key));
    // Strings and swatches change labels and palettes, so they rebuild like the key list.
    const signature = JSON.stringify([
      selection,
      keys,
      current.strings,
      current.swatches,
      current.arrange,
    ]);
    // In tool mode a new tool rebuilds even with the same keys, since `apply` targets it.
    if (signature !== shown || (!selection && tool !== renderedTool)) {
      shown = signature;
      renderedTool = tool;
      controls = new Map(keys.map((key) => [key, makeControl(key)]));
      arrange =
        current.arrange === false ? null : createArrange(doc, viewport, base.strings.arrange);
      root.replaceChildren(...[...controls.values()].map(({ element }) => element));
      if (arrange) root.append(arrange.element);
    }
    renderSections(tool);
    arrange?.sync();
    sync();
    report();
  };

  // The document's own window, so a piece built in another frame schedules there.
  const win = doc.defaultView ?? window;
  const scheduleSync = () => {
    if (frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      sync();
    });
  };

  root.setAttribute('aria-label', base.strings.formatPanel);
  render();
  base.onCleanup(viewport.onSelectionChange(render));
  base.onCleanup(toolManager.onChange(render));
  base.onCleanup(toolManager.onRegister(render));
  // The arrange buttons carry action labels and key names; rebuild them like a strings update.
  base.onCleanup(
    viewport.onStringsChange(() => {
      shown = '';
      render();
    }),
  );
  base.onCleanup(viewport.history.onChange(sync));
  base.onCleanup(viewport.store.on('update', scheduleSync));
  base.onCleanup(
    viewport.actions.onStateChange(() => {
      arrange?.sync();
      if (hasContent() !== reported) report();
    }),
  );
  base.onCleanup(() => {
    destroyed = true;
    clearSections();
    unsubscribeTool?.();
    win.cancelAnimationFrame(frame);
  });

  return {
    element: root,
    update: (next) => {
      if (destroyed) return;
      current = next ?? {};
      base.setStrings(current.strings);
      root.setAttribute('aria-label', base.strings.formatPanel);
      render();
    },
    destroy: base.destroy,
  };
}

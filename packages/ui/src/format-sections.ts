import { MAX_IMAGE_ALT_LENGTH } from '@fieldnotes/core';
import type { ArrowTool, EraserTool, NoteTool, TextTool, Tool, Viewport } from '@fieldnotes/core';
import { createActionButton } from './button';
import { createChoices, createField, createSlider } from './controls';
import type { UiStrings } from './strings';

/** What a format section sees when the panel renders. */
export interface FormatContext {
  readonly viewport: Viewport;
  /** The active tool's name, '' when none. */
  readonly toolName: string;
  readonly tool: Tool | undefined;
  readonly selectedIds: readonly string[];
}

/** A block of controls the format panel shows below the style fields while `when` holds. */
export interface FormatSection {
  readonly id: string;
  when(ctx: FormatContext): boolean;
  /** Called on each render while `when` is true. A returned `destroy` runs before the next render and on destroy. */
  render(ctx: FormatContext): HTMLElement | { readonly element: HTMLElement; destroy(): void };
}

const ARRANGE_IDS = [
  'arrange.bring-to-front',
  'arrange.bring-forward',
  'arrange.send-backward',
  'arrange.send-to-back',
  'arrange.align-left',
  'arrange.align-center',
  'arrange.align-right',
  'arrange.align-top',
  'arrange.align-middle',
  'arrange.align-bottom',
  'arrange.distribute-horizontal',
  'arrange.distribute-vertical',
  'arrange.flip-horizontal',
  'arrange.flip-vertical',
  'arrange.group',
  'arrange.ungroup',
  'arrange.toggle-lock',
] as const;

const NOTE_SIZES = [
  { w: 150, h: 75 },
  { w: 200, h: 100 },
  { w: 300, h: 150 },
] as const;

type OptionsTool = Tool & Required<Pick<Tool, 'getOptions' | 'onOptionsChange'>>;

function toolSection<T extends OptionsTool>(
  name: string,
  label: string,
  build: (doc: Document, tool: T) => { controls: HTMLElement[]; show(): void },
): FormatSection {
  return {
    id: name,
    when: (ctx) =>
      ctx.selectedIds.length === 0 &&
      ctx.toolName === name &&
      typeof ctx.tool?.getOptions === 'function' &&
      typeof ctx.tool.onOptionsChange === 'function',
    render: (ctx) => {
      // `when` checked the name and the option methods.
      const tool = ctx.tool as T;
      const doc = ctx.viewport.domLayer.ownerDocument;
      const field = createField(doc, label);
      const { controls, show } = build(doc, tool);
      field.body.append(...controls);
      show();
      return { element: field.element, destroy: tool.onOptionsChange(show) };
    },
  };
}

const imageOf = (viewport: Viewport, id: string | undefined) => {
  const element = id === undefined ? undefined : viewport.store.getById(id);
  return element?.type === 'image' ? element : undefined;
};

const editableImage = (viewport: Viewport, id: string | undefined) => {
  const image = imageOf(viewport, id);
  return image && !image.locked && !viewport.layerManager.isLayerLocked(image.layerId)
    ? image
    : undefined;
};

function altSection(label: string): FormatSection {
  return {
    id: 'image-alt',
    when: (ctx) =>
      ctx.selectedIds.length === 1 && editableImage(ctx.viewport, ctx.selectedIds[0]) !== undefined,
    render: ({ viewport, selectedIds: [id] }) => {
      const doc = viewport.domLayer.ownerDocument;
      const field = createField(doc, label);
      const input = doc.createElement('textarea');
      input.className = 'fieldnotes-ui-alt';
      input.rows = 2;
      input.maxLength = MAX_IMAGE_ALT_LENGTH;
      const show = () => {
        input.value = imageOf(viewport, id)?.alt ?? '';
      };
      const commit = () => {
        const image = editableImage(viewport, id);
        const alt = input.value.trim();
        if (!image || alt === (image.alt ?? '')) return;
        viewport.transaction(() => viewport.store.update(image.id, { alt }));
      };
      input.addEventListener('change', commit);
      field.body.append(input);
      show();
      // Undo, redo and remote edits refresh the text, except under the caret.
      const unsubscribe = viewport.store.on('update', ({ current }) => {
        if (current.id === id && !input.matches(':focus')) show();
      });
      // Capture runs before the board's pointerdown opens a gesture, so the edit is its own step.
      const onPress = (event: PointerEvent) => {
        if (event.target !== input) commit();
      };
      doc.addEventListener('pointerdown', onPress, true);
      const destroy = () => {
        unsubscribe();
        doc.removeEventListener('pointerdown', onPress, true);
      };
      return { element: field.element, destroy };
    },
  };
}

/** Internal. The package's sections for core tool options that are not style keys. */
export function builtinSections(strings: UiStrings): FormatSection[] {
  return [
    toolSection<EraserTool>('eraser', strings.eraser, (doc, tool) => {
      const size = createSlider(doc, {
        label: strings.eraserSize,
        min: 5,
        max: 60,
        step: 5,
        onCommit: (radius) => tool.setOptions({ radius }),
      });
      const mode = createChoices<'partial' | 'stroke'>(
        doc,
        [
          { label: strings.eraserPartial, value: 'partial' },
          { label: strings.eraserStroke, value: 'stroke' },
        ],
        (value) => tool.setOptions({ mode: value }),
      );
      return {
        controls: [size.element, mode.element],
        show: () => {
          const options = tool.getOptions();
          size.show(options.radius);
          mode.show(options.mode);
        },
      };
    }),
    toolSection<ArrowTool>('arrow', strings.arrowRouting, (doc, tool) => {
      const routing = createChoices<'bezier' | 'elbow'>(
        doc,
        [
          { label: strings.routingBezier, value: 'bezier' },
          { label: strings.routingElbow, value: 'elbow' },
        ],
        (value) => tool.setOptions({ routing: value }),
      );
      return {
        controls: [routing.element],
        show: () => routing.show(tool.getOptions().routing),
      };
    }),
    toolSection<TextTool>('text', strings.textAlign, (doc, tool) => {
      const align = createChoices<'left' | 'center' | 'right'>(
        doc,
        [
          { label: strings.alignLeft, value: 'left' },
          { label: strings.alignCenter, value: 'center' },
          { label: strings.alignRight, value: 'right' },
        ],
        (textAlign) => tool.setOptions({ textAlign }),
      );
      return {
        controls: [align.element],
        show: () => align.show(tool.getOptions().textAlign),
      };
    }),
    toolSection<NoteTool>('note', strings.noteSize, (doc, tool) => {
      const [small, medium, large] = NOTE_SIZES;
      const size = createChoices<(typeof NOTE_SIZES)[number]>(
        doc,
        [
          { label: strings.sizeSmall, value: small },
          { label: strings.sizeMedium, value: medium },
          { label: strings.sizeLarge, value: large },
        ],
        (value) => tool.setOptions({ size: value }),
      );
      return {
        controls: [size.element],
        show: () => {
          const current = tool.getOptions().size;
          size.show(NOTE_SIZES.find((s) => s.w === current?.w && s.h === current.h));
        },
      };
    }),
    altSection(strings.imageAlt),
  ];
}

/** Internal. Order, align, distribute, flip, group and lock buttons, each shown while enabled. */
export function createArrange(
  doc: Document,
  viewport: Viewport,
  label: string,
): { element: HTMLElement; sync(): void } {
  const field = createField(doc, label);
  field.element.dataset.section = 'arrange';
  const buttons = ARRANGE_IDS.flatMap((id) => {
    const made = createActionButton(doc, viewport, id, { icon: true, hint: false });
    if (!made) return [];
    made.button.addEventListener('click', () => viewport.actions.run(id, { source: 'api' }));
    field.body.append(made.button);
    // The shortcut text after the label survives a relabel.
    return [{ ...made, id, suffix: made.button.title.slice(made.label.length) }];
  });
  return {
    element: field.element,
    sync() {
      const ctx = { viewport, store: viewport.store, selectedIds: viewport.getSelectedIds() };
      for (const { id, action, button, suffix } of buttons) {
        button.hidden = !viewport.actions.isEnabled(id);
        const text = typeof action.label === 'function' ? action.label(ctx) : action.label;
        button.setAttribute('aria-label', text);
        button.title = text + suffix;
        const visible = button.querySelector('.fieldnotes-ui-button-label');
        if (visible) visible.textContent = text;
      }
      field.element.hidden = buttons.every(({ button }) => button.hidden);
    },
  };
}

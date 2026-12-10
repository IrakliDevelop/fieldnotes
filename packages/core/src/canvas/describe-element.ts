import { reportFailure } from '../core/report-failure';
import { getBoundText } from '../elements/bound-text';
import { DEFAULT_NOTE_FONT_SIZE } from '../elements/element-factory';
import type { ElementRegistry } from '../elements/element-registry';
import type { ElementStore } from '../elements/element-store';
import { parseStyledRuns } from '../elements/note-sanitizer';
import type { ArrowElement, CanvasElement, ExtensionElementEnvelope } from '../elements/types';
import type { A11yStrings } from './a11y-strings';
import { formatString } from './board-strings';
import type { StringEntry } from './board-strings';

/** Longest excerpt of element text spoken in a description. */
export const EXCERPT_MAX_CHARS = 80;

/** Collapses whitespace and shortens to `max` characters at a word boundary. */
export function excerpt(text: string, max = EXCERPT_MAX_CHARS): string {
  const plain = text.replace(/\s+/g, ' ').trim();
  if (plain.length <= max) return plain;
  const cut = plain.lastIndexOf(' ', max);
  return `${plain.slice(0, cut > 0 ? cut : max)}…`;
}

/** What a description reads from the board. */
export interface DescribeContext {
  readonly store: ElementStore;
  readonly registry: ElementRegistry;
  isLayerVisible(layerId: string): boolean;
  readonly strings: A11yStrings;
}

function kindOf(key: string, strings: A11yStrings): string {
  const kind = strings.kinds[key];
  if (kind !== undefined) return kind;
  const name = key.slice(key.indexOf(':') + 1);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function withText(kind: string, text: string | null | undefined, strings: A11yStrings): string {
  const short = excerpt(text ?? '');
  return short ? formatString(strings.description, { kind, text: short }) : kind;
}

function plainText(text: string, fontSize: number): string {
  return parseStyledRuns(text, fontSize)
    .map((run) => run.text)
    .join('');
}

function boundTextOf(element: CanvasElement, ctx: DescribeContext): string | undefined {
  const bound = getBoundText(element, ctx.store);
  return bound && plainText(bound.text, bound.fontSize);
}

function describeArrow(arrow: ArrowElement, ctx: DescribeContext): string {
  const ends: string[] = [];
  const pushEnd = (
    elementId: string | undefined,
    template: StringEntry<{ element: string }>,
  ): void => {
    const end = elementId === undefined ? undefined : ctx.store.getById(elementId);
    if (!end || !ctx.isLayerVisible(end.layerId)) return;
    // An arrow end is named by kind only, so arrow chains never recurse.
    const element = end.type === 'arrow' ? kindOf('arrow', ctx.strings) : describeElement(end, ctx);
    ends.push(formatString(template, { element }));
  };
  pushEnd(arrow.fromBinding?.elementId, ctx.strings.arrowFrom);
  pushEnd(arrow.toBinding?.elementId, ctx.strings.arrowTo);
  const kind = kindOf('arrow', ctx.strings);
  const label = excerpt(boundTextOf(arrow, ctx) ?? '');
  const head = label ? `${formatString(ctx.strings.description, { kind, text: label })},` : kind;
  return ends.length === 0 ? withText(kind, label, ctx.strings) : `${head} ${ends.join(' ')}`;
}

function describeExtension(element: ExtensionElementEnvelope, ctx: DescribeContext): string {
  const adapter = ctx.registry.getAdapter(element.extensionType);
  try {
    const described = adapter?.describe?.(element);
    if (described) return described;
  } catch (error) {
    reportFailure(error, `describe failed for "${element.extensionType}"`);
  }
  let text: string | null | undefined;
  try {
    text = adapter?.searchText?.(element);
  } catch (error) {
    reportFailure(error, `searchText failed for "${element.extensionType}"`);
  }
  return withText(kindOf(element.extensionType, ctx.strings), text, ctx.strings);
}

/** The phrase a screen reader hears when `element` is the selection. */
export function describeElement(element: CanvasElement, ctx: DescribeContext): string {
  switch (element.type) {
    case 'note':
      return withText(
        kindOf('note', ctx.strings),
        plainText(element.text, element.fontSize ?? DEFAULT_NOTE_FONT_SIZE),
        ctx.strings,
      );
    case 'text':
      return withText(
        kindOf('text', ctx.strings),
        plainText(element.text, element.fontSize),
        ctx.strings,
      );
    case 'shape':
      return withText(kindOf(element.shape, ctx.strings), boundTextOf(element, ctx), ctx.strings);
    case 'arrow':
      return describeArrow(element, ctx);
    case 'image': {
      // Alt is spoken whole, never cut to an excerpt.
      const alt = element.alt?.replace(/\s+/g, ' ').trim();
      const kind = kindOf('image', ctx.strings);
      return alt ? formatString(ctx.strings.description, { kind, text: alt }) : kind;
    }
    case 'extension':
      return describeExtension(element, ctx);
    default:
      return kindOf(element.type, ctx.strings);
  }
}

/** '' → selectionCleared; one id → describeElement; more → selected with {count}. Unknown ids skipped. */
export function describeSelection(ids: readonly string[], ctx: DescribeContext): string {
  const elements = ids.flatMap((id) => ctx.store.getById(id) ?? []);
  const [first] = elements;
  if (!first) return ctx.strings.selectionCleared;
  if (elements.length === 1) return describeElement(first, ctx);
  return formatString(ctx.strings.selected, { count: elements.length });
}

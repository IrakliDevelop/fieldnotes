import type { ActionRun } from '../../actions/action-registry';
import type { A11yOptions, A11yStrings } from '../a11y-strings';
import { formatString, own } from '../board-strings';
import type { StringEntry } from '../board-strings';
import { Announcer } from '../announcer';
import { describeSelection } from '../describe-element';
import { featureHostOf } from '../feature-host';
import { visuallyHidden } from '../viewport-dom';
import type { Viewport } from '../viewport';
import type { ViewportPlugin } from '../viewport-plugin';
import { toolLabel } from '../../tools/tool-style';

/** Covers an upload between the paste and the insert it causes. */
const PASTE_WINDOW_MS = 10_000;

function counted(
  template: StringEntry<{ elements: string; count: number }>,
  count: number,
  strings: A11yStrings,
): string {
  const elements = count === 1 ? strings.one : formatString(strings.many, { count });
  return formatString(template, { elements, count });
}

/** The result message for a run that did its work, or null. */
function resultMessage(run: ActionRun, viewport: Viewport, strings: A11yStrings): string | null {
  const before = run.selectedIds.length;
  const after = viewport.getSelectedIds().length;
  switch (run.id) {
    case 'edit.delete':
      return counted(strings.deleted, before, strings);
    case 'edit.duplicate':
      return counted(strings.duplicated, after, strings);
    case 'edit.paste':
      return counted(strings.pasted, after, strings);
    case 'arrange.group':
      return counted(strings.grouped, before, strings);
    case 'arrange.ungroup':
      return strings.ungrouped;
    case 'arrange.flip-horizontal':
      return strings.flippedHorizontally;
    case 'arrange.flip-vertical':
      return strings.flippedVertically;
    case 'arrange.toggle-lock': {
      const elements = run.selectedIds.flatMap((id) => viewport.store.getById(id) ?? []);
      if (elements.length === 0) return null;
      // Read after perform: all locked now means they were not all locked before.
      const locked = elements.every((el) => el.locked);
      return counted(locked ? strings.locked : strings.unlocked, elements.length, strings);
    }
    case 'edit.undo':
      return strings.undone;
    case 'edit.redo':
      return strings.redone;
    default:
      return null;
  }
}

let hintCount = 0;

/** Board role, label and key hint, and the live region that speaks the local selection. */
export function boardA11yFeature(options?: A11yOptions): ViewportPlugin {
  return {
    name: 'fieldnotes:a11y',
    required: true,
    priority: -960,
    start: ({ viewport, addDisposer }) => {
      const host = featureHostOf(viewport);
      const { wrapper } = host;
      const strings = (): A11yStrings => host.strings.get().a11y;
      const hint = options?.application === false ? null : document.createElement('div');
      const label = (): void => {
        wrapper.setAttribute('aria-label', options?.label ?? strings().board);
        if (!hint) return;
        const { hint: text, hintShortcuts } = strings();
        hint.textContent = host.actions.get('palette.help') ? `${text} ${hintShortcuts}` : text;
      };
      label();
      addDisposer(host.strings.onChange(label));
      addDisposer(() => wrapper.removeAttribute('aria-label'));

      if (hint) {
        hint.className = 'fieldnotes-board-hint';
        hint.id = `fieldnotes-board-hint-${++hintCount}`;
        visuallyHidden(hint);
        wrapper.appendChild(hint);
        wrapper.setAttribute('role', 'application');
        wrapper.setAttribute('aria-describedby', hint.id);
        addDisposer(() => {
          hint.remove();
          wrapper.removeAttribute('role');
          wrapper.removeAttribute('aria-describedby');
        });
      }

      if (options?.announce === false) return undefined;
      const region = document.createElement('div');
      region.className = 'fieldnotes-board-status';
      region.setAttribute('role', 'status');
      region.setAttribute('aria-live', 'polite');
      visuallyHidden(region);
      wrapper.appendChild(region);
      const announcer = new Announcer(region, () => host.isGestureActive());
      host.setAnnouncer((message, kind) => announcer.say(message, kind));
      const ctx = {
        store: viewport.store,
        registry: viewport.elementRegistry,
        isLayerVisible: (id: string) => viewport.layerManager.isLayerVisible(id),
        get strings() {
          return strings();
        },
      };
      // Ids in the store when the paste began; only a selection of new ids is the paste.
      let pasteBefore: ReadonlySet<string> | null = null;
      let pasteTimer: ReturnType<typeof setTimeout> | null = null;
      const clearPaste = () => {
        if (pasteTimer !== null) clearTimeout(pasteTimer);
        pasteTimer = null;
        pasteBefore = null;
      };
      const unsubscribePaste = host.onBoardPaste(() => {
        clearPaste();
        pasteBefore = new Set(viewport.store.getAll().map((el) => el.id));
        pasteTimer = setTimeout(clearPaste, PASTE_WINDOW_MS);
      });
      const unsubscribe = host.onLocalSelectionChange(() => {
        const ids = viewport.getSelectedIds();
        const before = pasteBefore;
        if (before === null || ids.length === 0 || ids.some((id) => before.has(id))) {
          announcer.say(describeSelection(ids, ctx), 'selection');
          return;
        }
        clearPaste();
        const now = strings();
        announcer.say(counted(now.pasted, ids.length, now), 'result');
      });
      const unsubscribeRun = host.actions.onRun((run) => {
        if (run.id.startsWith('tool.')) {
          const tool = viewport.toolManager.activeTool?.name ?? null;
          if (tool !== null && tool !== run.toolBefore && !host.isSilent()) {
            announcer.say(own(host.strings.input()?.tools, tool) ?? toolLabel(tool), 'tool');
          }
          return;
        }
        if (run.result !== true) return;
        const message = resultMessage(run, viewport, strings());
        if (message !== null) announcer.say(message, 'result');
      });
      addDisposer(() => {
        unsubscribe();
        unsubscribePaste();
        unsubscribeRun();
        clearPaste();
        host.setAnnouncer(null);
        announcer.dispose();
        region.remove();
      });
      return undefined;
    },
  };
}

import type { A11yOptions } from '../a11y-strings';
import { Announcer } from '../announcer';
import { describeSelection } from '../describe-element';
import { featureHostOf } from '../feature-host';
import { visuallyHidden } from '../viewport-dom';
import type { ViewportPlugin } from '../viewport-plugin';

let hintCount = 0;

/** Board role, label and key hint, and the live region that speaks the local selection. */
export function boardA11yFeature(options?: A11yOptions): ViewportPlugin {
  return {
    name: 'fieldnotes:a11y',
    required: true,
    priority: -960,
    start: ({ viewport, addDisposer }) => {
      const host = featureHostOf(viewport);
      const { wrapper, a11yStrings: strings } = host;
      wrapper.setAttribute('aria-label', options?.label ?? 'Board');
      addDisposer(() => wrapper.removeAttribute('aria-label'));

      if (options?.application !== false) {
        const hint = document.createElement('div');
        hint.className = 'fieldnotes-board-hint';
        hint.id = `fieldnotes-board-hint-${++hintCount}`;
        visuallyHidden(hint);
        hint.textContent = host.actions.get('palette.help')
          ? `${strings.hint} ${strings.hintShortcuts}`
          : strings.hint;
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
        strings,
      };
      const unsubscribe = host.onLocalSelectionChange(() =>
        announcer.say(describeSelection(viewport.getSelectedIds(), ctx), 'selection'),
      );
      addDisposer(() => {
        unsubscribe();
        host.setAnnouncer(null);
        announcer.dispose();
        region.remove();
      });
      return undefined;
    },
  };
}

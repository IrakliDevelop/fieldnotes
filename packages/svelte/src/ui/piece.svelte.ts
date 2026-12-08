import { untrack } from 'svelte';
import type { UiPiece } from '@fieldnotes/ui';

/** Creates the piece in `host()` when it exists, updates it when `options()` changes identity, destroys it on teardown. */
export function mountPiece<O, P extends O | undefined = O | undefined>(
  host: () => HTMLElement | null,
  create: (options: P, host: HTMLElement) => UiPiece<O>,
  options: () => P,
): void {
  let piece: UiPiece<O> | undefined;
  $effect(() => {
    const element = host();
    if (!element) return;
    const created = untrack(() => create(options(), element));
    piece = created;
    // mountEditor already appended its root to the container.
    if (created.element.parentElement !== element) element.append(created.element);
    return () => {
      piece = undefined;
      created.destroy();
    };
  });
  let first = true;
  $effect(() => {
    const next = options();
    if (first) {
      first = false;
      return;
    }
    untrack(() => piece?.update(next));
  });
}

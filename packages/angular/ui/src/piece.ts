import { ElementRef, NgZone, effect, inject, untracked } from '@angular/core';
import type { Signal } from '@angular/core';
import type { Viewport } from '@fieldnotes/core';
import type { UiPiece } from '@fieldnotes/ui';
import { injectViewport } from '@fieldnotes/angular';

/** Runs `start` in an effect (null: not yet), destroys its piece on cleanup and passes it each new options value. */
export function trackPiece<O>(start: (options: O) => UiPiece<O> | null, options: Signal<O>): void {
  const zone = inject(NgZone);
  let piece: UiPiece<O> | null = null;
  let applied: O | undefined;
  effect((onCleanup) => {
    const initial = untracked(options);
    const created = zone.runOutsideAngular(() => start(initial));
    if (!created) return;
    piece = created;
    applied = initial;
    onCleanup(() => {
      piece = null;
      zone.runOutsideAngular(() => created.destroy());
    });
  });
  effect(() => {
    const next = options();
    const current = piece;
    if (!current || next === applied) return;
    applied = next;
    untracked(() => zone.runOutsideAngular(() => current.update(next)));
  });
}

/** Creates the piece in the host element once the viewport signal is set, updates on a new options value, destroys on cleanup. */
export function mountPiece<O>(
  create: (viewport: Viewport, options?: O) => UiPiece<O>,
  options: Signal<O | undefined>,
): void {
  const host: HTMLElement = inject(ElementRef).nativeElement;
  const viewport = injectViewport();
  trackPiece((initial) => {
    const vp = viewport();
    if (!vp) return null;
    const piece = create(vp, initial);
    host.append(piece.element);
    return piece;
  }, options);
}

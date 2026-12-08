import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';
import type { Ref } from 'vue';
import type { Viewport } from '@fieldnotes/core';
import type { UiPiece } from '@fieldnotes/ui';
import { useViewport } from '@fieldnotes/vue';

/** Mounts a ui piece into the returned host div while mounted; options compare by identity. */
export function usePiece<O>(
  create: (viewport: Viewport, options?: O) => UiPiece<O>,
  options: () => O | undefined,
): Ref<HTMLDivElement | null> {
  const viewport = useViewport();
  const host = shallowRef<HTMLDivElement | null>(null);
  let piece: UiPiece<O> | undefined;
  onMounted(() => {
    piece = create(viewport, options());
    host.value?.append(piece.element);
  });
  watch(options, (next) => piece?.update(next));
  onBeforeUnmount(() => piece?.destroy());
  return host;
}

import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { Viewport } from '@fieldnotes/core';
import type { UiPiece } from '@fieldnotes/ui';
import { useViewport } from '@fieldnotes/react';

/** Mounts a ui piece into the returned host div for the life of the viewport; options compare by identity. */
export function usePiece<O>(
  create: (viewport: Viewport, options?: O) => UiPiece<O>,
  options: O | undefined,
): RefObject<HTMLDivElement | null> {
  const viewport = useViewport();
  const host = useRef<HTMLDivElement>(null);
  const piece = useRef<UiPiece<O> | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const made = create(viewport, optionsRef.current);
    host.current?.append(made.element);
    piece.current = made;
    return () => {
      made.destroy();
      piece.current = null;
    };
    // The piece lives as long as the viewport; options flow through update below.
  }, [viewport]);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    piece.current?.update(options);
  }, [options]);

  return host;
}

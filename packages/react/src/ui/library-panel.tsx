import type { CSSProperties } from 'react';
import { createLibraryPanel } from '@fieldnotes/ui';
import type { LibraryPanelOptions } from '@fieldnotes/ui';
import { usePiece } from './use-piece';

/** Props for LibraryPanel; hoist `options`, since a new object re-renders the piece. */
export interface LibraryPanelProps {
  options: LibraryPanelOptions;
  className?: string;
  style?: CSSProperties;
}

/** Mounts the @fieldnotes/ui library panel inside <FieldNotesCanvas>. */
export function LibraryPanel({ options, className, style }: LibraryPanelProps) {
  // usePiece passes options as optional and createLibraryPanel requires them, so close over this render's.
  const host = usePiece((viewport) => createLibraryPanel(viewport, options), options);
  return <div ref={host} className={className} style={style} />;
}

import type { CSSProperties } from 'react';
import { createZoomBar } from '@fieldnotes/ui';
import type { ZoomBarOptions } from '@fieldnotes/ui';
import { usePiece } from './use-piece';

/** Props for ZoomBar; hoist `options`, since a new object re-renders the piece. */
export interface ZoomBarProps {
  options?: ZoomBarOptions;
  className?: string;
  style?: CSSProperties;
}

/** Mounts the @fieldnotes/ui zoom bar inside <FieldNotesCanvas>. */
export function ZoomBar({ options, className, style }: ZoomBarProps) {
  const host = usePiece(createZoomBar, options);
  return <div ref={host} className={className} style={style} />;
}

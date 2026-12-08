import type { CSSProperties } from 'react';
import { createToolbar } from '@fieldnotes/ui';
import type { ToolbarOptions } from '@fieldnotes/ui';
import { usePiece } from './use-piece';

/** Props for Toolbar; hoist `options`, since a new object re-renders the piece. */
export interface ToolbarProps {
  options?: ToolbarOptions;
  className?: string;
  style?: CSSProperties;
}

/** Mounts the @fieldnotes/ui toolbar inside <FieldNotesCanvas>. */
export function Toolbar({ options, className, style }: ToolbarProps) {
  const host = usePiece(createToolbar, options);
  return <div ref={host} className={className} style={style} />;
}

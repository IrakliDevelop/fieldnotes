import type { CSSProperties } from 'react';
import { createFormatPanel } from '@fieldnotes/ui';
import type { FormatPanelOptions } from '@fieldnotes/ui';
import { usePiece } from './use-piece';

/** Props for FormatPanel; hoist `options`, since a new object re-renders the piece. */
export interface FormatPanelProps {
  options?: FormatPanelOptions;
  className?: string;
  style?: CSSProperties;
}

/** Mounts the @fieldnotes/ui format panel inside <FieldNotesCanvas>. */
export function FormatPanel({ options, className, style }: FormatPanelProps) {
  const host = usePiece(createFormatPanel, options);
  return <div ref={host} className={className} style={style} />;
}

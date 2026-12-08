import type { CSSProperties } from 'react';
import { createLayersPanel } from '@fieldnotes/ui';
import type { LayersPanelOptions } from '@fieldnotes/ui';
import { usePiece } from './use-piece';

/** Props for LayersPanel; hoist `options`, since a new object re-renders the piece. */
export interface LayersPanelProps {
  options?: LayersPanelOptions;
  className?: string;
  style?: CSSProperties;
}

/** Mounts the @fieldnotes/ui layers panel inside <FieldNotesCanvas>. */
export function LayersPanel({ options, className, style }: LayersPanelProps) {
  const host = usePiece(createLayersPanel, options);
  return <div ref={host} className={className} style={style} />;
}

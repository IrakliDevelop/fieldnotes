import type { ElementSkeleton, InsertElementsOptions, Viewport } from '@fieldnotes/core';
import { flowchartSkeletons } from './flowchart';
import { parseFlowchart } from './flowchart-parser';
import { readHeader } from './scanner';
import { sequenceSkeletons } from './sequence';
import { parseSequence } from './sequence-parser';
import type { MermaidApproximation, MermaidNotice } from './types';

/** Options for `parseMermaid` and `importMermaid`. */
export interface MermaidOptions {
  /** Label font size in px, from 4 to 200; default 16. */
  readonly fontSize?: number;
}

/** A parsed diagram: skeletons for `buildElements`, and what was left out or drawn differently. */
export interface MermaidDiagram {
  readonly kind: 'flowchart' | 'sequence';
  readonly skeletons: ElementSkeleton[];
  readonly ignored: MermaidNotice[];
  readonly approximated: MermaidApproximation[];
}

/** The root ids `importMermaid` inserted, and what was left out or drawn differently. */
export interface MermaidImport {
  readonly ids: string[];
  readonly ignored: MermaidNotice[];
  readonly approximated: MermaidApproximation[];
}

/** Parses Mermaid text into laid-out skeletons; throws `RangeError` for a bad `fontSize` and `MermaidError` for text it cannot keep. */
export function parseMermaid(text: string, options: MermaidOptions = {}): MermaidDiagram {
  const fontSize = options.fontSize ?? 16;
  if (!(Number.isFinite(fontSize) && fontSize >= 4 && fontSize <= 200)) {
    throw new RangeError('fontSize must be a finite number from 4 to 200.');
  }
  if (readHeader(text).keyword === 'sequenceDiagram') {
    const seq = parseSequence(text);
    const { skeletons, approximated } = sequenceSkeletons(seq, fontSize);
    return { kind: 'sequence', skeletons, ignored: seq.ignored, approximated };
  }
  const chart = parseFlowchart(text);
  const { skeletons, approximated } = flowchartSkeletons(chart, fontSize);
  return { kind: 'flowchart', skeletons, ignored: chart.ignored, approximated };
}

/**
 * Parses `text`, then inserts it as one undo step, centred on `at` or on the current view; the
 * camera does not move. Rejects with `MermaidError` before touching the board. `ids` is empty
 * while a gesture or transaction is open.
 */
export async function importMermaid(
  viewport: Viewport,
  text: string,
  options: MermaidOptions & InsertElementsOptions = {},
): Promise<MermaidImport> {
  const { fontSize, ...insert } = options;
  const diagram = parseMermaid(text, fontSize === undefined ? {} : { fontSize });
  const { w, h } = viewport.getCanvasSize();
  const view = viewport.camera.getVisibleRect(w, h);
  const at = insert.at ?? { x: view.x + view.w / 2, y: view.y + view.h / 2 };
  const ids = await viewport.createElements(diagram.skeletons, { ...insert, at });
  return { ids, ignored: diagram.ignored, approximated: diagram.approximated };
}

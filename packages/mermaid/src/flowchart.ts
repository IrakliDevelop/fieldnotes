import { measureText } from '@fieldnotes/core';
import type { ArrowSkeleton, ElementSkeleton, ShapeKind, SkeletonEnd } from '@fieldnotes/core';
import { layoutGraph } from './layout';
import type { Box, Cluster, Point, Size } from './layout';
import type { FlowEdgeEnd, FlowShape, Flowchart, MermaidApproximation } from './types';

// Core's padding around bound text in a rectangle (BOUND_TEXT_PADDING) and inside measured text.
const BOUND_PADDING = 8;
const TEXT_PADDING = 2;
const MIN_INNER = 64;
const MAX_INNER = 244;
const CLUSTER_PADDING = 24;
// Core draws a frame title at 14 px, 8 px in, in a 24 px header; a frame is at least 80 wide.
const FRAME_HEADER = 24;
const FRAME_TITLE_SIZE = 14;
const FRAME_TITLE_INSET = 8;
const MIN_FRAME_HEADER = 80 - 2 * CLUSTER_PADDING;
// Core lays an arrow label at least 24 wide.
const MIN_ARROW_LABEL = 24;
const PARALLEL_BEND = 60;
const LOOP_BEND = 30;
const LOOP_REACH = 40;
// Later parallel links and loops reuse the widest bend instead of growing without end.
const MAX_BEND_STEPS = 5;

const ESCAPES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
]);

/** The HTML `buildElements` makes of plain text, so sizes are measured on what core lays out. */
function toHtml(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[&<>"']/g, (char) => ESCAPES.get(char) ?? char))
    .join('<br>');
}

function kindOf(shape: FlowShape): ShapeKind {
  if (shape === 'circle' || shape === 'double-circle') return 'ellipse';
  return shape === 'diamond' ? 'diamond' : 'rectangle';
}

/** A size core will not grow when it lays out `label`: one line up to the width limit, then wrapped. */
function shapeSize(kind: ShapeKind, label: string, fontSize: number): Size {
  const html = toHtml(label);
  const inner = Math.min(MAX_INNER, Math.max(MIN_INNER, measureText(html, fontSize, null).w));
  const textHeight = (width: number) => measureText(html, fontSize, width).h;
  if (kind === 'rectangle') {
    const w = Math.ceil(inner + 2 * BOUND_PADDING);
    return { w, h: Math.ceil(textHeight(w - 2 * BOUND_PADDING) + 2 * BOUND_PADDING) };
  }
  if (kind === 'diamond') {
    const w = Math.ceil(inner * 2);
    return { w, h: Math.ceil(2 * textHeight(w / 2) + 2 * BOUND_PADDING) };
  }
  const w = Math.ceil(inner * Math.SQRT2);
  const side = Math.max(w, Math.ceil(textHeight(w * Math.SQRT1_2) * Math.SQRT2));
  return { w: side, h: side };
}

const centre = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

/** Turns a parsed flowchart into laid-out skeletons, adding what it draws differently. */
export function flowchartSkeletons(
  chart: Flowchart,
  fontSize: number,
): { skeletons: ElementSkeleton[]; approximated: MermaidApproximation[] } {
  const nodes = chart.nodes.map((n) => ({
    id: n.id,
    ...shapeSize(kindOf(n.shape), n.label, fontSize),
  }));
  const clusters = chart.groups.map((g): Cluster => ({
    id: g.id,
    ...(g.parentId === undefined ? {} : { parentId: g.parentId }),
    nodeIds: g.nodeIds,
    header: g.framed
      ? {
          w: Math.max(
            MIN_FRAME_HEADER,
            measureText(toHtml(g.title), FRAME_TITLE_SIZE, null).w -
              2 * TEXT_PADDING +
              2 * FRAME_TITLE_INSET,
          ),
          h: FRAME_HEADER,
        }
      : measureText(toHtml(g.title), fontSize, null),
    padding: CLUSTER_PADDING,
  }));
  const edges = chart.edges.map((e) => {
    if (e.label === undefined) return { from: e.from.id, to: e.to.id, line: e.line };
    const { w, h } = measureText(toHtml(e.label), fontSize, null);
    return {
      from: e.from.id,
      to: e.to.id,
      line: e.line,
      label: { w: Math.max(MIN_ARROW_LABEL, w), h },
    };
  });
  const layout = layoutGraph({ direction: chart.direction, nodes, edges, clusters });
  const box = (id: string): Box => {
    const found = layout.boxes.get(id);
    if (!found) throw new Error(`The layout has no box for "${id}".`);
    return found;
  };

  const skeletons: ElementSkeleton[] = [];
  for (const g of chart.groups) {
    const b = box(g.id);
    if (g.framed) {
      skeletons.push({
        type: 'frame',
        x: b.x,
        y: b.y,
        width: b.w,
        height: b.h,
        title: g.title,
        children: g.nodeIds,
      });
    } else if (g.title.trim() !== '') {
      skeletons.push({ type: 'text', x: b.x + CLUSTER_PADDING, y: b.y, text: g.title, fontSize });
    }
  }
  for (const n of chart.nodes) {
    const b = box(n.id);
    skeletons.push({
      type: 'shape',
      id: n.id,
      shape: kindOf(n.shape),
      x: b.x,
      y: b.y,
      width: b.w,
      height: b.h,
      label: { text: n.label, fontSize },
      ...(n.link === undefined ? {} : { link: n.link }),
    });
  }

  const approximated = [...chart.approximated];
  const vertical = chart.direction === 'TB' || chart.direction === 'BT';
  // A group end is a free point on its box, nearest the other end's centre.
  const end = (at: FlowEdgeEnd, other: FlowEdgeEnd): SkeletonEnd => {
    if (at.kind === 'node') return { id: at.id };
    const b = box(at.id);
    const p = centre(box(other.id));
    return { x: clamp(p.x, b.x, b.x + b.w), y: clamp(p.y, b.y, b.y + b.h) };
  };
  // Earlier edges per pair of ends, either direction; keys are JSON so no id can collide.
  const seen = new Map<string, { from: string; count: number }>();
  for (const e of chart.edges) {
    const key = JSON.stringify([e.from.id, e.to.id].sort());
    const pair = seen.get(key) ?? { from: e.from.id, count: 0 };
    seen.set(key, pair);
    const k = pair.count++;
    const style: Partial<ArrowSkeleton> = {
      ...(e.stroke === 'dashed' ? { strokeStyle: 'dashed' } : {}),
      ...(e.width === 'thick' ? { width: 4 } : {}),
      ...(e.label === undefined ? {} : { label: { text: e.label, fontSize } }),
    };
    if (e.from.id === e.to.id) {
      const b = box(e.from.id);
      // The layout keeps room for a loop right of the node (TB, BT) or below it (LR, RL).
      const from = vertical
        ? { x: b.x + b.w + LOOP_REACH, y: b.y + b.h / 2 }
        : { x: b.x + b.w / 2, y: b.y + b.h + LOOP_REACH };
      skeletons.push({
        type: 'arrow',
        from,
        to: { id: e.to.id },
        bend: LOOP_BEND * Math.min(k + 1, MAX_BEND_STEPS),
        ...style,
      });
      approximated.push({
        line: e.line,
        what: `link from "${e.from.id}" to itself`,
        drawnAs: 'arrow from a point beside the node; its start does not follow the node',
      });
      continue;
    }
    const from = end(e.from, e.to);
    const to = end(e.to, e.from);
    if (k === 0) {
      skeletons.push({ type: 'arrow', from, to, routing: 'elbow', ...style });
      continue;
    }
    // Bends alternate sides and grow; a reversed edge flips the sign to stay on its side.
    const side = (k % 2 === 1 ? 1 : -1) * (e.from.id === pair.from ? 1 : -1);
    skeletons.push({
      type: 'arrow',
      from,
      to,
      bend: side * PARALLEL_BEND * Math.min(Math.ceil(k / 2), MAX_BEND_STEPS),
      ...style,
    });
    approximated.push({
      line: e.line,
      what: `another link between "${pair.from}" and "${pair.from === e.from.id ? e.to.id : e.from.id}"`,
      drawnAs: 'curved arrow',
    });
  }
  return { skeletons, approximated: approximated.sort((a, b) => a.line - b.line) };
}

import { measureText } from '@fieldnotes/core';
import type { ElementSkeleton } from '@fieldnotes/core';
import { shapeSize, toHtml } from './flowchart';
import type { MermaidApproximation, Sequence, SequenceRow } from './types';

const COLUMN_GAP = 40;
// Room on each side of a message label, past the arrowheads.
const ARROW_ROOM = 32;
const ROW_GAP = 16;
const MIN_ROW = 16;
// A curve's middle lies half its bend away from the line it leaves.
const SELF_BEND = 80;
const SELF_REACH = SELF_BEND / 2;
const SELF_HEIGHT = 32;
const TEXT_GAP = 8;
const TITLE_TOP = 4;
// Core insets note text by 8 px.
const NOTE_PADDING = 8;
const NOTE_OVERHANG = 16;
const BLOCK_PADDING = 12;
const THIN = 1;

interface Span {
  left: number;
  right: number;
}

interface Block {
  // Where its rectangle and lines go, so an outer block is drawn before an inner one.
  parts: ElementSkeleton[];
  top: number;
  first: number;
  spans: Span[];
  sections: number[];
}

const titleOf = (row: { keyword: string; text: string }) =>
  row.text ? `${row.keyword}: ${row.text}` : row.keyword;

/** Turns a parsed sequence diagram into laid-out skeletons, adding what it draws differently. */
export function sequenceSkeletons(
  seq: Sequence,
  fontSize: number,
): { skeletons: ElementSkeleton[]; approximated: MermaidApproximation[] } {
  const measure = (text: string) =>
    text ? measureText(toHtml(text), fontSize, null) : { w: 0, h: 0 };
  const columns = new Map(seq.participants.map((p, i) => [p.id, i]));
  const col = (id: string): number => {
    const found = columns.get(id);
    if (found === undefined) throw new Error(`The diagram has no participant "${id}".`);
    return found;
  };
  const n = seq.participants.length;
  const sizes = seq.participants.map((p) => shapeSize('rectangle', p.label, fontSize));
  const boxHeight = Math.max(...sizes.map((s) => s.h));

  // Each entry asks that lifeline j stands at least d right of lifeline i.
  const needs: { i: number; j: number; d: number }[] = [];
  const apart = (a: number, b: number, d: number) => {
    const [i, j] = [Math.min(a, b), Math.max(a, b)];
    if (i !== j && i >= 0 && j < n) needs.push({ i, j, d });
  };
  sizes.forEach((s, j) => apart(j - 1, j, (sizes[j - 1]?.w ?? 0) / 2 + s.w / 2 + COLUMN_GAP));
  // The leftmost column of each block's rows; its title sits just right of that lifeline.
  const firsts = new Map<number, number>();
  const pending: { at: number; first: number; titles: number[] }[] = [];
  const touch = (...cols: number[]) => {
    const top = pending.at(-1);
    if (top) top.first = Math.min(top.first, ...cols);
  };
  seq.rows.forEach((row, at) => {
    if (row.kind === 'message') {
      const [a, b] = [col(row.from), col(row.to)];
      const w = measure(row.label).w;
      touch(a, b);
      if (a === b) apart(a, a + 1, SELF_REACH + 2 * TEXT_GAP + w);
      else apart(a, b, w + 2 * ARROW_ROOM);
    } else if (row.kind === 'note') {
      const cols = row.ids.map(col);
      const w = measure(row.text).w + 2 * NOTE_PADDING;
      const [a = 0, b = a] = cols;
      touch(...cols);
      if (a !== b) apart(a, b, w - 2 * NOTE_OVERHANG);
      else if (row.placement === 'left of') apart(a - 1, a, w + 2 * TEXT_GAP);
      else if (row.placement === 'right of') apart(a, a + 1, w + 2 * TEXT_GAP);
      else {
        apart(a - 1, a, w / 2 + TEXT_GAP);
        apart(a, a + 1, w / 2 + TEXT_GAP);
      }
    } else if (row.kind === 'block') {
      pending.push({ at, first: Infinity, titles: [measure(titleOf(row)).w] });
    } else if (row.kind === 'section') {
      pending.at(-1)?.titles.push(measure(titleOf(row)).w);
    } else {
      const block = pending.pop();
      if (!block) return;
      const first = Number.isFinite(block.first) ? block.first : 0;
      firsts.set(block.at, first);
      for (const w of block.titles) apart(first, first + 1, w + 2 * TEXT_GAP);
      touch(first);
    }
  });
  const xs: number[] = [];
  for (let j = 0; j < n; j++) xs.push(j === 0 ? 0 : -Infinity);
  needs.sort((p, q) => p.j - q.j);
  for (const { i, j, d } of needs) xs[j] = Math.max(xs[j] ?? 0, (xs[i] ?? 0) + d);
  const xAt = (i: number) => xs[i] ?? 0;

  const approximated = [...seq.approximated];
  const lines: ElementSkeleton[] = [];
  const frames: ElementSkeleton[][] = [];
  const drawn: ElementSkeleton[] = [];
  const blocks: Block[] = [];
  const extend = (left: number, right: number) => blocks.at(-1)?.spans.push({ left, right });
  const title = (row: Extract<SequenceRow, { keyword: string }>, first: number, y: number) => {
    const text = titleOf(row);
    const size = measure(text);
    const x = xAt(first) + TEXT_GAP;
    drawn.push({ type: 'text', x, y: y + TITLE_TOP, text, fontSize });
    extend(x, x + size.w);
    return TITLE_TOP + size.h;
  };
  let y = boxHeight + ROW_GAP;
  seq.rows.forEach((row, at) => {
    if (row.kind === 'message') {
      const [a, b] = [col(row.from), col(row.to)];
      const size = measure(row.label);
      const style = {
        ...(row.dashed ? { strokeStyle: 'dashed' as const } : {}),
        ...(row.label ? { label: { text: row.label, fontSize } } : {}),
      };
      if (a !== b) {
        const h = Math.max(MIN_ROW, size.h);
        const from = { x: xAt(a), y: y + h / 2 };
        drawn.push({ type: 'arrow', from, to: { x: xAt(b), y: from.y }, bend: 0, ...style });
        extend(Math.min(xAt(a), xAt(b)), Math.max(xAt(a), xAt(b)));
        y += h + ROW_GAP;
        return;
      }
      // Bow away from the nearer neighbour; the layout kept room on the right, so the wider
      // side always fits the label.
      const x = xAt(a);
      const leftGap = a > 0 ? x - xAt(a - 1) : Infinity;
      const rightGap = a < n - 1 ? xAt(a + 1) - x : Infinity;
      const side = rightGap >= leftGap ? 1 : -1;
      const h = Math.max(SELF_HEIGHT, size.h);
      // On a downward arrow a positive bend bows to the left.
      drawn.push({
        type: 'arrow',
        from: { x, y },
        to: { x, y: y + h },
        bend: -side * SELF_BEND,
        ...(row.dashed ? { strokeStyle: 'dashed' } : {}),
      });
      const reach = SELF_REACH + (row.label ? TEXT_GAP + size.w : 0);
      if (row.label) {
        const textX = side === 1 ? x + SELF_REACH + TEXT_GAP : x - reach;
        drawn.push({ type: 'text', x: textX, y: y + (h - size.h) / 2, text: row.label, fontSize });
      }
      extend(Math.min(x, x + side * reach), Math.max(x, x + side * reach));
      approximated.push({
        line: row.line,
        what: `message from "${row.from}" to itself`,
        drawnAs: 'curved arrow beside its lifeline',
      });
      y += h + ROW_GAP;
    } else if (row.kind === 'note') {
      const size = measure(row.text);
      const w = Math.ceil(size.w + 2 * NOTE_PADDING);
      const h = Math.ceil(size.h + 2 * NOTE_PADDING);
      const [a = 0, b = a] = row.ids.map(col).map(xAt);
      const [left, right] = [Math.min(a, b), Math.max(a, b)];
      const width = left === right ? w : Math.max(w, right - left + 2 * NOTE_OVERHANG);
      let x = (left + right) / 2 - width / 2;
      if (row.placement === 'left of') x = a - TEXT_GAP - w;
      if (row.placement === 'right of') x = a + TEXT_GAP;
      drawn.push({ type: 'note', x, y, width, height: h, text: row.text, fontSize });
      extend(x, x + width);
      y += h + ROW_GAP;
    } else if (row.kind === 'block') {
      const first = firsts.get(at) ?? 0;
      const parts: ElementSkeleton[] = [];
      frames.push(parts);
      blocks.push({ parts, top: y, first, spans: [], sections: [] });
      y += title(row, first, y) + ROW_GAP;
    } else if (row.kind === 'section') {
      const block = blocks.at(-1);
      if (!block) return;
      block.sections.push(y);
      y += title(row, block.first, y) + ROW_GAP;
    } else {
      const block = blocks.pop();
      if (!block) return;
      const left = Math.min(...block.spans.map((s) => s.left)) - BLOCK_PADDING;
      const right = Math.max(...block.spans.map((s) => s.right)) + BLOCK_PADDING;
      const width = right - left;
      block.parts.push({
        type: 'shape',
        shape: 'rectangle',
        x: left,
        y: block.top,
        width,
        height: y - block.top,
        strokeWidth: THIN,
      });
      for (const sy of block.sections) {
        block.parts.push({
          type: 'shape',
          shape: 'line',
          x: left,
          y: sy,
          width,
          height: 0,
          strokeWidth: THIN,
        });
      }
      extend(left, right);
      y += ROW_GAP;
    }
  });
  seq.participants.forEach((p, i) => {
    const w = sizes[i]?.w ?? 0;
    lines.push(
      {
        type: 'shape',
        shape: 'rectangle',
        x: xAt(i) - w / 2,
        y: 0,
        width: w,
        height: boxHeight,
        label: { text: p.label, fontSize },
      },
      {
        type: 'shape',
        shape: 'line',
        x: xAt(i),
        y: boxHeight,
        width: 0,
        height: y - boxHeight,
        strokeWidth: THIN,
      },
    );
  });
  // One group, so the diagram moves as a whole.
  const skeletons = [...lines, ...frames.flat(), ...drawn].map((s) => ({
    ...s,
    group: 'sequence',
  }));
  return { skeletons, approximated: approximated.sort((a, b) => a.line - b.line) };
}

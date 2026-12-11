import { buildElements } from '@fieldnotes/core';
import type { ElementRegistry, ElementSkeleton, LibraryItem } from '@fieldnotes/core';

const ITEMS: readonly { id: string; name: string; skeletons: ElementSkeleton[] }[] = [
  {
    id: 'decision',
    name: 'Decision',
    skeletons: [
      {
        type: 'shape',
        shape: 'diamond',
        id: 'q',
        x: 0,
        y: 0,
        width: 140,
        height: 100,
        label: 'Approved?',
      },
      { type: 'shape', id: 'yes', x: 220, y: 20, width: 100, height: 60, label: 'Yes' },
      { type: 'shape', id: 'no', x: 20, y: 180, width: 100, height: 60, label: 'No' },
      { type: 'arrow', from: { id: 'q' }, to: { id: 'yes' } },
      { type: 'arrow', from: { id: 'q' }, to: { id: 'no' } },
    ],
  },
  {
    id: 'process-step',
    name: 'Process step',
    skeletons: [{ type: 'shape', x: 0, y: 0, width: 160, height: 80, label: 'Step' }],
  },
  {
    id: 'start',
    name: 'Start',
    skeletons: [
      { type: 'shape', shape: 'ellipse', x: 0, y: 0, width: 140, height: 80, label: 'Start' },
    ],
  },
  {
    id: 'sticky-trio',
    name: 'Sticky trio',
    skeletons: [
      { type: 'note', x: 0, y: 0, backgroundColor: '#ffec99' },
      { type: 'note', x: 220, y: 0, backgroundColor: '#ffc9c9' },
      { type: 'note', x: 440, y: 0, backgroundColor: '#a5d8ff' },
    ],
  },
  {
    id: 'callout',
    name: 'Callout',
    skeletons: [
      { type: 'text', id: 'note', x: 120, y: 0, text: 'Note this' },
      { type: 'arrow', from: { x: 0, y: 60 }, to: { id: 'note' } },
    ],
  },
];

/** The Whiteboard scene's starter library, drawn for this project. */
export function librarySeed(registry: ElementRegistry): LibraryItem[] {
  return ITEMS.map(({ id, name, skeletons }) => ({
    id,
    name,
    elements: buildElements(skeletons, { registry }),
  }));
}

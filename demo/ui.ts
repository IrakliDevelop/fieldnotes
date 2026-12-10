import {
  DEFAULT_BOARD_STRINGS,
  Viewport,
  LaserTool,
  buildElements,
  createDefaultTools,
  defaultFeatures,
} from '@fieldnotes/core';
import type { LibraryItem } from '@fieldnotes/core';
import { DEFAULT_UI_STRINGS, mountEditor } from '@fieldnotes/ui';
import { pseudoStrings } from './pseudo-strings';

const board = document.getElementById('board');
if (!board) throw new Error('Missing #board');
const params = new URLSearchParams(location.search);
const width = params.get('width');
if (width) board.style.width = `${width}px`;
const theme = params.get('theme');
const pseudo = params.get('strings') === 'pseudo';

const viewport = new Viewport(board, {
  theme: theme === 'dark' || theme === 'system' ? theme : 'light',
  tools: [...createDefaultTools(), new LaserTool()],
  plugins: defaultFeatures(),
  ...(pseudo && { strings: pseudoStrings(DEFAULT_BOARD_STRINGS) }),
});
const globals = window as unknown as Record<string, unknown>;
const libraryCalls: LibraryItem[][] = [];
const library = params.has('library') && {
  items: [
    {
      id: 'box',
      name: 'Box',
      elements: buildElements([{ type: 'shape', x: 0, y: 0, width: 120, height: 80 }]),
    },
  ],
  onItemsChange: (items: LibraryItem[]) => libraryCalls.push(items),
};
const editor = mountEditor(viewport, board, {
  ...(pseudo && { strings: pseudoStrings(DEFAULT_UI_STRINGS) }),
  ...(library && { library }),
});

globals.__fieldnotes_library = libraryCalls;
globals.__fieldnotes_viewport = viewport;
globals.__fieldnotes_editor = editor;

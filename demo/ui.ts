import { Viewport, LaserTool, createDefaultTools, defaultFeatures } from '@fieldnotes/core';
import { mountEditor } from '@fieldnotes/ui';

const board = document.getElementById('board');
if (!board) throw new Error('Missing #board');
const params = new URLSearchParams(location.search);
const width = params.get('width');
if (width) board.style.width = `${width}px`;
const theme = params.get('theme');

const viewport = new Viewport(board, {
  theme: theme === 'dark' || theme === 'system' ? theme : 'light',
  tools: [...createDefaultTools(), new LaserTool()],
  plugins: defaultFeatures(),
});
const editor = mountEditor(viewport, board);

const globals = window as unknown as Record<string, unknown>;
globals.__fieldnotes_viewport = viewport;
globals.__fieldnotes_editor = editor;

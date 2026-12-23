import {
  ArrowTool,
  DEFAULT_BOARD_STRINGS,
  defaultFeatures,
  EraserTool,
  FrameTool,
  HandTool,
  ImageTool,
  LaserTool,
  minimapFeature,
  NoteTool,
  PencilTool,
  SelectTool,
  ShapeTool,
  TextTool,
  Viewport,
} from '@fieldnotes/core';
import type { ViewportOptions } from '@fieldnotes/core';
import { createLocalLibrary, DEFAULT_UI_STRINGS, defaultToolbarItems } from '@fieldnotes/ui';
import type { LocalLibraryErrorReason, ToolbarItem } from '@fieldnotes/ui';
import { pseudoStrings } from '../pseudo-strings';
import { librarySeed } from '../samples/library';
import { buildWhiteboardSample } from '../samples/whiteboard';
import type { Scene } from '../scene';
import { registerWidgets } from '../widgets';

// `?strings=pseudo` brackets every string so e2e tests can spot text that skips the table.
const pseudo = new URLSearchParams(location.search).get('strings') === 'pseudo';
const table = pseudoStrings({
  ...DEFAULT_BOARD_STRINGS,
  tools: { ...DEFAULT_BOARD_STRINGS.tools, highlighter: 'Highlighter tool', insert: 'Insert tool' },
  actions: { ...DEFAULT_BOARD_STRINGS.actions, 'playground.insert-image': 'Insert image' },
  palette: {
    ...DEFAULT_BOARD_STRINGS.palette,
    groups: { ...DEFAULT_BOARD_STRINGS.palette.groups, playground: 'Playground' },
  },
});
// Toolbar items carry their variant labels, so they take the pieces' table too.
const uiStrings = pseudo ? pseudoStrings(DEFAULT_UI_STRINGS) : DEFAULT_UI_STRINGS;

/** Viewport options every playground scene shares. */
export const VIEWPORT_OPTIONS = {
  background: { pattern: 'dots', spacing: 24 },
  theme: { base: 'light', tokens: { pattern: '#d4d4d8' } },
  plugins: [...defaultFeatures(), minimapFeature()],
  panInertia: true,
  ...(pseudo && { strings: table }),
} satisfies ViewportOptions;

/** Select (with the package's lasso flyout) and Hand, the tools every scene starts with. */
export function navigationTools(viewport: Viewport): ToolbarItem[] {
  const select = defaultToolbarItems(viewport, uiStrings).find(
    (item) => 'tool' in item && item.tool === 'select',
  );
  return [select ?? { tool: 'select' }, { tool: 'hand' }];
}

const LIBRARY_ERRORS: Record<LocalLibraryErrorReason, string> = {
  'newer-version': "This library was saved by a newer version. Changes won't be saved.",
  unreadable: "Couldn't read your whole library. A copy will be kept.",
  'read-failed': "Library changes can't be saved",
  'write-failed': "Library changes can't be saved",
};

/** Keys for the navigation tools, shared by every scene. */
export const NAVIGATION_KEYS = { select: '1', hand: '2' } as const;

/** Freehand drawing, shapes, notes, text, images and the laser pointer. */
export const whiteboard: Scene = {
  id: 'whiteboard',
  label: 'Whiteboard',
  mount({ stage, shell }) {
    const shapeTool = new ShapeTool();
    const imageTool = new ImageTool();
    let mounted = true;
    const viewport = new Viewport(stage, {
      ...VIEWPORT_OPTIONS,
      tools: [
        new SelectTool(),
        new HandTool(),
        new PencilTool(),
        new PencilTool({
          name: 'highlighter',
          width: 12,
          opacity: 0.4,
          blendMode: 'multiply',
          color: '#ffeb3b',
        }),
        new EraserTool(),
        new ArrowTool(),
        shapeTool,
        new FrameTool(),
        new NoteTool(),
        new TextTool(),
        imageTool,
        new LaserTool(),
      ],
      // Delayed to show the placeholder; a data URL stands in for a hosted URL that persists.
      assets: {
        upload: (file) =>
          new Promise((resolve, reject) =>
            setTimeout(() => {
              const reader = new FileReader();
              reader.addEventListener('load', () => {
                if (typeof reader.result !== 'string') {
                  reject(new Error(`Couldn't read ${file.name}`));
                  return;
                }
                if (mounted) shell.toast(`Uploaded ${file.name}`);
                resolve({ src: reader.result });
              });
              reader.addEventListener('error', () => reject(reader.error));
              reader.readAsDataURL(file);
            }, 600),
          ),
      },
    });
    let unregisterWidgets: () => void = () => undefined;
    let unregisterImageKey: () => void = () => undefined;
    // iOS Safari only delivers change events to a file input that is in the document.
    const input = document.createElement('input');
    const dispose = (): void => {
      mounted = false;
      unregisterImageKey();
      unregisterWidgets();
      input.remove();
      viewport.destroy();
    };
    try {
      unregisterWidgets = registerWidgets(viewport, shell.toast);
      input.type = 'file';
      input.accept = 'image/*';
      input.hidden = true;
      document.body.append(input);
      input.addEventListener('cancel', () => viewport.setTool('select'));
      input.addEventListener('change', () => {
        const file = input.files?.[0];
        if (!file) {
          viewport.setTool('select');
          return;
        }
        const reader = new FileReader();
        reader.addEventListener('load', () => {
          if (typeof reader.result === 'string') imageTool.setSrc(reader.result);
        });
        reader.readAsDataURL(file);
        // Reset so picking the same file again still fires change.
        input.value = '';
      });
      // A key runs tool.image directly, skipping the toolbar item's beforeActivate.
      unregisterImageKey = viewport.actions.register({
        id: 'playground.insert-image',
        label: 'Insert image',
        icon: 'image',
        shortcut: ['0'],
        perform: () => {
          input.click();
          viewport.setTool('image');
        },
      });

      const toolbar: readonly ToolbarItem[] = [
        ...navigationTools(viewport),
        { tool: 'pencil' },
        { tool: 'highlighter' },
        { tool: 'eraser' },
        { tool: 'arrow' },
        // The package's default shape item, with its three variants.
        ...defaultToolbarItems(viewport, uiStrings).filter(
          (item) => 'tool' in item && item.tool === 'shape',
        ),
        { tool: 'frame' },
        { tool: 'note' },
        { tool: 'text' },
        {
          tool: 'image',
          beforeActivate: () => {
            input.click();
            return true;
          },
        },
        { tool: 'laser' },
      ];

      return {
        viewport,
        toolbar,
        keys: {
          ...NAVIGATION_KEYS,
          pencil: '3',
          highlighter: '4',
          eraser: '5',
          arrow: '6',
          shape: '7',
          note: '8',
          text: '9',
        },
        format: {},
        library: createLocalLibrary('fieldnotes-playground-library', {
          seed: librarySeed(viewport.elementRegistry),
          registry: viewport.elementRegistry,
          onError: (_error, reason) => shell.toast(LIBRARY_ERRORS[reason]),
        }),
        loadSample: () => buildWhiteboardSample(viewport),
        dispose,
      };
    } catch (error) {
      dispose();
      throw error;
    }
  },
};

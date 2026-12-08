import {
  ArrowTool,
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
import { defaultToolbarItems } from '@fieldnotes/ui';
import type { ToolbarItem } from '@fieldnotes/ui';
import { buildWhiteboardSample } from '../samples/whiteboard';
import type { Scene, StyleControl } from '../scene';
import { registerWidgets } from '../widgets';

/** Viewport options every playground scene shares. */
export const VIEWPORT_OPTIONS = {
  background: { pattern: 'dots', spacing: 24 },
  theme: { base: 'light', tokens: { pattern: '#d4d4d8' } },
  plugins: [...defaultFeatures(), minimapFeature()],
  panInertia: true,
} satisfies ViewportOptions;

/** Select and Hand, the tools every scene starts with. */
export const NAVIGATION_TOOLS: readonly ToolbarItem[] = [{ tool: 'select' }, { tool: 'hand' }];

/** Keys for the navigation tools, shared by every scene. */
export const NAVIGATION_KEYS = { select: '1', hand: '2' } as const;

/** Style controls per drawing tool, shared by scenes that reuse these tools. */
export const CONTROLS: Readonly<Record<string, readonly StyleControl[]>> = {
  pencil: ['stroke-color', 'stroke-width', 'opacity'],
  highlighter: ['stroke-color', 'opacity'],
  arrow: ['stroke-color', 'stroke-width', 'arrow-style'],
  shape: ['stroke-color', 'fill-color', 'stroke-width'],
  note: ['fill-color', 'stroke-color', 'font-size'],
  text: ['stroke-color', 'font-size'],
  laser: ['stroke-color'],
};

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
        ...NAVIGATION_TOOLS,
        { tool: 'pencil' },
        { tool: 'highlighter' },
        { tool: 'eraser' },
        { tool: 'arrow' },
        // The package's default shape item, with its three variants.
        ...defaultToolbarItems(viewport).filter((item) => 'tool' in item && item.tool === 'shape'),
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
        styles: { controlsFor: (toolName) => CONTROLS[toolName] ?? [] },
        loadSample: () => buildWhiteboardSample(viewport),
        dispose,
      };
    } catch (error) {
      dispose();
      throw error;
    }
  },
};

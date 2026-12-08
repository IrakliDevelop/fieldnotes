import { HandTool, NoteTool, PencilTool, SelectTool, TextTool, Viewport } from '@fieldnotes/core';
import { buildEmbedsSample } from '../samples/embeds';
import type { ToolbarItem } from '@fieldnotes/ui';
import type { Scene } from '../scene';
import { InsertTool } from '../tools/insert-tool';
import { registerWidgets, WIDGETS } from '../widgets';
import { CONTROLS, NAVIGATION_KEYS, NAVIGATION_TOOLS, VIEWPORT_OPTIONS } from './whiteboard';

/** Interactive HTML widgets placed from the Insert flyout. */
export const embeds: Scene = {
  id: 'embeds',
  label: 'Embeds',
  mount({ stage, shell }) {
    const viewport = new Viewport(stage, {
      ...VIEWPORT_OPTIONS,
      tools: [new SelectTool(), new HandTool(), new NoteTool(), new TextTool(), new PencilTool()],
    });
    let unregister: () => void = () => undefined;
    const dispose = (): void => {
      unregister();
      viewport.destroy();
    };
    try {
      const [firstWidget] = WIDGETS;
      if (!firstWidget) throw new Error('No widgets registered');
      const insertTool = new InsertTool(viewport, firstWidget);
      viewport.toolManager.register(insertTool);
      unregister = registerWidgets(viewport, shell.toast);

      const toolbar: readonly ToolbarItem[] = [
        ...NAVIGATION_TOOLS,
        {
          tool: 'insert',
          variants: WIDGETS.map((def) => ({
            id: def.htmlType,
            label: def.label,
            icon: def.icon,
            options: { widget: def.htmlType },
          })),
        },
        { tool: 'note' },
        { tool: 'text' },
        { tool: 'pencil' },
      ];

      return {
        viewport,
        toolbar,
        keys: { ...NAVIGATION_KEYS, insert: '3', note: '4', text: '5', pencil: '6' },
        styles: { controlsFor: (toolName) => CONTROLS[toolName] ?? [] },
        loadSample: () => buildEmbedsSample(viewport),
        dispose,
      };
    } catch (error) {
      dispose();
      throw error;
    }
  },
};

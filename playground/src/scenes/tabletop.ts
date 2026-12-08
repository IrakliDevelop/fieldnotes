import { HandTool, LaserTool, PencilTool, PingTool, SelectTool, Viewport } from '@fieldnotes/core';
import type { CanvasElement } from '@fieldnotes/core';
import type { ClientSyncPlugin } from '@fieldnotes/sync';
import {
  createFogPlugin,
  FogTool,
  GridController,
  MeasureTool,
  registerVttElementTypes,
  TemplateTool,
} from '@fieldnotes/vtt';
import type { FogManager, TemplateShape } from '@fieldnotes/vtt';
import { createFogClientPlugin } from '@fieldnotes/vtt/sync';
import { buildTabletopSample } from '../samples/tabletop';
import { createColorPicker, DEFAULT_FILL_SWATCHES } from '@fieldnotes/ui';
import type { ColorPickerOptions, FormatSection, ToolbarItem, ToolVariant } from '@fieldnotes/ui';
import type { Scene } from '../scene';
import { registerWidgets } from '../widgets';
import { NAVIGATION_KEYS, NAVIGATION_TOOLS, VIEWPORT_OPTIONS } from './whiteboard';

// registerVttElementTypes throws if the default registry already has the VTT types.
let registered = false;
let fog: FogManager | null = null;

/** The mounted Tabletop scene's fog manager, or null when it is not mounted. */
export function currentFog(): FogManager | null {
  return fog;
}

/** Sync plugins for a room on the mounted Tabletop scene; none when it is not mounted. */
export function fogClientPlugins(): ClientSyncPlugin[] {
  return fog ? [createFogClientPlugin({ manager: fog })] : [];
}

const SHAPES: readonly (readonly [TemplateShape, string])[] = [
  ['circle', 'Circle'],
  ['cone', 'Cone'],
  ['line', 'Line'],
  ['square', 'Square'],
];

const TEMPLATE_VARIANTS: readonly ToolVariant[] = SHAPES.map(([templateShape, label]) => ({
  id: templateShape,
  label,
  icon: templateShape,
  options: { templateShape },
}));

type Choice = readonly [text: string, label: string, isOn: () => boolean, run: () => void];

/** A labelled row of toggle buttons and a function that re-reads their pressed state. */
function choices(title: string, entries: readonly Choice[]): { el: HTMLElement; sync: () => void } {
  const el = document.createElement('div');
  el.className = 'fieldnotes-ui-field';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', title);
  const heading = document.createElement('span');
  heading.className = 'fieldnotes-ui-field-label';
  heading.textContent = title;
  el.append(heading);
  const buttons = entries.map(([text, label, isOn, run]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'fieldnotes-ui-button';
    button.textContent = text;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.addEventListener('click', () => {
      run();
      sync();
    });
    el.append(button);
    return [button, isOn] as const;
  });
  const sync = (): void => {
    for (const [button, isOn] of buttons) button.setAttribute('aria-pressed', String(isOn()));
  };
  sync();
  return { el, sync };
}

/** Hex map with tokens, fog of war, AoE templates and measuring. */
export const tabletop: Scene = {
  id: 'tabletop',
  label: 'Tabletop',
  mount({ stage, shell, room }) {
    if (!registered) {
      registerVttElementTypes();
      registered = true;
    }
    const fogPlugin = createFogPlugin({
      editorStyle: {
        kind: 'procedural',
        backdrop: 'rgba(30, 40, 60, 0.45)',
        tint: 'rgba(150, 170, 210, 0.8)',
        opacity: 0.45,
        scale: 256,
        seed: 42,
        detail: 2,
      },
      playerStyle: {
        kind: 'procedural',
        backdrop: '#0b1020',
        tint: '#596683',
        opacity: 0.55,
        scale: 256,
        seed: 42,
        detail: 2,
      },
    });
    const { manager } = fogPlugin;
    const templateTool = new TemplateTool();
    const fogTool = new FogTool(manager, { operation: 'reveal', radius: 40 });
    const viewport = new Viewport(stage, {
      ...VIEWPORT_OPTIONS,
      plugins: [...VIEWPORT_OPTIONS.plugins, fogPlugin],
      tools: [
        new SelectTool(),
        new HandTool(),
        new PencilTool(),
        new MeasureTool({ feetPerCell: 5 }),
        templateTool,
        fogTool,
        new PingTool(),
        new LaserTool(),
      ],
    });
    let unregisterWidgets: () => void = () => undefined;
    const unsubscribers: (() => void)[] = [];
    const dispose = (): void => {
      for (const unsubscribe of unsubscribers) unsubscribe();
      unregisterWidgets();
      fog = null;
      viewport.destroy();
    };
    try {
      const gridController = new GridController({
        store: viewport.store,
        recorder: viewport.historyRecorder,
        requestRender: () => viewport.requestRender(),
        getActiveLayerId: () => viewport.layerManager.activeLayerId,
        toolContext: viewport.toolContext,
        defaultGridSize: 24,
        elementRegistry: viewport.elementRegistry,
        constraintService: viewport.constraintProxy,
      });
      unregisterWidgets = registerWidgets(viewport, shell.toast);
      // A guest previews the player view locally; the fog state itself is still synced in full.
      const isGuest = room?.role === 'guest';
      manager.setViewMode(isGuest ? 'player' : 'editor');
      fog = manager;

      // Restores, undo and peers change the grid without going through the controller.
      const isGrid = (el: CanvasElement): boolean =>
        el.type === 'extension' && el.extensionType === 'vtt:grid';
      const syncGrid = (el: CanvasElement): void => {
        if (isGrid(el)) gridController.syncContext();
      };
      let syncGridSection: (() => void) | null = null;
      unsubscribers.push(
        viewport.store.on('add', syncGrid),
        viewport.store.on('update', ({ current }) => syncGrid(current)),
        viewport.store.on('remove', syncGrid),
        viewport.store.on('clear', () => gridController.syncContext()),
        gridController.onChange(() => syncGridSection?.()),
      );

      const gridSection = (): HTMLElement => {
        const info = () => gridController.getInfo();
        const { el, sync } = choices('Grid', [
          [
            'Square',
            'Square grid',
            () => info()?.gridType === 'square',
            () => gridController.update({ gridType: 'square' }),
          ],
          [
            'Hex',
            'Hex grid',
            () => info()?.gridType === 'hex',
            () => gridController.update({ gridType: 'hex' }),
          ],
          ...[24, 32, 48].map((cellSize): Choice => [
            String(cellSize),
            `Cell size ${cellSize}`,
            () => info()?.cellSize === cellSize,
            () => gridController.update({ cellSize }),
          ]),
          [
            'Show',
            'Show grid',
            () => info() !== null,
            () => {
              if (!info())
                gridController.add({ gridType: 'hex', hexOrientation: 'pointy', cellSize: 48 });
            },
          ],
          ['Hide', 'Hide grid', () => info() === null, () => gridController.remove()],
        ]);
        syncGridSection = sync;
        return el;
      };

      const fogSection = (): HTMLElement => {
        const options = () => fogTool.getOptions();
        const { el } = choices('Fog', [
          [
            'Reveal',
            'Reveal fog',
            () => options().operation === 'reveal',
            () => fogTool.setOptions({ operation: 'reveal' }),
          ],
          [
            'Conceal',
            'Conceal fog',
            () => options().operation === 'conceal',
            () => fogTool.setOptions({ operation: 'conceal' }),
          ],
          ...[20, 40, 80].map((radius): Choice => [
            String(radius),
            `Brush ${radius}`,
            () => options().radius === radius,
            () => fogTool.setOptions({ radius }),
          ]),
        ]);
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.setAttribute('role', 'switch');
        toggle.setAttribute('aria-label', 'View as player');
        toggle.checked = manager.getViewMode() === 'player';
        toggle.addEventListener('change', () => {
          manager.setViewMode(toggle.checked ? 'player' : 'editor');
          viewport.requestRender();
        });
        const label = document.createElement('label');
        label.className = 'pg-switch';
        label.append(toggle, 'View as player');
        el.append(label);
        return el;
      };

      // Canvas ignores fillStyle 'none', so the template stores 'transparent' for it.
      const templateFill = (): Pick<ColorPickerOptions, 'value'> => {
        const { fillColor } = templateTool.getOptions();
        if (fillColor === undefined) return {};
        return { value: fillColor === 'transparent' ? 'none' : fillColor };
      };

      const sections: readonly FormatSection[] = [
        {
          id: 'grid',
          // Board setup, so it stays out of the way of the drawing tools' controls.
          when: (ctx) =>
            ctx.selectedIds.length === 0 && (ctx.toolName === 'select' || ctx.toolName === 'hand'),
          render: () => ({
            element: gridSection(),
            destroy: () => {
              syncGridSection = null;
            },
          }),
        },
        { id: 'fog', when: (ctx) => ctx.toolName === 'fog', render: fogSection },
        {
          id: 'template-fill',
          when: (ctx) => ctx.selectedIds.length === 0 && ctx.toolName === 'template',
          render: () => {
            const options: ColorPickerOptions = {
              label: 'Fill',
              allowNone: true,
              swatches: DEFAULT_FILL_SWATCHES,
              ...templateFill(),
              onChange: (color) =>
                templateTool.setOptions({ fillColor: color === 'none' ? 'transparent' : color }),
            };
            const picker = createColorPicker(options);
            const off = templateTool.onOptionsChange(() =>
              picker.update({ ...options, ...templateFill() }),
            );
            return {
              element: picker.element,
              destroy: () => {
                off();
                picker.destroy();
              },
            };
          },
        },
      ];

      const toolbar: readonly ToolbarItem[] = [
        ...NAVIGATION_TOOLS,
        { tool: 'pencil' },
        { tool: 'measure' },
        { tool: 'template', variants: TEMPLATE_VARIANTS },
        ...(isGuest ? [] : [{ tool: 'fog' }]),
        { tool: 'ping' },
        { tool: 'laser' },
      ];

      return {
        viewport,
        toolbar,
        keys: {
          ...NAVIGATION_KEYS,
          pencil: '3',
          measure: '4',
          template: '5',
          // A guest has no fog button, so no key either.
          ...(isGuest ? {} : { fog: '6' }),
          ping: '7',
        },
        format: { keys: ['color', 'fillColor', 'strokeWidth'], sections },
        loadSample: () => buildTabletopSample(viewport, gridController, manager),
        dispose,
      };
    } catch (error) {
      dispose();
      throw error;
    }
  },
};

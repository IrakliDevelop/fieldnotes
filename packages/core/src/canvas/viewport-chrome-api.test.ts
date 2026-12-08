// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Viewport } from './viewport';
import { createDefaultTools } from '../tools/default-tools';
import { PencilTool } from '../tools/pencil-tool';
import { ImageTool } from '../tools/image-tool';
import { LaserTool } from '../tools/laser-tool';
import { PingTool } from '../tools/ping-tool';

let container: HTMLDivElement;
let viewport: Viewport;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  container = document.createElement('div');
  document.body.appendChild(container);
  viewport = new Viewport(container, {
    tools: [...createDefaultTools(), new ImageTool(), new LaserTool(), new PingTool()],
  });
});

afterEach(() => {
  viewport.destroy();
  container.remove();
  vi.useRealTimers();
});

describe('tool actions', () => {
  it('report the active tool as checked', () => {
    viewport.setTool('pencil');
    expect(viewport.actions.isChecked('tool.pencil')).toBe(true);
    expect(viewport.actions.isChecked('tool.select')).toBe(false);
  });

  it('take the label from the tool', () => {
    viewport.toolManager.register(new PencilTool({ name: 'highlighter', label: 'Highlighter' }));
    expect(viewport.actions.get('tool.highlighter')?.label).toBe('Highlighter');
  });

  it.each([
    ['select', 'Select tool'],
    ['hand', 'Hand tool'],
    ['pencil', 'Pencil tool'],
    ['eraser', 'Eraser tool'],
    ['arrow', 'Arrow tool'],
    ['note', 'Note tool'],
    ['text', 'Text tool'],
    ['shape', 'Shape tool'],
    ['frame', 'Frame tool'],
    ['image', 'Image tool'],
    ['laser', 'Laser tool'],
    ['ping', 'Ping tool'],
  ])('built-in %s has label %s and its name as icon', (name, label) => {
    const tool = viewport.toolManager.getTool(name);
    expect([tool?.label, tool?.icon]).toEqual([label, name]);
    const action = viewport.actions.get(`tool.${name}`);
    expect([action?.label, action?.icon]).toEqual([label, name]);
  });
});

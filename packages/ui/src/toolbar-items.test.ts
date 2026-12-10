import { afterEach, describe, expect, it } from 'vitest';
import { ImageTool, LaserTool, createDefaultTools } from '@fieldnotes/core';
import { defaultToolbarItems } from './toolbar-items';
import { DEFAULT_UI_STRINGS } from './strings';
import { createViewport, destroyViewports } from './test-utils/create-viewport';

afterEach(() => destroyViewports());

describe('defaultToolbarItems', () => {
  it('lists the registered tools in toolbar order with the select and shape variants', () => {
    const viewport = createViewport({ tools: [...createDefaultTools(), new LaserTool()] });
    expect(defaultToolbarItems(viewport)).toEqual([
      {
        tool: 'select',
        variants: [
          {
            id: 'rect',
            label: 'Rectangle selection',
            icon: 'select',
            options: { marquee: 'rect' },
          },
          { id: 'lasso', label: 'Lasso selection', icon: 'lasso', options: { marquee: 'lasso' } },
        ],
      },
      { tool: 'hand' },
      { tool: 'pencil' },
      { tool: 'eraser' },
      { tool: 'arrow' },
      {
        tool: 'shape',
        variants: [
          {
            id: 'rectangle',
            label: 'Rectangle',
            icon: 'rectangle',
            options: { shape: 'rectangle' },
          },
          { id: 'ellipse', label: 'Ellipse', icon: 'ellipse', options: { shape: 'ellipse' } },
          { id: 'diamond', label: 'Diamond', icon: 'diamond', options: { shape: 'diamond' } },
          { id: 'line', label: 'Line', icon: 'line', options: { shape: 'line' } },
        ],
      },
      { tool: 'text' },
      { tool: 'note' },
      { tool: 'frame' },
      { tool: 'laser' },
    ]);
  });

  it('the shape item offers rectangle, ellipse, diamond and line', () => {
    const shape = defaultToolbarItems(createViewport()).find(
      (item) => 'tool' in item && item.tool === 'shape',
    );
    const variants = shape && 'variants' in shape ? shape.variants : undefined;
    expect(variants?.map((variant) => variant.options)).toEqual([
      { shape: 'rectangle' },
      { shape: 'ellipse' },
      { shape: 'diamond' },
      { shape: 'line' },
    ]);
  });

  it('leaves out the image tool even when it is registered', () => {
    const viewport = createViewport({ tools: [...createDefaultTools(), new ImageTool()] });
    expect(
      defaultToolbarItems(viewport).some((item) => 'tool' in item && item.tool === 'image'),
    ).toBe(false);
  });

  it('labels the flyout variants from the strings it is given', () => {
    const viewport = createViewport();
    const select = defaultToolbarItems(viewport, {
      ...DEFAULT_UI_STRINGS,
      selectLasso: 'Lasso',
    }).find((item) => 'tool' in item && item.tool === 'select');
    const variants = select && 'variants' in select ? select.variants : undefined;
    expect(variants?.map((variant) => variant.label)).toEqual(['Rectangle selection', 'Lasso']);
  });
});

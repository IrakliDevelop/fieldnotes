// #region styles
import '@fieldnotes/ui/styles.css';
// #endregion styles
// #region mount
import { Viewport, createDefaultTools, defaultFeatures } from '@fieldnotes/core';
import { mountEditor } from '@fieldnotes/ui';
// #endregion mount
// #region pieces
import { createFormatPanel, createLayersPanel, createToolbar, createZoomBar } from '@fieldnotes/ui';
// #endregion pieces
// #region sections
import { defaultToolbarItems, registerIcons } from '@fieldnotes/ui';
import type { FormatSection } from '@fieldnotes/ui';
import { markerPlugin } from './writing-a-plugin';
// #endregion sections

export function mountedEditor(): void {
  // #region mount
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- // #hide
  const container = document.getElementById('board')!;
  const viewport = new Viewport(container, {
    tools: createDefaultTools(),
    plugins: defaultFeatures(),
  });
  mountEditor(viewport, container, {
    themeSwitch: false,
    formatPanel: { keys: ['color', 'fillColor', 'strokeWidth'] },
  });
  // #endregion mount
}

export function placedPieces(viewport: Viewport): void {
  // #region pieces
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- // #hide
  const sidebar = document.getElementById('sidebar')!;
  const toolbar = createToolbar(viewport);
  const zoomBar = createZoomBar(viewport);
  const formatPanel = createFormatPanel(viewport);
  const layersPanel = createLayersPanel(viewport);
  sidebar.append(toolbar.element, formatPanel.element, layersPanel.element, zoomBar.element);
  // #endregion pieces
}

export function customTools(container: HTMLElement): void {
  // #region sections
  const viewport = new Viewport(container, {
    tools: createDefaultTools(),
    plugins: [markerPlugin, ...defaultFeatures()],
  });
  registerIcons({ marker: 'M4 4h16v16H4z M8 12h8' });

  const smartGuides: FormatSection = {
    id: 'smart-guides',
    when: (ctx) => ctx.selectedIds.length === 0 && ctx.toolName === 'select',
    render: ({ viewport }) => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = viewport.smartGuides;
      box.addEventListener('change', () => viewport.setSmartGuides(box.checked));
      label.append(box, 'Smart guides');
      return label;
    },
  };

  mountEditor(viewport, container, {
    toolbar: { items: [...defaultToolbarItems(viewport), { separator: true }, { tool: 'marker' }] },
    formatPanel: { sections: [smartGuides] },
  });
  // #endregion sections
}

export function linkedStyles(viewport: Viewport, container: HTMLElement): void {
  // #region styles
  mountEditor(viewport, container, { injectStyles: false });
  // #endregion styles
}

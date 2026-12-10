// #region mount
import { Viewport, createDefaultTools, defaultFeatures } from '@fieldnotes/core';
import type { LibraryItem } from '@fieldnotes/core';
import { createLocalLibrary, mountEditor } from '@fieldnotes/ui';
import type { EditorOptions } from '@fieldnotes/ui';
// #endregion mount
// #region panel
import { parseLibrary, serializeLibrary } from '@fieldnotes/core';
import { createLibraryPanel } from '@fieldnotes/ui';
import type { LibraryPanelOptions } from '@fieldnotes/ui';
// #endregion panel

export function editorWithLibrary(container: HTMLElement): void {
  // #region mount
  const viewport = new Viewport(container, {
    tools: createDefaultTools(),
    plugins: defaultFeatures(),
  });
  const library = createLocalLibrary('my-app-library', { registry: viewport.elementRegistry });
  const options = (items: readonly LibraryItem[]): EditorOptions => ({
    library: { items, onItemsChange: library.set },
  });
  const editor = mountEditor(viewport, container, options(library.items));
  library.subscribe((items) => editor.update(options(items)));
  // #endregion mount
}

export async function placedPanel(viewport: Viewport): Promise<void> {
  // #region panel
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- // #hide
  const sidebar = document.getElementById('sidebar')!;
  const response = await fetch('/api/library');
  let items = parseLibrary(await response.text(), viewport.elementRegistry) ?? [];
  const options = (): LibraryPanelOptions => ({
    items,
    onItemsChange: (next) => {
      items = next;
      panel.update(options());
      void fetch('/api/library', { method: 'PUT', body: serializeLibrary(next) });
    },
  });
  const panel = createLibraryPanel(viewport, options());
  sidebar.append(panel.element);
  // #endregion panel
}

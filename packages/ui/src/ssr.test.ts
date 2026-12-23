// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

describe('@fieldnotes/ui without a document', () => {
  it('imports without touching a browser global', async () => {
    expect(typeof document).toBe('undefined');
    const mod = await import('./index');
    expect(typeof mod.injectStyles).toBe('function');
  });

  it('createLocalLibrary keeps the list in memory without localStorage', async () => {
    const { createLocalLibrary } = await import('./index');
    const library = createLocalLibrary('ssr-library');
    library.set([{ id: 'a', elements: [] }]);
    expect(library.items).toEqual([{ id: 'a', elements: [] }]);
  });

  it('createLocalLibrary reports nothing on set without localStorage', async () => {
    const { createLocalLibrary } = await import('./index');
    const onError = vi.fn();
    createLocalLibrary('ssr-library', { onError }).set([{ id: 'a', elements: [] }]);
    expect(onError).not.toHaveBeenCalled();
  });

  it('injectStyles throws a message that names the browser', async () => {
    const { injectStyles } = await import('./index');
    expect(() => injectStyles()).toThrow('@fieldnotes/ui needs a document; call it in the browser');
  });

  it('createColorPicker throws the document error', async () => {
    const { createColorPicker } = await import('./index');
    expect(() => createColorPicker({ label: 'Stroke', onChange: () => undefined })).toThrow(
      '@fieldnotes/ui needs a document; call it in the browser',
    );
  });
});

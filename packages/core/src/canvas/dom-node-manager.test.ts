/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { DomNodeManager } from './dom-node-manager';
import { ElementStore } from '../elements/element-store';
import {
  createNote,
  createText,
  createHtmlElement,
  createStroke,
  createShape,
} from '../elements/element-factory';
import { createBoundText } from '../elements/bound-text';
import { TEXT_PADDING } from '../elements/text-measure';
import { setTextFontFamily } from '../elements/text-measure';
import { DEFAULT_THEME, resolveTheme } from './theme';

describe('DomNodeManager', () => {
  it('maps world clip corners into unrotated and inverse-rotated local polygons', () => {
    const note = createNote({ position: { x: 10, y: 20 }, size: { w: 100, h: 50 } });
    const clip = { x: 20, y: 30, w: 40, h: 20 };
    manager.syncDomNode(note, 0, 1, clip);
    expect(manager.getNode(note.id)?.style.clipPath).toBe(
      'polygon(10px 10px, 50px 10px, 50px 30px, 10px 30px)',
    );
    manager.syncDomNode({ ...note, rotation: Math.PI / 2 }, 0, 1, clip);
    expect(manager.getNode(note.id)?.style.clipPath).toBe(
      'polygon(35px 65px, 35px 25px, 55px 25px, 55px 65px)',
    );
  });

  it('clears a frame-installed clip when the next frame supplies null', () => {
    const note = createNote({ position: { x: 10, y: 20 }, size: { w: 100, h: 50 } });
    manager.syncDomNode(note, 0, 1, { x: 20, y: 30, w: 40, h: 20 });
    expect(manager.getNode(note.id)?.style.clipPath).toContain('polygon');
    manager.syncDomNode(note, 0, 1, null);
    expect(manager.getNode(note.id)?.style.clipPath).toBe('');
  });
  it('writes display none once for a node hidden twice', () => {
    const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
    manager.syncDomNode(note);
    manager.hideDomNode(note.id);
    const style = manager.getNode(note.id)?.style;
    if (!style) throw new Error('expected node');
    const setDisplay = vi.fn();
    Object.defineProperty(style, 'display', {
      configurable: true,
      get: () => 'none',
      set: setDisplay,
    });

    manager.hideDomNode(note.id);

    expect(setDisplay).not.toHaveBeenCalled();
  });

  it('hides again after the node was shown', () => {
    const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
    manager.syncDomNode(note);
    manager.hideDomNode(note.id);
    manager.syncDomNode(note);
    expect(manager.getNode(note.id)?.style.display).toBe('block');

    manager.hideDomNode(note.id);

    expect(manager.getNode(note.id)?.style.display).toBe('none');
  });

  it('applies camera transforms to every DOM paint stratum', () => {
    const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
    manager.syncDomNode(note, 2);
    manager.setCameraTransform('translate3d(20px, 30px, 0) scale(2)');
    expect(manager.getNode(note.id)?.parentElement?.style.transform).toBe(
      'translate3d(20px, 30px, 0) scale(2)',
    );
  });

  it('applies layer opacity to DOM elements', () => {
    const note = createNote({
      text: 'Faded',
      position: { x: 0, y: 0 },
      size: { w: 100, h: 50 },
    });

    manager.syncDomNode(note, 0, 0.35);

    expect(manager.getNode(note.id)?.style.opacity).toBe('0.35');
  });

  let domLayer: HTMLDivElement;
  let onEditRequest: Mock<(id: string) => void>;
  let isEditingElement: Mock<(id: string) => boolean>;
  let manager: DomNodeManager;

  beforeEach(() => {
    domLayer = document.createElement('div');
    document.body.appendChild(domLayer);
    onEditRequest = vi.fn<(id: string) => void>();
    isEditingElement = vi.fn<(id: string) => boolean>().mockReturnValue(false);
    manager = new DomNodeManager({
      domLayer,
      onEditRequest,
      isEditingElement,
    });
  });

  afterEach(() => {
    setTextFontFamily(null);
    domLayer.remove();
  });

  describe('syncDomNode', () => {
    it('note and text nodes inherit the host font until a family is set', () => {
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      const text = createText({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      manager.syncDomNode(note);
      manager.syncDomNode(text);

      expect(manager.getNode(note.id)?.style.fontFamily).toBe('');
      expect(manager.getNode(text.id)?.style.fontFamily).toBe('');

      setTextFontFamily('Inter');
      manager.syncDomNode(note);
      manager.syncDomNode(text);

      expect(manager.getNode(note.id)?.style.fontFamily).toBe('Inter');
      expect(manager.getNode(text.id)?.style.fontFamily).toBe('Inter');

      setTextFontFamily(null);
      manager.syncDomNode(note);
      manager.syncDomNode(text);

      expect(manager.getNode(note.id)?.style.fontFamily).toBe('');
      expect(manager.getNode(text.id)?.style.fontFamily).toBe('');
    });

    it('creates a positioned DOM node for an element', () => {
      const note = createNote({
        position: { x: 100, y: 200 },
        size: { w: 300, h: 150 },
      });
      manager.syncDomNode(note);
      const node = manager.getNode(note.id);
      expect(node).toBeDefined();
      expect(node?.style.left).toBe('100px');
      expect(node?.style.top).toBe('200px');
      expect(node?.style.width).toBe('300px');
      expect(node?.style.height).toBe('150px');
      expect(domLayer.contains(node ?? null)).toBe(true);
    });

    it('reuses existing node on second call', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
      });
      manager.syncDomNode(note);
      const node1 = manager.getNode(note.id);
      manager.syncDomNode({ ...note, position: { x: 50, y: 50 } });
      const node2 = manager.getNode(note.id);
      expect(node1).toBe(node2);
      expect(node2?.style.left).toBe('50px');
    });

    it('applies zIndex parameter', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
      });
      manager.syncDomNode(note, 5);
      expect(manager.getNode(note.id)?.style.zIndex).toBe('5');
      expect(manager.getNode(note.id)?.parentElement?.dataset['paintOrder']).toBe('5');
    });

    it('moves an existing node when its paint order changes', () => {
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      manager.syncDomNode(note, 1);
      manager.syncDomNode(note, 3);
      expect(manager.getNode(note.id)?.parentElement?.dataset['paintOrder']).toBe('3');
      expect(domLayer.querySelector('[data-paint-order="1"]')).toBeNull();
    });
  });

  describe('renderDomContent — note', () => {
    it('applies note styling on first render', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
        text: 'Hello',
        backgroundColor: '#ffeb3b',
        textColor: '#333',
      });
      manager.syncDomNode(note);
      const node = manager.getNode(note.id);
      expect(node?.textContent).toBe('Hello');
      expect(node?.style.backgroundColor).toBe('rgb(255, 235, 59)');
      expect(node?.style.color).toBe('rgb(51, 51, 51)');
      expect(node?.style.boxSizing).toBe('border-box');
    });

    it('updates text when not editing', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
        text: 'Original',
      });
      manager.syncDomNode(note);
      manager.syncDomNode({ ...note, text: 'Updated' });
      expect(manager.getNode(note.id)?.textContent).toBe('Updated');
    });

    it('skips text update when editing', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
        text: 'Original',
      });
      manager.syncDomNode(note);
      isEditingElement.mockReturnValue(true);
      manager.syncDomNode({ ...note, text: 'Should not appear' });
      expect(manager.getNode(note.id)?.textContent).toBe('Original');
    });

    it('calls onEditRequest on double-tap (two pointerup events)', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
      });
      manager.syncDomNode(note);
      const node = manager.getNode(note.id);
      node?.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }),
      );
      node?.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }),
      );
      expect(onEditRequest).toHaveBeenCalledWith(note.id);
    });

    it('does not call onEditRequest on single tap', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
      });
      manager.syncDomNode(note);
      const node = manager.getNode(note.id);
      node?.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }),
      );
      expect(onEditRequest).not.toHaveBeenCalled();
    });
  });

  describe('renderDomContent — note with HTML', () => {
    it('renders HTML content in note', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
        text: '<b>bold</b> text',
      });
      manager.syncDomNode(note);
      const node = manager.getNode(note.id);
      expect(node?.innerHTML).toContain('<b>bold</b>');
    });

    it('renders pre-sanitized HTML as-is', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
        text: '<b>bold</b> and <i>italic</i>',
      });
      manager.syncDomNode(note);
      const node = manager.getNode(note.id);
      expect(node?.innerHTML).toContain('<b>bold</b>');
      expect(node?.innerHTML).toContain('<i>italic</i>');
    });

    it('applies fontSize style', () => {
      const note = {
        ...createNote({
          position: { x: 0, y: 0 },
          size: { w: 200, h: 100 },
          fontSize: 18,
        }),
      };
      manager.syncDomNode(note);
      const node = manager.getNode(note.id);
      expect(node?.style.fontSize).toBe('18px');
    });

    it('defaults fontSize to 18px', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
      });
      manager.syncDomNode(note);
      const node = manager.getNode(note.id);
      expect(node?.style.fontSize).toBe('18px');
    });

    it('updates innerHTML when not editing', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
        text: 'plain',
      });
      manager.syncDomNode(note);
      manager.syncDomNode({ ...note, text: '<i>updated</i>' });
      const node = manager.getNode(note.id);
      expect(node?.innerHTML).toContain('<i>updated</i>');
    });
  });

  describe('renderDomContent — text', () => {
    it('keeps a bound text node centered and rotated on creation and sync', () => {
      const shape = createShape({
        shape: 'rectangle',
        position: { x: 0, y: 0 },
        size: { w: 100, h: 80 },
      });
      const text = { ...createBoundText(shape, { text: 'bound' }), rotation: Math.PI / 6 };
      manager.syncDomNode(text);
      const node = manager.getNode(text.id);
      expect(node?.style.textAlign).toBe('center');
      expect(node?.style.transform).toBe('rotate(0.5235987755982988rad)');
      manager.syncDomNode({ ...text, rotation: Math.PI / 3 });
      expect(node?.style.textAlign).toBe('center');
      expect(node?.style.transform).toBe('rotate(1.0471975511965976rad)');
    });

    it('applies text styling on first render', () => {
      const text = createText({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 50 },
        text: 'Title',
        fontSize: 24,
        color: '#000',
        textAlign: 'center',
      });
      manager.syncDomNode(text);
      const node = manager.getNode(text.id);
      expect(node?.textContent).toBe('Title');
      expect(node?.style.fontSize).toBe('24px');
      expect(node?.style.color).toBe('rgb(0, 0, 0)');
      expect(node?.style.textAlign).toBe('center');
      expect(node?.style.boxSizing).toBe('border-box');
      expect(node?.style.padding).toBe(`${TEXT_PADDING}px`);
    });

    it('renders rich HTML formatting instead of literal tags', () => {
      const text = createText({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 50 },
        text: 'Line 1<b>bold</b>',
        fontSize: 16,
        color: '#000',
        textAlign: 'left',
      });
      manager.syncDomNode(text);
      const node = manager.getNode(text.id);
      expect(node?.innerHTML).toContain('<b>');
      expect(node?.textContent).not.toContain('<b>');
      expect(node?.textContent).toBe('Line 1bold');
    });

    it('renders plain text as-is', () => {
      const text = createText({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 50 },
        text: 'hello',
        fontSize: 16,
        color: '#000',
        textAlign: 'left',
      });
      manager.syncDomNode(text);
      const node = manager.getNode(text.id);
      expect(node?.textContent).toBe('hello');
      expect(node?.innerHTML).toBe('hello');
    });

    it('updates text style properties', () => {
      const text = createText({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 50 },
        text: 'Title',
        fontSize: 16,
        color: '#000',
        textAlign: 'left',
      });
      manager.syncDomNode(text);
      manager.syncDomNode({ ...text, fontSize: 32, color: '#f00' });
      const node = manager.getNode(text.id);
      expect(node?.style.fontSize).toBe('32px');
      expect(node?.style.color).toBe('rgb(255, 0, 0)');
    });

    it('updates wrapping styles when wrap changes', () => {
      const text = createText({ position: { x: 0, y: 0 }, size: { w: 200, h: 50 }, text: 'Title' });
      manager.syncDomNode(text);
      manager.syncDomNode({ ...text, wrap: false });
      const node = manager.getNode(text.id);
      expect(node?.style.whiteSpace).toBe('pre');
      expect(node?.style.wordWrap).toBe('normal');
    });

    it('sets unwrapped styles while an initial text node is editing', () => {
      isEditingElement.mockReturnValue(true);
      const text = {
        ...createText({
          position: { x: 0, y: 0 },
          size: { w: 200, h: 50 },
          text: 'Title',
        }),
        wrap: false,
      };
      manager.syncDomNode(text);

      const node = manager.getNode(text.id);
      expect(node?.style.whiteSpace).toBe('pre');
      expect(node?.style.wordWrap).toBe('normal');
    });
  });

  describe('renderDomContent — html', () => {
    it('appends stored html content', () => {
      const el = createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
      });
      const content = document.createElement('span');
      content.textContent = 'Widget';
      manager.storeHtmlContent(el.id, content);
      manager.syncDomNode(el);
      const node = manager.getNode(el.id);
      expect(node?.contains(content)).toBe(true);
    });
  });

  describe('renderDomContent — unknown element type', () => {
    it('positions node without adding content', () => {
      const stroke = createStroke({
        position: { x: 10, y: 20 },
        points: [{ x: 0, y: 0, pressure: 0.5 }],
      });
      manager.syncDomNode(stroke);
      const node = manager.getNode(stroke.id);
      expect(node).toBeDefined();
      expect(node?.style.left).toBe('10px');
      expect(node?.children.length).toBe(0);
    });
  });

  describe('hideDomNode', () => {
    it('sets display none on the node', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
      });
      manager.syncDomNode(note);
      manager.hideDomNode(note.id);
      expect(manager.getNode(note.id)?.style.display).toBe('none');
    });
  });

  describe('removeDomNode', () => {
    it('removes node from DOM and maps', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
      });
      manager.syncDomNode(note);
      expect(domLayer.children.length).toBe(1);
      manager.removeDomNode(note.id);
      expect(manager.getNode(note.id)).toBeUndefined();
      expect(domLayer.children.length).toBe(0);
    });

    it('is a no-op for non-existent ID', () => {
      expect(() => manager.removeDomNode('does-not-exist')).not.toThrow();
      expect(domLayer.children.length).toBe(0);
    });
  });

  describe('getNode', () => {
    it('returns undefined for missing ID', () => {
      expect(manager.getNode('missing-id')).toBeUndefined();
    });
  });

  describe('clearDomNodes', () => {
    it('removes all nodes', () => {
      const n1 = createNote({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
      });
      const n2 = createNote({
        position: { x: 100, y: 0 },
        size: { w: 100, h: 100 },
      });
      manager.syncDomNode(n1);
      manager.syncDomNode(n2);
      expect(domLayer.querySelectorAll('[data-element-id]').length).toBe(2);
      manager.clearDomNodes();
      expect(domLayer.children.length).toBe(0);
      expect(manager.getNode(n1.id)).toBeUndefined();
      expect(manager.getNode(n2.id)).toBeUndefined();
    });
  });

  describe('reattachHtmlContent', () => {
    it('links html elements by domId', () => {
      const dom = document.createElement('div');
      dom.id = 'my-widget';
      document.body.appendChild(dom);

      const store = new ElementStore();
      const el = createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
        domId: 'my-widget',
      });
      store.add(el);

      manager.reattachHtmlContent(store);
      manager.syncDomNode(el);
      const node = manager.getNode(el.id);
      expect(node?.contains(dom)).toBe(true);

      dom.remove();
    });
  });

  describe('storeHtmlContent', () => {
    it('registers content for later rendering', () => {
      const el = createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
      });
      const content = document.createElement('div');
      content.textContent = 'Custom';
      manager.storeHtmlContent(el.id, content);
      manager.syncDomNode(el);
      expect(manager.getNode(el.id)?.contains(content)).toBe(true);
    });
  });

  describe('renderDomContent — text edge cases', () => {
    it('calls onEditRequest on text element double-tap', () => {
      const text = createText({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 50 },
        text: 'Hello',
        fontSize: 16,
        color: '#000',
        textAlign: 'left',
      });
      manager.syncDomNode(text);
      const node = manager.getNode(text.id);
      node?.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }),
      );
      node?.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }),
      );
      expect(onEditRequest).toHaveBeenCalledWith(text.id);
    });

    it('skips text update when editing', () => {
      const text = createText({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 50 },
        text: 'Original',
        fontSize: 16,
        color: '#000',
        textAlign: 'left',
      });
      manager.syncDomNode(text);
      isEditingElement.mockReturnValue(true);
      manager.syncDomNode({ ...text, text: 'Changed' });
      expect(manager.getNode(text.id)?.textContent).toBe('Original');
    });

    it('uses empty string when text is undefined', () => {
      const text = createText({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 50 },
        text: '',
        fontSize: 16,
        color: '#000',
        textAlign: 'left',
      });
      manager.syncDomNode(text);
      expect(manager.getNode(text.id)?.textContent).toBe('');
    });
  });

  describe('syncDomNode — element without size', () => {
    it('sets width/height to auto for elements without size', () => {
      const stroke = createStroke({
        position: { x: 10, y: 20 },
        points: [{ x: 0, y: 0, pressure: 0.5 }],
      });
      manager.syncDomNode(stroke);
      const node = manager.getNode(stroke.id);
      expect(node?.style.width).toBe('auto');
      expect(node?.style.height).toBe('auto');
    });
  });

  describe('renderDomContent — html without stored content', () => {
    it('does not initialize html element when no content stored', () => {
      const el = createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
      });
      manager.syncDomNode(el);
      const node = manager.getNode(el.id);
      expect(node?.dataset['initialized']).toBeUndefined();
    });
  });

  describe('hideDomNode — non-existent', () => {
    it('is a no-op for unknown ID', () => {
      expect(() => manager.hideDomNode('does-not-exist')).not.toThrow();
    });
  });

  describe('reattachHtmlContent — missing DOM element', () => {
    it('skips html elements without domId', () => {
      const store = new ElementStore();
      const el = createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
      });
      store.add(el);
      expect(() => manager.reattachHtmlContent(store)).not.toThrow();
    });

    it('skips when DOM element not found by id', () => {
      const store = new ElementStore();
      const el = createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
        domId: 'does-not-exist-in-dom',
      });
      store.add(el);
      expect(() => manager.reattachHtmlContent(store)).not.toThrow();
    });
  });

  describe('renderDomContent — html interactive', () => {
    it('sets pointerEvents to none for non-interactive html element', () => {
      const el = createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
      });
      const content = document.createElement('div');
      manager.storeHtmlContent(el.id, content);
      manager.syncDomNode(el);
      const node = manager.getNode(el.id);
      expect(node?.style.pointerEvents).toBe('none');
    });

    it('sets pointerEvents to auto for interactive html element', () => {
      const el = createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
        interactive: true,
      });
      const content = document.createElement('div');
      manager.storeHtmlContent(el.id, content);
      manager.syncDomNode(el);
      const node = manager.getNode(el.id);
      expect(node?.style.pointerEvents).toBe('auto');
    });

    it('updates pointerEvents when interactive flag is toggled via re-sync', () => {
      const el = createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
      });
      const content = document.createElement('div');
      manager.storeHtmlContent(el.id, content);
      manager.syncDomNode(el);
      const node = manager.getNode(el.id);
      expect(node?.style.pointerEvents).toBe('none');

      manager.syncDomNode({ ...el, interactive: true });
      expect(node?.style.pointerEvents).toBe('auto');

      manager.syncDomNode({ ...el, interactive: false });
      expect(node?.style.pointerEvents).toBe('none');
    });

    it('marks interactive html nodes with data-fn-live and clears it when toggled off', () => {
      const el = createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
        interactive: true,
      });
      manager.storeHtmlContent(el.id, document.createElement('div'));
      manager.syncDomNode(el);
      const node = manager.getNode(el.id);
      expect(node?.hasAttribute('data-fn-live')).toBe(true);

      manager.syncDomNode({ ...el, interactive: false });
      expect(node?.hasAttribute('data-fn-live')).toBe(false);

      manager.syncDomNode({ ...el, interactive: true });
      expect(node?.hasAttribute('data-fn-live')).toBe(true);
    });
  });

  describe('html placeholder', () => {
    it('is replaced by content once content is stored', () => {
      const placeholdered = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        htmlPlaceholders: true,
      });
      const el = createHtmlElement({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      placeholdered.syncDomNode(el);
      placeholdered.syncDomNode(el);
      const node = placeholdered.getNode(el.id);
      expect(node?.querySelectorAll('.fn-html-placeholder')).toHaveLength(1);

      const content = document.createElement('span');
      placeholdered.storeHtmlContent(el.id, content);
      placeholdered.syncDomNode(el);

      expect(node?.querySelector('.fn-html-placeholder')).toBeNull();
      expect(node?.firstChild).toBe(content);
    });

    it('placeholder text', () => {
      const translated = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        htmlPlaceholders: true,
        htmlPlaceholder: (t) => (t ? `${t} Widget` : 'HTML-Widget'),
      });
      const english = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        htmlPlaceholders: true,
      });
      const text = (manager: DomNodeManager, htmlType?: string) => {
        const el = createHtmlElement({
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
          htmlType,
        });
        manager.syncDomNode(el);
        return manager.getNode(el.id)?.querySelector('.fn-html-placeholder')?.textContent;
      };
      expect(text(translated, 'chart')).toBe('chart Widget');
      expect(text(translated)).toBe('HTML-Widget');
      expect(text(english, 'chart')).toBe('chart widget');
      expect(text(english)).toBe('HTML widget');
    });

    it('is absent by default', () => {
      const el = createHtmlElement({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      manager.syncDomNode(el);
      expect(manager.getNode(el.id)?.childNodes).toHaveLength(0);
    });
  });

  describe('hasContent', () => {
    it('returns false when no content is stored', () => {
      expect(manager.hasContent('nonexistent')).toBe(false);
    });

    it('returns true after storeHtmlContent', () => {
      const content = document.createElement('div');
      manager.storeHtmlContent('html-1', content);
      expect(manager.hasContent('html-1')).toBe(true);
    });

    it('returns false after removeDomNode clears stored content', () => {
      const content = document.createElement('div');
      manager.storeHtmlContent('html-1', content);
      manager.removeDomNode('html-1');
      expect(manager.hasContent('html-1')).toBe(false);
    });
  });

  describe('resetHtmlContent', () => {
    it('clears container children and resets initialized flag', () => {
      const el = createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
      });
      const content = document.createElement('span');
      content.textContent = 'old';
      manager.storeHtmlContent(el.id, content);
      manager.syncDomNode(el);

      const node = manager.getNode(el.id);
      expect(node?.children.length).toBeGreaterThan(0);
      expect(node?.dataset['initialized']).toBe('true');

      manager.resetHtmlContent(el.id);

      expect(node?.children.length).toBe(0);
      expect(node?.dataset['initialized']).toBeUndefined();
    });

    it('does nothing for non-existent element', () => {
      expect(() => manager.resetHtmlContent('nonexistent')).not.toThrow();
    });

    it('clears stored html content', () => {
      const content = document.createElement('div');
      manager.storeHtmlContent('html-1', content);
      manager.resetHtmlContent('html-1');
      expect(manager.hasContent('html-1')).toBe(false);
    });
  });

  describe('renderDomContent — note text unchanged', () => {
    it('does not update innerHTML when text has not changed', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 200, h: 100 },
        text: 'Same',
      });
      manager.syncDomNode(note);
      const node = manager.getNode(note.id);
      const spy = vi.spyOn(node as HTMLDivElement, 'innerHTML', 'set');

      manager.syncDomNode({ ...note });
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('rotation', () => {
    it('applies a CSS rotate transform to a rotated node', () => {
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      note.rotation = Math.PI / 4;
      manager.syncDomNode(note, 0);
      const node = manager.getNode(note.id);
      expect(node?.style.transform).toBe(`rotate(${Math.PI / 4}rad)`);
      expect(node?.style.transformOrigin).toBe('50% 50%');
    });

    it('clears the transform when rotation is unset', () => {
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      manager.syncDomNode(note, 0);
      const node = manager.getNode(note.id);
      expect(node?.style.transform).toBe('');
    });
  });

  describe('dirty tracking', () => {
    it('skips DOM updates when element version and zIndex unchanged', () => {
      const version = 0;
      const trackedManager = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        getVersion: () => version,
      });

      const note = createNote({
        position: { x: 100, y: 200 },
        size: { w: 300, h: 150 },
      });

      trackedManager.syncDomNode(note, 0);
      const node = trackedManager.getNode(note.id);
      expect(node).toBeDefined();
      expect(node?.style.left).toBe('100px');

      const modified = { ...note, position: { x: 999, y: 999 } };
      trackedManager.syncDomNode(modified, 0);
      expect(node?.style.left).toBe('100px');
    });

    it('updates DOM when element version changes', () => {
      let version = 0;
      const trackedManager = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        getVersion: () => version,
      });

      const note = createNote({
        position: { x: 100, y: 200 },
        size: { w: 300, h: 150 },
      });

      trackedManager.syncDomNode(note, 0);
      const node = trackedManager.getNode(note.id);
      expect(node?.style.left).toBe('100px');

      version = 1;
      const moved = { ...note, position: { x: 500, y: 500 } };
      trackedManager.syncDomNode(moved, 0);
      expect(node?.style.left).toBe('500px');
    });

    it('updates DOM when zIndex changes even if version unchanged', () => {
      const version = 0;
      const trackedManager = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        getVersion: () => version,
      });

      const note = createNote({
        position: { x: 100, y: 200 },
        size: { w: 300, h: 150 },
      });

      trackedManager.syncDomNode(note, 0);
      const node = trackedManager.getNode(note.id);
      expect(node?.style.zIndex).toBe('0');

      trackedManager.syncDomNode(note, 5);
      expect(node?.style.zIndex).toBe('5');
    });

    it('keeps an edited node focused until its deferred paint-order move can reconcile', () => {
      let editing = true;
      const trackedManager = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement: () => editing,
        getVersion: () => 0,
      });
      const text = {
        ...createText({ text: 'one', position: { x: 0, y: 0 }, size: { w: 120, h: 20 } }),
        id: 'edited-text',
      };

      trackedManager.syncDomNode(text, 0);
      const node = trackedManager.getNode(text.id);
      if (!node) throw new Error('expected text node');
      node.contentEditable = 'true';
      node.tabIndex = 0;
      node.focus();

      trackedManager.syncDomNode({ ...text, size: { w: 120, h: 60 } }, 4);

      expect(document.activeElement).toBe(node);
      expect(node.contentEditable).toBe('true');
      expect(node.parentElement?.dataset['paintOrder']).toBe('0');
      expect(node.style.zIndex).toBe('0');
      expect(domLayer.querySelector('[data-paint-order="4"]')).toBeNull();

      editing = false;
      trackedManager.syncDomNode({ ...text, size: { w: 120, h: 60 } }, 4);

      expect(node.parentElement?.dataset['paintOrder']).toBe('4');
      expect(node.style.zIndex).toBe('4');
    });

    it('always syncs first time (no cached version)', () => {
      const trackedManager = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        getVersion: () => 0,
      });

      const note = createNote({
        position: { x: 42, y: 99 },
        size: { w: 300, h: 150 },
      });

      trackedManager.syncDomNode(note, 3);
      const node = trackedManager.getNode(note.id);
      expect(node?.style.left).toBe('42px');
      expect(node?.style.zIndex).toBe('3');
    });

    it('clears tracking on removeDomNode', () => {
      const version = 0;
      const trackedManager = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        getVersion: () => version,
      });

      const note = createNote({
        position: { x: 100, y: 200 },
        size: { w: 300, h: 150 },
      });

      trackedManager.syncDomNode(note, 0);
      trackedManager.removeDomNode(note.id);

      trackedManager.syncDomNode(note, 0);
      const node = trackedManager.getNode(note.id);
      expect(node?.style.left).toBe('100px');
    });

    it('clears tracking on clearDomNodes', () => {
      const version = 0;
      const trackedManager = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        getVersion: () => version,
      });

      const note = createNote({
        position: { x: 100, y: 200 },
        size: { w: 300, h: 150 },
      });

      trackedManager.syncDomNode(note, 0);
      trackedManager.clearDomNodes();

      trackedManager.syncDomNode(note, 0);
      const node = trackedManager.getNode(note.id);
      expect(node?.style.left).toBe('100px');
    });

    it('works without getVersion (no dirty tracking)', () => {
      const note = createNote({
        position: { x: 100, y: 200 },
        size: { w: 300, h: 150 },
      });

      manager.syncDomNode(note, 0);
      const node = manager.getNode(note.id);
      expect(node?.style.left).toBe('100px');

      const moved = { ...note, position: { x: 999, y: 999 } };
      manager.syncDomNode(moved, 0);
      expect(node?.style.left).toBe('999px');
    });
  });

  describe('themed DOM content', () => {
    it('adapts note colors after a dark theme switch with an unchanged version', () => {
      const themed = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        getVersion: () => 0,
      });
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 50 },
        backgroundColor: '#ffeb3b',
        textColor: '#000000',
      });
      themed.syncDomNode(note);
      themed.setTheme(resolveTheme('dark'));
      themed.syncDomNode(note);

      expect(themed.getNode(note.id)?.style.backgroundColor).toBe('rgb(92, 84, 13)');
      expect(themed.getNode(note.id)?.style.color).toBe('rgb(237, 237, 237)');
    });

    it.each([
      ['#e53935', 'rgb(3, 3, 3)'],
      ['#ff9800', 'rgb(195, 195, 195)'],
    ])('adapts white note text on %s to %s', (backgroundColor, color) => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 50 },
        backgroundColor,
        textColor: '#ffffff',
      });
      manager.setTheme(resolveTheme('dark'));
      manager.syncDomNode(note);

      expect(manager.getNode(note.id)?.style.color).toBe(color);
    });

    it('adapts plain text', () => {
      const text = createText({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 50 },
        color: '#1a1a1a',
      });
      manager.setTheme(resolveTheme('dark'));
      manager.syncDomNode(text);

      expect(manager.getNode(text.id)?.style.color).toBe('rgb(215, 215, 215)');
    });

    it.each([
      ['#1e88e5', 'rgb(13, 13, 13)'],
      [null, 'rgb(82, 82, 82)'],
    ])('adapts bound white text against its container fill %s', (fill, color) => {
      const themed = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        containerFill: () => fill,
      });
      const shape = createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      const text = createBoundText(shape, { color: '#ffffff' });
      themed.setTheme(resolveTheme('dark'));
      themed.syncDomNode(text);

      expect(themed.getNode(text.id)?.style.color).toBe(color);
    });

    it('restyles an edited note without changing its content or font size', () => {
      const note = createNote({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 50 },
        text: 'Edited',
        fontSize: 24,
        backgroundColor: '#ffeb3b',
        textColor: '#000000',
      });
      manager.syncDomNode(note);
      const node = manager.getNode(note.id);
      if (!node) throw new Error('expected note node');
      const html = node.innerHTML;
      const fontSize = node.style.fontSize;
      isEditingElement.mockReturnValue(true);

      manager.setTheme(resolveTheme('dark'));
      manager.syncDomNode(note);

      expect(node.style.backgroundColor).toBe('rgb(92, 84, 13)');
      expect(node.style.color).toBe('rgb(237, 237, 237)');
      expect(node.innerHTML).toBe(html);
      expect(node.style.fontSize).toBe(fontSize);
    });

    it('invalidates unchanged versions for color writes', () => {
      const themed = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        getVersion: () => 0,
      });
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      themed.syncDomNode(note);
      const node = themed.getNode(note.id);
      if (!node) throw new Error('expected note node');
      const color = vi.spyOn(node.style, 'color', 'set');

      themed.invalidateNode(note.id);
      themed.syncDomNode(note);

      expect(color).toHaveBeenCalled();
    });

    it('restyles contentless HTML placeholders', () => {
      const themed = new DomNodeManager({
        domLayer,
        onEditRequest,
        isEditingElement,
        getVersion: () => 0,
        htmlPlaceholders: true,
      });
      const html = createHtmlElement({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      themed.syncDomNode(html);
      themed.setTheme(resolveTheme('dark'));
      themed.syncDomNode(html);
      const placeholder = themed
        .getNode(html.id)
        ?.querySelector<HTMLElement>('.fn-html-placeholder');

      expect(placeholder?.style.border).toBe('1px dashed rgb(75, 75, 75)');
      expect(placeholder?.style.color).toBe('rgb(154, 160, 166)');

      themed.setTheme(DEFAULT_THEME);
      themed.syncDomNode(html);

      expect(placeholder?.style.cssText).toBe(
        'box-sizing: border-box; width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; border: 1px dashed rgb(161, 161, 170); border-radius: 4px; color: rgb(113, 113, 122); font: 12px sans-serif; pointer-events: none;',
      );
    });

    it('restores the exact light inline styles', () => {
      const note = createNote({
        position: { x: 10, y: 20 },
        size: { w: 100, h: 50 },
        backgroundColor: '#ffeb3b',
        textColor: '#000000',
      });
      manager.setTheme(resolveTheme('dark'));
      manager.syncDomNode(note);
      const text = createText({
        position: { x: 20, y: 30 },
        text: 'Text',
        color: '#1a1a1a',
      });
      manager.syncDomNode(text);
      manager.setTheme(DEFAULT_THEME);
      manager.syncDomNode(note);
      manager.syncDomNode(text);

      expect(manager.getNode(note.id)?.style.cssText).toBe(
        'position: absolute; pointer-events: auto; display: block; left: 10px; top: 20px; width: 100px; height: 50px; z-index: 0; opacity: 1; transform-origin: 50% 50%; background-color: rgb(255, 235, 59); color: rgb(0, 0, 0); padding: 8px; border-radius: 4px; box-shadow: 0 2px 8px rgba(0,0,0,0.15); font-size: 18px; overflow: hidden; cursor: default; user-select: none; word-wrap: break-word; box-sizing: border-box;',
      );
      expect(manager.getNode(text.id)?.style.cssText).toBe(
        'position: absolute; pointer-events: auto; display: block; left: 20px; top: 30px; width: 200px; height: 28px; z-index: 0; opacity: 1; transform-origin: 50% 50%; padding: 2px; font-size: 16px; color: rgb(26, 26, 26); text-align: left; background: none; border: medium; box-shadow: none; overflow: visible; cursor: default; user-select: none; word-wrap: break-word; white-space: normal; box-sizing: border-box; line-height: 1.4;',
      );
    });
  });
});

describe('DomNodeManager canvas routing', () => {
  function setup() {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    // getVersion is constant across calls: storing html content does not itself bump an
    // element's data version, so the dirty-tracking fast path must be invalidated explicitly
    // (see storeHtmlContent) for a content-arrival re-render to happen at all.
    const manager = new DomNodeManager({
      domLayer: layer,
      onEditRequest: vi.fn(),
      isEditingElement: vi.fn().mockReturnValue(false),
      getVersion: () => 0,
    });
    const store = new ElementStore();
    return { manager, layer, store };
  }

  function htmlElement(htmlType: string, extra: { interactive?: boolean } = {}) {
    return createHtmlElement({
      position: { x: 0, y: 0 },
      size: { w: 100, h: 100 },
      htmlType,
      ...extra,
    });
  }

  it('detaches a node while preserving its stored content', () => {
    const { manager, layer } = setup();
    const el = htmlElement('embed');
    const content = document.createElement('span');
    manager.storeHtmlContent(el.id, content);
    manager.syncDomNode(el);
    manager.detachDomNode(el.id);
    expect(layer.querySelector('[data-element-id]')).toBeNull();
    expect(manager.hasContent(el.id)).toBe(true);
  });

  it('restores the ORIGINAL embed through routing transitions alone', () => {
    // dom -> canvas -> dom driven ONLY by the resolver, with no manual syncDomNode calls,
    // so this exercises reconciliation rather than the caller.
    const { manager, store } = setup();
    const el = htmlElement('embed');
    store.add(el);
    const content = document.createElement('span');
    content.textContent = 'original';
    manager.storeHtmlContent(el.id, content);

    let routing: 'dom' | 'canvas' = 'dom';
    const reconcile = () => manager.reconcileHtmlRouting(store, () => routing);

    reconcile();
    expect(manager.getNode(el.id)?.textContent).toBe('original');

    routing = 'canvas';
    reconcile();
    expect(manager.getNode(el.id)).toBeUndefined();
    expect(manager.hasContent(el.id)).toBe(true);

    routing = 'dom';
    reconcile();
    // Mounted SYNCHRONOUSLY by reconciliation — not deferred to a later render pass.
    expect(manager.getNode(el.id)?.textContent).toBe('original');
  });

  it('does not remount a dom-routed element that never had content', () => {
    const { manager, store } = setup();
    const el = htmlElement('never-had-content');
    store.add(el);
    manager.reconcileHtmlRouting(store, () => 'dom');
    expect(manager.getNode(el.id)).toBeUndefined();
  });

  it('removeDomNode still drops content (unchanged behaviour)', () => {
    const { manager } = setup();
    const el = htmlElement('embed');
    manager.storeHtmlContent(el.id, document.createElement('span'));
    manager.syncDomNode(el);
    manager.removeDomNode(el.id);
    expect(manager.hasContent(el.id)).toBe(false);
  });

  it('gives a contentless html node pointerEvents none, then restores on content arrival', () => {
    const { manager } = setup();
    const el = htmlElement('embed', { interactive: true });
    manager.syncDomNode(el);
    expect(manager.getNode(el.id)?.style.pointerEvents).toBe('none');
    manager.storeHtmlContent(el.id, document.createElement('span'));
    manager.syncDomNode(el);
    expect(manager.getNode(el.id)?.style.pointerEvents).toBe('auto');
  });

  it('remounts preserved content on the canvas -> dom leg alone', () => {
    // Mount the ordinary way first (direct syncDomNode, as the "reconcile detaches..." test
    // above does), so reconciliation's first pass is a no-op with respect to mounting. This
    // isolates evidence for the canvas -> dom remount branch specifically, independent of
    // whichever branch performs a routing='dom' element's very first mount.
    const { manager, store } = setup();
    const el = htmlElement('embed');
    store.add(el);
    const content = document.createElement('span');
    content.textContent = 'original';
    manager.storeHtmlContent(el.id, content);
    manager.syncDomNode(el);

    let routing: 'dom' | 'canvas' = 'dom';
    const reconcile = () => manager.reconcileHtmlRouting(store, () => routing);

    reconcile();
    expect(manager.getNode(el.id)?.textContent).toBe('original');

    routing = 'canvas';
    reconcile();
    expect(manager.getNode(el.id)).toBeUndefined();
    expect(manager.hasContent(el.id)).toBe(true);

    routing = 'dom';
    reconcile();
    // The canvas -> dom leg alone must remount the ORIGINAL content, synchronously.
    expect(manager.getNode(el.id)?.textContent).toBe('original');
  });

  it('preserves a host-owned node and its subtree across a canvas -> dom round trip', () => {
    // Content mounted by the host through ViewportOptions.onHtmlElementMount is never
    // recorded in htmlContent (the host appends straight into the node), so only the
    // host-owned marker can keep detach from destroying it.
    const { manager, store } = setup();
    const el = htmlElement('chart');
    store.add(el);
    manager.syncDomNode(el);
    const mounted = manager.getNode(el.id);
    expect(mounted).toBeDefined();
    const hostContent = document.createElement('canvas');
    hostContent.dataset['host'] = 'live-chart';
    mounted?.appendChild(hostContent);
    mounted?.setAttribute('data-initialized', 'true');
    manager.markHostOwnedContent(el.id);

    let routing: 'dom' | 'canvas' = 'canvas';
    const reconcile = () => manager.reconcileHtmlRouting(store, () => routing);

    reconcile();
    expect(manager.getNode(el.id)).toBeUndefined();

    routing = 'dom';
    reconcile();
    const remounted = manager.getNode(el.id);
    expect(remounted).toBe(mounted); // the ORIGINAL node, not a fresh empty one
    expect(remounted?.querySelector('[data-host="live-chart"]')).toBe(hostContent);
  });

  it('removeDomNode drops host-owned preservation (the element itself is gone)', () => {
    const { manager, store } = setup();
    const el = htmlElement('chart');
    store.add(el);
    manager.syncDomNode(el);
    manager.getNode(el.id)?.appendChild(document.createElement('canvas'));
    manager.markHostOwnedContent(el.id);
    manager.detachDomNode(el.id); // node is now preserved off-DOM
    manager.removeDomNode(el.id); // ...but the element itself is gone: drop it
    manager.reconcileHtmlRouting(store, () => 'dom');
    expect(manager.getNode(el.id)).toBeUndefined();
  });

  it('reconcile detaches canvas-routed ids and leaves dom-routed ones mounted', () => {
    const { manager, store } = setup();
    const canvasEl = htmlElement('rk-marker');
    const domEl = htmlElement('embed');
    store.add(canvasEl);
    store.add(domEl);
    manager.storeHtmlContent(domEl.id, document.createElement('span'));
    manager.syncDomNode(canvasEl);
    manager.syncDomNode(domEl);
    manager.reconcileHtmlRouting(store, (el) => (el.htmlType === 'rk-marker' ? 'canvas' : 'dom'));
    expect(manager.getNode(canvasEl.id)).toBeUndefined();
    expect(manager.getNode(domEl.id)).toBeDefined();
  });
});

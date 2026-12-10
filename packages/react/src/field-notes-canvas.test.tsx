import { describe, it, expect, expectTypeOf, vi, afterEach, type Mock } from 'vitest';
import { render, cleanup, act, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import {
  Component,
  createRef,
  useContext,
  useEffect,
  useRef,
  useState,
  StrictMode,
  type ReactNode,
} from 'react';
import {
  FieldNotesCanvas,
  type FieldNotesCanvasProps,
  type FieldNotesCanvasRef,
} from './field-notes-canvas';
import { ViewportContext } from './context';
import { useActiveTool } from './hooks/use-active-tool';
import {
  AutoSave,
  HandTool,
  MemoryAdapter,
  SelectTool,
  PencilTool,
  Viewport,
  createDefaultTools,
  createShape,
} from '@fieldnotes/core';
import type {
  ActivationOptions,
  CanvasState,
  ElementActivationEvent,
  ImportableCanvasState,
} from '@fieldnotes/core';

type OnReady = Mock<(viewport: Viewport) => void>;

/** The viewport handed to the `index`-th `onReady` call (negative counts from the end). */
function viewportAt(onReady: OnReady, index: number): Viewport {
  const call = onReady.mock.calls.at(index);
  if (!call) throw new Error(`onReady was not called (call index ${index})`);
  return call[0];
}

describe('FieldNotesCanvas', () => {
  afterEach(cleanup);

  it('does not accept dangerouslySetInnerHTML', () => {
    expectTypeOf<FieldNotesCanvasProps>().not.toHaveProperty('dangerouslySetInnerHTML');
  });

  it('renders a container div', () => {
    const { container } = render(<FieldNotesCanvas />);
    const div = container.firstElementChild as HTMLElement;
    expect(div).not.toBeNull();
    expect(div.tagName).toBe('DIV');
  });

  it('ref.viewport is set when a parent mount effect runs', () => {
    let seen: Viewport | null = null;
    function Parent() {
      const ref = useRef<FieldNotesCanvasRef>(null);
      useEffect(() => {
        seen = ref.current?.viewport ?? null;
      }, []);
      return <FieldNotesCanvas ref={ref} />;
    }
    render(<Parent />);
    expect(seen).toBeInstanceOf(Viewport);
  });

  it('ref.viewport is null after unmount', () => {
    const ref = createRef<FieldNotesCanvasRef>();
    const { unmount } = render(<FieldNotesCanvas ref={ref} />);
    const handle = ref.current;
    if (!handle) throw new Error('ref not mounted');
    unmount();
    expect(handle.viewport).toBeNull();
  });

  it('renders on the server without throwing', () => {
    expect(renderToString(<FieldNotesCanvas tool="select" />)).toContain('<div');
  });

  it('ref.autoSave reaches the autosave instance', () => {
    const configuredRef = createRef<FieldNotesCanvasRef>();
    render(
      <FieldNotesCanvas
        ref={configuredRef}
        autoSave={{ adapter: new MemoryAdapter(), key: 'k' }}
      />,
    );
    expect(configuredRef.current?.autoSave).toBeInstanceOf(AutoSave);

    const bareRef = createRef<FieldNotesCanvasRef>();
    render(<FieldNotesCanvas ref={bareRef} />);
    expect(bareRef.current?.autoSave).toBeNull();
  });

  it('shortcuts rebinds on mount and resets removed actions on change', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const { rerender } = render(
      <FieldNotesCanvas shortcuts={{ 'edit.undo': 'mod+u' }} onReady={onReady} />,
    );
    const viewport = viewportAt(onReady, 0);
    expect(viewport.shortcuts.getBindings()['edit.undo']).toEqual(['mod+u']);

    const fresh = new Viewport(document.createElement('div'));
    const defaultUndo = fresh.shortcuts.getBindings()['edit.undo'];
    fresh.destroy();

    rerender(<FieldNotesCanvas shortcuts={{ 'edit.redo': 'mod+r' }} onReady={onReady} />);
    expect(viewport.shortcuts.getBindings()['edit.undo']).toEqual(defaultUndo);
    expect(viewport.shortcuts.getBindings()['edit.redo']).toEqual(['mod+r']);
  });

  it('activation is set, replaced and disposed', () => {
    const original = Viewport.prototype.setActivation;
    const disposed: (ActivationOptions | null)[] = [];
    const spy = vi.spyOn(Viewport.prototype, 'setActivation').mockImplementation(function (
      this: Viewport,
      options,
    ) {
      const dispose = original.call(this, options);
      return () => {
        disposed.push(options);
        dispose();
      };
    });
    const single: ActivationOptions = { gesture: 'single' };
    const { rerender, unmount } = render(<FieldNotesCanvas activation={single} />);
    expect(spy).toHaveBeenCalledWith(single);

    rerender(<FieldNotesCanvas activation={null} />);
    expect(spy).toHaveBeenLastCalledWith(null);
    expect(disposed).toEqual([single]);

    unmount();
    expect(disposed).toEqual([single, null]);
    spy.mockRestore();
  });

  it('activation undefined keeps the current registration until unmount', () => {
    const original = Viewport.prototype.setActivation;
    const disposed: (ActivationOptions | null)[] = [];
    const spy = vi.spyOn(Viewport.prototype, 'setActivation').mockImplementation(function (
      this: Viewport,
      options,
    ) {
      const dispose = original.call(this, options);
      return () => {
        disposed.push(options);
        dispose();
      };
    });
    const single: ActivationOptions = { gesture: 'single' };
    const { rerender, unmount } = render(<FieldNotesCanvas activation={single} />);

    try {
      expect(spy).toHaveBeenCalledTimes(1);
      expect(disposed).toEqual([]);

      rerender(<FieldNotesCanvas activation={undefined} />);

      expect(spy).toHaveBeenCalledTimes(1);
      expect(disposed).toEqual([]);

      unmount();
      expect(disposed).toEqual([single]);
    } finally {
      spy.mockRestore();
    }
  });

  it('cleanup uses the returned disposer, not setActivation(null)', () => {
    const original = Viewport.prototype.setActivation;
    const dispose = vi.fn();
    const spy = vi.spyOn(Viewport.prototype, 'setActivation').mockImplementation(function (
      this: Viewport,
      options,
    ) {
      const realDispose = original.call(this, options);
      return () => {
        dispose();
        realDispose();
      };
    });
    const { unmount } = render(<FieldNotesCanvas activation={{ gesture: 'single' }} />);

    unmount();
    expect(dispose).toHaveBeenCalledOnce();
    expect(spy).not.toHaveBeenCalledWith(null);
    spy.mockRestore();
  });

  it('onElementActivate forwards events and reads the latest callback', () => {
    const original = Viewport.prototype.onElementActivate;
    let listener: ((event: ElementActivationEvent) => void) | undefined;
    const spy = vi.spyOn(Viewport.prototype, 'onElementActivate').mockImplementation(function (
      this: Viewport,
      next,
    ) {
      listener = next;
      return original.call(this, next);
    });
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<FieldNotesCanvas onElementActivate={first} />);
    rerender(<FieldNotesCanvas onElementActivate={second} />);

    if (!listener) throw new Error('activation listener was not installed');
    listener({
      element: createShape({ position: { x: 0, y: 0 }, size: { w: 1, h: 1 } }),
      world: { x: 0, y: 0 },
      pointerType: 'mouse',
      gesture: 'single',
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });

  it('creates a Viewport with canvas inside the container', () => {
    const { container } = render(<FieldNotesCanvas />);
    const div = container.firstElementChild as HTMLElement;
    expect(div.querySelector('canvas')).not.toBeNull();
  });

  it('provides Viewport via context', () => {
    let contextValue: unknown = 'not-set';
    function Consumer() {
      contextValue = useContext(ViewportContext);
      return null;
    }
    render(
      <FieldNotesCanvas>
        <Consumer />
      </FieldNotesCanvas>,
    );
    expect(contextValue).not.toBeNull();
    expect(contextValue).not.toBe('not-set');
  });

  it('registers tools passed as props', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    render(
      <FieldNotesCanvas
        tools={[new HandTool(), new SelectTool()]}
        defaultTool="select"
        onReady={onReady}
      />,
    );
    expect(onReady).toHaveBeenCalledTimes(1);
    const viewport = viewportAt(onReady, 0);
    expect(viewport.toolManager.toolNames).toContain('hand');
    expect(viewport.toolManager.toolNames).toContain('select');
  });

  it('cleans up Viewport on unmount', () => {
    const { container, unmount } = render(<FieldNotesCanvas />);
    const div = container.firstElementChild as HTMLElement;
    expect(div.querySelector('canvas')).not.toBeNull();
    unmount();
    expect(container.querySelector('canvas')).toBeNull();
  });

  it('applies className and style to container', () => {
    const { container } = render(
      <FieldNotesCanvas className="my-canvas" style={{ border: '1px solid red' }} />,
    );
    const div = container.firstElementChild as HTMLElement;
    expect(div.classList.contains('my-canvas')).toBe(true);
    expect(div.style.border).toBe('1px solid red');
  });

  it('rest props reach the root div', () => {
    const { getByTestId } = render(<FieldNotesCanvas data-testid="board" aria-label="Board" />);
    const board = getByTestId('board');
    expect(board.getAttribute('aria-label')).toBe('Board');
  });

  it('controlled tool prop wins over defaultTool at mount', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    render(
      <FieldNotesCanvas
        tools={[new HandTool(), new SelectTool()]}
        defaultTool="hand"
        tool="select"
        onReady={onReady}
      />,
    );
    const viewport = viewportAt(onReady, 0);
    expect(viewport.toolManager.activeTool?.name).toBe('select');
  });

  it('tool prop change switches the active tool', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const tools = [new HandTool(), new SelectTool()];
    const { rerender } = render(<FieldNotesCanvas tools={tools} tool="select" onReady={onReady} />);
    const viewport = viewportAt(onReady, 0);
    expect(viewport.toolManager.activeTool?.name).toBe('select');

    rerender(<FieldNotesCanvas tools={tools} tool="hand" onReady={onReady} />);
    expect(viewport.toolManager.activeTool?.name).toBe('hand');
  });

  it('registers new tools before adopting a controlled tool from the same render', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onToolChange = vi.fn();
    const select = new SelectTool();
    const pencil = new PencilTool();
    const { rerender } = render(
      <FieldNotesCanvas
        tools={[select]}
        tool="select"
        onReady={onReady}
        onToolChange={onToolChange}
      />,
    );
    const viewport = viewportAt(onReady, 0);

    rerender(
      <FieldNotesCanvas
        tools={[select, pencil]}
        tool="pencil"
        onReady={onReady}
        onToolChange={onToolChange}
      />,
    );

    expect(viewport.toolManager.toolNames).toContain('pencil');
    expect(viewport.toolManager.activeTool?.name).toBe('pencil');
    expect(onToolChange.mock.calls).toEqual([['pencil']]);
  });

  it('onToolChange fires when the tool switches imperatively', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onToolChange = vi.fn();
    render(
      <FieldNotesCanvas
        tools={[new HandTool(), new SelectTool()]}
        defaultTool="select"
        onToolChange={onToolChange}
        onReady={onReady}
      />,
    );
    const viewport = viewportAt(onReady, 0);
    act(() => {
      viewport.setTool('hand');
    });
    expect(onToolChange).toHaveBeenCalledWith('hand');
  });

  it('a keyboard switch the host does not adopt is reverted', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onToolChange = vi.fn();
    render(
      <FieldNotesCanvas
        tools={[new SelectTool(), new PencilTool()]}
        tool="select"
        onReady={onReady}
        onToolChange={onToolChange}
      />,
    );
    const viewport = viewportAt(onReady, 0);
    act(() => {
      viewport.setTool('pencil');
    });
    expect(viewport.toolManager.activeTool?.name).toBe('select');
    expect(onToolChange.mock.calls).toEqual([['pencil'], ['select']]);
  });

  it('a throwing controlled callback does not block active-tool updates or the revert', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const reportError = vi.fn<(error: unknown) => void>();
    const error = new Error('host bug');
    const seen: string[] = [];
    vi.stubGlobal('reportError', reportError);
    function Probe() {
      const [tool] = useActiveTool();
      useEffect(() => {
        seen.push(tool);
      }, [tool]);
      return null;
    }

    render(
      <FieldNotesCanvas
        tools={[new SelectTool(), new PencilTool()]}
        tool="select"
        onReady={onReady}
        onToolChange={() => {
          throw error;
        }}
      >
        <Probe />
      </FieldNotesCanvas>,
    );
    const viewport = viewportAt(onReady, 0);

    expect(() => {
      act(() => {
        viewport.setTool('pencil');
      });
    }).not.toThrow();
    expect(seen).toContain('pencil');
    expect(seen.at(-1)).toBe('select');
    expect(viewport.toolManager.activeTool?.name).toBe('select');
    expect(reportError).toHaveBeenCalledWith(error);
  });

  it('a switch the host adopts is kept', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onToolChange = vi.fn();
    function Host() {
      const [tool, setTool] = useState('select');
      return (
        <FieldNotesCanvas
          tools={[new SelectTool(), new PencilTool()]}
          tool={tool}
          onReady={onReady}
          onToolChange={(name) => {
            onToolChange(name);
            setTool(name);
          }}
        />
      );
    }
    render(<Host />);
    const viewport = viewportAt(onReady, 0);
    act(() => {
      viewport.setTool('pencil');
    });
    expect(viewport.toolManager.activeTool?.name).toBe('pencil');
    expect(onToolChange.mock.calls).toEqual([['pencil']]);
  });

  it('a switch from a child effect is adopted', async () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onToolChange = vi.fn();
    function Child() {
      const viewport = useContext(ViewportContext);
      useEffect(() => {
        viewport?.setTool('pencil');
      }, [viewport]);
      return null;
    }
    function Host() {
      const [tool, setTool] = useState('select');
      return (
        <FieldNotesCanvas
          tools={[new SelectTool(), new PencilTool()]}
          tool={tool}
          onReady={onReady}
          onToolChange={(name) => {
            onToolChange(name);
            setTool(name);
          }}
        >
          <Child />
        </FieldNotesCanvas>
      );
    }
    render(<Host />);
    const viewport = viewportAt(onReady, 0);
    await waitFor(() => {
      expect(viewport.toolManager.activeTool?.name).toBe('pencil');
    });
    expect(onToolChange.mock.calls).toEqual([['pencil']]);
  });

  it('a switch after a microtask is adopted', async () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onToolChange = vi.fn();
    function Host() {
      const [tool, setTool] = useState('select');
      return (
        <FieldNotesCanvas
          tools={[new SelectTool(), new PencilTool()]}
          tool={tool}
          onReady={onReady}
          onToolChange={(name) => {
            onToolChange(name);
            setTool(name);
          }}
        />
      );
    }
    render(<Host />);
    const viewport = viewportAt(onReady, 0);
    void Promise.resolve().then(() => viewport.setTool('pencil'));
    await waitFor(() => {
      expect(viewport.toolManager.activeTool?.name).toBe('pencil');
    });
    expect(onToolChange.mock.calls).toEqual([['pencil']]);
  });

  it('a switch made from a timer that the host adopts synchronously', async () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onToolChange = vi.fn();
    function Host() {
      const [tool, setTool] = useState('select');
      return (
        <FieldNotesCanvas
          tools={[new SelectTool(), new PencilTool()]}
          tool={tool}
          onReady={onReady}
          onToolChange={(name) => {
            onToolChange(name);
            setTool(name);
          }}
        />
      );
    }
    render(<Host />);
    const viewport = viewportAt(onReady, 0);
    setTimeout(() => viewport.setTool('pencil'), 0);
    await waitFor(() => {
      expect(viewport.toolManager.activeTool?.name).toBe('pencil');
    });
    expect(onToolChange.mock.calls).toEqual([['pencil']]);
  });

  it('controlled tool does not loop (set -> onChange -> same value)', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    let changeCount = 0;
    function Harness() {
      const [tool, setTool] = useState('select');
      return (
        <FieldNotesCanvas
          tools={[new HandTool(), new SelectTool()]}
          tool={tool}
          onToolChange={(name) => {
            changeCount++;
            setTool(name);
          }}
          onReady={onReady}
        />
      );
    }
    render(<Harness />);
    const viewport = viewportAt(onReady, 0);
    act(() => {
      viewport.setTool('hand');
    });
    expect(viewport.toolManager.activeTool?.name).toBe('hand');
    expect(changeCount).toBe(1);
  });

  it('snapToGrid prop is reactive', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const { rerender } = render(<FieldNotesCanvas snapToGrid onReady={onReady} />);
    const viewport = viewportAt(onReady, 0);
    expect(viewport.snapToGrid).toBe(true);

    rerender(<FieldNotesCanvas snapToGrid={false} onReady={onReady} />);
    expect(viewport.snapToGrid).toBe(false);
  });

  it('theme prop is reactive', () => {
    let themeAtReady: string | undefined;
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const { rerender } = render(
      <FieldNotesCanvas
        options={{ theme: 'light' }}
        theme="dark"
        onReady={(viewport) => {
          themeAtReady = viewport.getTheme().base;
          onReady(viewport);
        }}
      />,
    );
    const viewport = viewportAt(onReady, 0);
    expect(themeAtReady).toBe('dark');

    rerender(<FieldNotesCanvas options={{ theme: 'light' }} theme="light" onReady={onReady} />);
    expect(viewport.getTheme().base).toBe('light');
  });

  it('an absent theme leaves the viewport theme untouched', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const { rerender } = render(
      <FieldNotesCanvas options={{ theme: 'dark' }} snapToGrid onReady={onReady} />,
    );
    const viewport = viewportAt(onReady, 0);

    rerender(<FieldNotesCanvas options={{ theme: 'dark' }} snapToGrid={false} onReady={onReady} />);
    expect(viewport.getTheme().base).toBe('dark');
  });

  it('an equal theme object does not fire onThemeChange', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const { rerender } = render(<FieldNotesCanvas theme={{ base: 'dark' }} onReady={onReady} />);
    const viewport = viewportAt(onReady, 0);
    const onThemeChange = vi.fn();
    const dispose = viewport.onThemeChange(onThemeChange);

    rerender(<FieldNotesCanvas theme={{ base: 'dark' }} onReady={onReady} />);
    expect(onThemeChange).not.toHaveBeenCalled();
    dispose();
  });

  it('strings prop', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const first = { names: { frame: 'Rahmen' } };
    const { rerender } = render(<FieldNotesCanvas strings={first} onReady={onReady} />);
    const viewport = viewportAt(onReady, 0);
    expect(viewport.getStrings().names.frame).toBe('Rahmen');
    const setStrings = vi.spyOn(viewport, 'setStrings');

    const second = { names: { frame: 'Cadre' } };
    rerender(<FieldNotesCanvas strings={second} onReady={onReady} />);
    expect(viewport.getStrings().names.frame).toBe('Cadre');
    expect(setStrings).toHaveBeenCalledTimes(1);

    rerender(<FieldNotesCanvas strings={{ ...second }} onReady={onReady} />);
    rerender(<FieldNotesCanvas strings={undefined} onReady={onReady} />);
    expect(setStrings).toHaveBeenCalledTimes(1);
    expect(viewport.getStrings().names.frame).toBe('Cadre');
  });

  it('tools added after mount are registered', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const { rerender } = render(<FieldNotesCanvas tools={[new HandTool()]} onReady={onReady} />);
    const viewport = viewportAt(onReady, 0);
    expect(viewport.toolManager.toolNames).toEqual(['hand']);

    rerender(<FieldNotesCanvas tools={[new HandTool(), new PencilTool()]} onReady={onReady} />);
    expect(viewport.toolManager.toolNames).toContain('pencil');
  });

  it('tools removed from the array are unregistered', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const hand = new HandTool();
    const { rerender } = render(
      <FieldNotesCanvas tools={[hand, new PencilTool()]} onReady={onReady} />,
    );
    rerender(<FieldNotesCanvas tools={[hand]} onReady={onReady} />);
    expect(viewportAt(onReady, 0).toolManager.toolNames).toEqual(['hand']);
  });

  it('survives StrictMode double-mount with a usable viewport', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const { container } = render(
      <StrictMode>
        <FieldNotesCanvas tools={[new SelectTool()]} defaultTool="select" onReady={onReady} />
      </StrictMode>,
    );
    expect(container.querySelectorAll('canvas').length).toBe(1);
    const viewport = viewportAt(onReady, -1);
    expect(viewport.toolManager.activeTool?.name).toBe('select');
  });

  it('createDefaultTools() registers the bundle with select active', () => {
    const ref = createRef<FieldNotesCanvasRef>();
    render(<FieldNotesCanvas ref={ref} tools={createDefaultTools()} />);
    const viewport = ref.current?.viewport;
    if (!viewport) throw new Error('viewport not mounted');
    expect(viewport.toolManager.toolNames).toEqual([
      'hand',
      'select',
      'pencil',
      'eraser',
      'arrow',
      'note',
      'text',
      'shape',
      'frame',
    ]);
    expect(viewport.toolManager.activeTool?.name).toBe('select');
  });

  it('tools={[]} registers nothing and activates no tool', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    render(<FieldNotesCanvas tools={[]} onReady={onReady} />);
    const viewport = viewportAt(onReady, 0);
    expect(viewport.toolManager.toolNames).toEqual([]);
    expect(viewport.toolManager.activeTool).toBeNull();
  });

  it('a canvas with no tools has no tools', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    render(<FieldNotesCanvas onReady={onReady} />);
    const viewport = viewportAt(onReady, 0);
    expect(viewport.toolManager.toolNames).toEqual([]);
    expect(viewport.toolManager.activeTool).toBeNull();
  });

  it('createDefaultTools() registers the bundle even with options.tools set', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    render(
      <FieldNotesCanvas
        tools={createDefaultTools()}
        options={{ tools: [new HandTool()] }}
        onReady={onReady}
      />,
    );
    const viewport = viewportAt(onReady, 0);
    expect(viewport.toolManager.toolNames).toEqual([
      'hand',
      'select',
      'pencil',
      'eraser',
      'arrow',
      'note',
      'text',
      'shape',
      'frame',
    ]);
    expect(viewport.toolManager.activeTool?.name).toBe('select');
  });

  it('omitted tools register no defaults when onReady registered a tool', () => {
    const onReady = vi.fn((vp: Viewport) => {
      vp.toolManager.register(new HandTool());
    });
    render(<FieldNotesCanvas onReady={onReady} />);
    const viewport = viewportAt(onReady, 0);
    expect(viewport.toolManager.toolNames).toEqual(['hand']);
    expect(viewport.toolManager.activeTool).toBeNull();
  });

  it('omitted tools activate the tool prop after onReady registered it', () => {
    const onReady = vi.fn((vp: Viewport) => {
      vp.toolManager.register(new HandTool());
    });
    const warn = vi.spyOn(console, 'warn');
    render(<FieldNotesCanvas tool="hand" onReady={onReady} />);
    const viewport = viewportAt(onReady, 0);
    expect(viewport.toolManager.toolNames).toEqual(['hand']);
    expect(viewport.toolManager.activeTool?.name).toBe('hand');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('createDefaultTools() registers the bundle before onReady', () => {
    let namesAtReady: string[] = [];
    render(
      <FieldNotesCanvas
        tools={createDefaultTools()}
        onReady={(vp) => {
          namesAtReady = [...vp.toolManager.toolNames];
        }}
      />,
    );
    expect(namesAtReady).toEqual([
      'hand',
      'select',
      'pencil',
      'eraser',
      'arrow',
      'note',
      'text',
      'shape',
      'frame',
    ]);
  });

  it('omitted tools defer to options.tools instead of the default bundle', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    render(<FieldNotesCanvas options={{ tools: [new HandTool()] }} onReady={onReady} />);
    expect(viewportAt(onReady, 0).toolManager.toolNames).toEqual(['hand']);
  });

  it('defaultTool wins over select with the default bundle', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    render(
      <FieldNotesCanvas tools={createDefaultTools()} defaultTool="pencil" onReady={onReady} />,
    );
    expect(viewportAt(onReady, 0).toolManager.activeTool?.name).toBe('pencil');
  });
});

describe('FieldNotesCanvas initialData and onChange', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const saved = {
    version: 5,
    camera: { position: { x: 0, y: 0 }, zoom: 1 },
    elements: [
      {
        ...createShape({ position: { x: 10, y: 20 }, size: { w: 30, h: 40 }, index: 'a0' }),
        id: 's1',
      },
    ],
  } satisfies ImportableCanvasState;

  function addShape(viewport: Viewport, id: string) {
    viewport.store.add({
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 5, h: 5 } }),
      id,
      layerId: viewport.layerManager.activeLayerId,
    });
  }

  it('autoSave loads the saved board, mutes onChange and saves changes', async () => {
    vi.useFakeTimers();
    const adapter = new MemoryAdapter();
    await adapter.save('k', JSON.stringify(saved));
    const ref = createRef<FieldNotesCanvasRef>();
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onChange = vi.fn<(state: CanvasState) => void>();
    render(
      <FieldNotesCanvas
        ref={ref}
        autoSave={{ adapter, key: 'k', debounceMs: 50 }}
        onReady={onReady}
        onChange={onChange}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const viewport = viewportAt(onReady, 0);
    expect(viewport.store.count).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(onChange).not.toHaveBeenCalled();

    addShape(viewport, 'b');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect((await ref.current?.autoSave?.load())?.elements.map((element) => element.id)).toEqual([
      's1',
      'b',
    ]);
  });

  it.each([
    ['object', saved],
    ['JSON string', JSON.stringify(saved)],
  ])('loads initialData given as %s before onReady without calling onChange', (_, data) => {
    vi.useFakeTimers();
    const onChange = vi.fn<(state: CanvasState) => void>();
    let idsAtReady: string[] = [];
    render(
      <FieldNotesCanvas
        initialData={data}
        onChange={onChange}
        onReady={(vp) => {
          idsAtReady = vp.store.getAll().map((e) => e.id);
        }}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(idsAtReady).toEqual(['s1']);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('destroys the viewport and surfaces the error when initialData fails to load', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const destroy = vi.spyOn(Viewport.prototype, 'destroy');
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      render() {
        return this.state.failed ? <p>load failed</p> : this.props.children;
      }
    }
    const { getByText } = render(
      <Boundary>
        <FieldNotesCanvas initialData="{" />
      </Boundary>,
    );
    expect(getByText('load failed')).not.toBeNull();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('registering tools at mount does not fire onChange', () => {
    vi.useFakeTimers();
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onChange = vi.fn<(state: CanvasState) => void>();
    render(<FieldNotesCanvas tools={createDefaultTools()} onChange={onChange} onReady={onReady} />);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(viewportAt(onReady, 0).toolManager.activeTool?.name).toBe('select');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('destroys the viewport and surfaces the error when onReady throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const destroy = vi.spyOn(Viewport.prototype, 'destroy');
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      render() {
        return this.state.failed ? <p>ready failed</p> : this.props.children;
      }
    }
    const { getByText } = render(
      <Boundary>
        <FieldNotesCanvas
          onReady={() => {
            throw new Error('host setup failed');
          }}
        />
      </Boundary>,
    );
    expect(getByText('ready failed')).not.toBeNull();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('debounces rapid changes into one onChange with the exported state', () => {
    vi.useFakeTimers();
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onChange = vi.fn<(state: CanvasState) => void>();
    render(<FieldNotesCanvas onChange={onChange} onReady={onReady} />);
    const viewport = viewportAt(onReady, 0);
    addShape(viewport, 'a');
    act(() => {
      vi.advanceTimersByTime(100);
    });
    addShape(viewport, 'b');
    act(() => {
      vi.advanceTimersByTime(249);
    });
    expect(onChange).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    const state = onChange.mock.calls[0]?.[0];
    expect(state?.elements.map((e) => e.id)).toEqual(['a', 'b']);
    expect(state).toEqual(viewport.exportState());
  });

  it('changeDebounceMs={0} fires on the next timer, not synchronously', () => {
    vi.useFakeTimers();
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onChange = vi.fn<(state: CanvasState) => void>();
    render(<FieldNotesCanvas onChange={onChange} changeDebounceMs={0} onReady={onReady} />);
    addShape(viewportAt(onReady, 0), 'a');
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('flushes a pending change exactly once on unmount, before destroy', () => {
    vi.useFakeTimers();
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const destroy = vi.spyOn(Viewport.prototype, 'destroy');
    let destroysBeforeFlush = -1;
    const onChange = vi.fn<(state: CanvasState) => void>(() => {
      destroysBeforeFlush = destroy.mock.calls.length;
    });
    const { unmount } = render(<FieldNotesCanvas onChange={onChange} onReady={onReady} />);
    addShape(viewportAt(onReady, 0), 'a');
    unmount();
    vi.advanceTimersByTime(1000);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]?.[0].elements.map((e) => e.id)).toEqual(['a']);
    expect(destroysBeforeFlush).toBe(0);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('destroys the viewport and reports the error when the unmount flush throws', () => {
    vi.useFakeTimers();
    const reportError = vi.fn<(error: unknown) => void>();
    vi.stubGlobal('reportError', reportError);
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const destroy = vi.spyOn(Viewport.prototype, 'destroy');
    const quota = new Error('quota exceeded');
    const { unmount } = render(
      <FieldNotesCanvas
        onChange={() => {
          throw quota;
        }}
        onReady={onReady}
      />,
    );
    addShape(viewportAt(onReady, 0), 'a');
    expect(() => unmount()).not.toThrow();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(quota);
  });

  it('StrictMode fires onChange once per change and destroys each viewport once', () => {
    vi.useFakeTimers();
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const onChange = vi.fn<(state: CanvasState) => void>();
    const destroy = vi.spyOn(Viewport.prototype, 'destroy');
    const { unmount } = render(
      <StrictMode>
        <FieldNotesCanvas onChange={onChange} onReady={onReady} />
      </StrictMode>,
    );
    addShape(viewportAt(onReady, -1), 'a');
    vi.advanceTimersByTime(1000);
    expect(onChange).toHaveBeenCalledTimes(1);
    unmount();
    expect(onChange).toHaveBeenCalledTimes(1);
    const created = onReady.mock.calls.map(([vp]) => vp);
    expect(destroy.mock.contexts).toHaveLength(created.length);
    expect(new Set(destroy.mock.contexts)).toEqual(new Set(created));
  });

  it('uses a replaced onChange without duplicate calls', () => {
    vi.useFakeTimers();
    const onReady = vi.fn<(viewport: Viewport) => void>();
    const first = vi.fn<(state: CanvasState) => void>();
    const second = vi.fn<(state: CanvasState) => void>();
    const { rerender } = render(<FieldNotesCanvas onChange={first} onReady={onReady} />);
    rerender(<FieldNotesCanvas onChange={second} onReady={onReady} />);
    addShape(viewportAt(onReady, 0), 'a');
    vi.advanceTimersByTime(1000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

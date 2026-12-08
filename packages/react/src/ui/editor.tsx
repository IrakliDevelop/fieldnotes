import { useEffect, useRef } from 'react';
import { mountEditor } from '@fieldnotes/ui';
import type { EditorOptions, MountedEditor } from '@fieldnotes/ui';
import { useViewport } from '@fieldnotes/react';

/** Props for Editor; hoist `options`, since a new object re-renders the editor. */
export interface EditorProps {
  options?: EditorOptions;
}

/** Mounts the editor into its parent element; render it directly inside <FieldNotesCanvas>. */
export function Editor({ options }: EditorProps) {
  const viewport = useViewport();
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<MountedEditor | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const container = host.current?.parentElement;
    if (!container) return;
    const mounted = mountEditor(viewport, container, optionsRef.current);
    editor.current = mounted;
    return () => {
      mounted.destroy();
      editor.current = null;
    };
    // The editor lives as long as the viewport; options flow through update below.
  }, [viewport]);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    editor.current?.update(options);
  }, [options]);

  return <div ref={host} style={{ display: 'contents' }} />;
}

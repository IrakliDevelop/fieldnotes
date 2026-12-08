import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { createColorPicker } from '@fieldnotes/ui';
import type { ColorPickerOptions, UiPiece } from '@fieldnotes/ui';

/** Props for ColorPicker; hoist `options`, since a new object re-renders the picker. */
export interface ColorPickerProps {
  options: ColorPickerOptions;
  className?: string;
  style?: CSSProperties;
}

/** Mounts the @fieldnotes/ui colour picker. Works outside <FieldNotesCanvas>: it needs no viewport. */
export function ColorPicker({ options, className, style }: ColorPickerProps) {
  const host = useRef<HTMLDivElement>(null);
  const picker = useRef<UiPiece<ColorPickerOptions> | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const made = createColorPicker(optionsRef.current);
    host.current?.append(made.element);
    picker.current = made;
    return () => {
      made.destroy();
      picker.current = null;
    };
  }, []);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    picker.current?.update(options);
  }, [options]);

  return <div ref={host} className={className} style={style} />;
}

import type { CSSProperties } from 'react';
import { createThemeSwitch } from '@fieldnotes/ui';
import type { ThemeSwitchOptions } from '@fieldnotes/ui';
import { usePiece } from './use-piece';

/** Props for ThemeSwitch; hoist `options`, since a new object re-renders the piece. */
export interface ThemeSwitchProps {
  options?: ThemeSwitchOptions;
  className?: string;
  style?: CSSProperties;
}

/** Mounts the @fieldnotes/ui theme switch inside <FieldNotesCanvas>. */
export function ThemeSwitch({ options, className, style }: ThemeSwitchProps) {
  const host = usePiece(createThemeSwitch, options);
  return <div ref={host} className={className} style={style} />;
}

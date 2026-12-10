import { formatString } from '@fieldnotes/core';
import type { BoardStrings, StringEntry, StringValues } from '@fieldnotes/core';

/** The board `extra` keys vtt reads. */
export type VttStringKey = 'vtt.distance' | 'vtt.movementLeft' | 'vtt.placementHint';

/** The English vtt entries; a board's `extra` overrides any of them. */
export const DEFAULT_VTT_STRINGS: Readonly<Record<VttStringKey, StringEntry>> = {
  'vtt.distance': '{feet} ft',
  'vtt.movementLeft': '{distance} · {left} left',
  'vtt.placementHint': 'Click where to appear',
};

/** Internal: the board's `extra` entry or the default, filled. */
export function vttString(
  strings: Pick<BoardStrings, 'extra'> | undefined,
  key: VttStringKey,
  values: StringValues,
): string {
  return formatString(strings?.extra[key] ?? DEFAULT_VTT_STRINGS[key], values);
}

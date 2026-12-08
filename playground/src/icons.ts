/*
 * Icon path data adapted from Lucide (https://lucide.dev).
 *
 * ISC License
 *
 * Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT).
 * All other copyright (c) for Lucide are held by Lucide Contributors 2022.
 *
 * Permission to use, copy, modify, and/or distribute this software for any purpose with or without
 * fee is hereby granted, provided that the above copyright notice and this permission notice appear
 * in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
 * SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE
 * AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
 * NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE
 * OF THIS SOFTWARE.
 */
import { createIcon, registerIcons } from '@fieldnotes/ui';

const SQUARE = 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z';
const RING = 'M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20';
const TRAY = 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4';
const PAGE = 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z M14 2v4a2 2 0 0 0 2 2h4';

// Only the glyphs @fieldnotes/ui does not ship.
const PATHS: Readonly<Record<string, string>> = {
  menu: 'M4 6h16 M4 12h16 M4 18h16',
  users:
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 3a4 4 0 1 0 0 8a4 4 0 1 0 0-8 M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
  link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71 M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  copy: 'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2',
  download: `${TRAY} M7 10l5 5 5-5 M12 15V3`,
  upload: `${TRAY} M17 8l-5-5-5 5 M12 3v12`,
  file: PAGE,
  refresh: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8 M3 3v5h5',
  circle: RING,
  cone: 'M12 21L3 6a15 15 0 0 1 18 0z',
  square: SQUARE,
  grid: `${SQUARE} M3 9h18 M3 15h18 M9 3v18 M15 3v18`,
  insert: `${SQUARE} M8 12h8 M12 8v8`,
  checklist: 'M3 17l2 2 4-4 M3 7l2 2 4-4 M13 6h8 M13 12h8 M13 18h8',
  counter: 'M4 9h16 M4 15h16 M10 3L8 21 M16 3l-2 18',
  chart: 'M3 3v16a2 2 0 0 0 2 2h16 M18 17V9 M13 17V5 M8 17v-3',
  'text-card': `${PAGE} M10 9H8 M16 13H8 M16 17H8`,
  token: `${RING} M12 7a3 3 0 1 0 0 6a3 3 0 1 0 0-6 M7 20.66V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.66`,
  x: 'M18 6L6 18 M6 6l12 12',
};

/** Registers the playground's own glyphs; call once at start. */
export function registerPlaygroundIcons(): void {
  registerIcons(PATHS);
}

/** A glyph element; throws for an id nobody registered. */
export function icon(id: string): SVGSVGElement {
  const svg = createIcon(id);
  if (!svg) throw new Error(`No icon "${id}"`);
  return svg;
}

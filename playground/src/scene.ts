import type { Viewport } from '@fieldnotes/core';
import type { ToolbarItem } from '@fieldnotes/ui';

export type SceneId = 'whiteboard' | 'tabletop' | 'embeds';

export type StyleControl =
  | 'stroke-color'
  | 'fill-color'
  | 'stroke-width'
  | 'opacity'
  | 'font-size'
  | 'arrow-style'
  | 'arrange';

export interface StyleSpec {
  /** Controls for the active tool; for 'select', the shell derives them from the selection. */
  controlsFor(toolName: string): readonly StyleControl[];
  /** Optional scene-owned section rendered under the generic controls (grid, fog). */
  extraSection?(toolName: string): HTMLElement | null;
}

export interface Peer {
  readonly id: string;
  readonly name: string;
  readonly color: string;
}

export interface Room {
  readonly id: string;
  /** 'host' started the room in this tab (sessionStorage flag); 'guest' joined via link. */
  readonly role: 'host' | 'guest';
  /** Present only on the in-memory room returned by createRoom; URL-restored rooms omit it. */
  readonly ownsInitialBoard?: true;
}

export interface Shell {
  toast(message: string): void;
  setPeers(peers: readonly Peer[]): void;
  /** Re-reads tools/styles after a scene changes them (e.g. GM vs player). */
  refresh(): void;
}

export interface SceneContext {
  readonly stage: HTMLElement;
  readonly shell: Shell;
  readonly room: Room | null;
}

export interface SceneInstance {
  readonly viewport: Viewport;
  readonly toolbar: readonly ToolbarItem[];
  /** Digit or letter per tool name, put first in that tool's bindings. */
  readonly keys: Readonly<Record<string, string>>;
  readonly styles: StyleSpec;
  /** Replaces the board with the scene's sample and fits the view. */
  loadSample(): void;
  dispose(): void;
}

export interface Scene {
  readonly id: SceneId;
  readonly label: string;
  mount(ctx: SceneContext): SceneInstance;
}

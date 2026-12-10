import type { Size } from '../core/types';
import type { Tool, ToolContext, PointerState } from './types';
import { createNote, DEFAULT_NOTE_FONT_SIZE } from '../elements/element-factory';
import type { ElementStyle } from '../elements/element-style';
import { readToolStyle, toToolOptions } from './tool-style';
import type { ToolStyleMap } from './tool-style';
import { DEFAULT_BOARD_STRINGS } from '../canvas/board-strings';

export interface NoteToolOptions {
  backgroundColor?: string;
  textColor?: string;
  size?: Size;
  fontSize?: number;
}

const NOTE_STYLE: ToolStyleMap = {
  color: 'textColor',
  fillColor: 'backgroundColor',
  fontSize: 'fontSize',
};

export class NoteTool implements Tool {
  readonly name = 'note';
  readonly label = DEFAULT_BOARD_STRINGS.tools.note;
  readonly icon = 'note';
  private backgroundColor: string;
  private textColor: string;
  private size: Size;
  private fontSize: number;
  private optionListeners = new Set<() => void>();

  constructor(options: NoteToolOptions = {}) {
    this.backgroundColor = options.backgroundColor ?? '#ffeb3b';
    this.textColor = options.textColor ?? '#000000';
    this.size = options.size ?? { w: 200, h: 100 };
    this.fontSize = options.fontSize ?? DEFAULT_NOTE_FONT_SIZE;
  }

  getOptions(): NoteToolOptions {
    return {
      backgroundColor: this.backgroundColor,
      textColor: this.textColor,
      size: { ...this.size },
      fontSize: this.fontSize,
    };
  }

  onOptionsChange(listener: () => void): () => void {
    this.optionListeners.add(listener);
    return () => this.optionListeners.delete(listener);
  }

  setOptions(options: NoteToolOptions): void {
    if (options.backgroundColor !== undefined) this.backgroundColor = options.backgroundColor;
    if (options.textColor !== undefined) this.textColor = options.textColor;
    if (options.size !== undefined) this.size = options.size;
    if (options.fontSize !== undefined) this.fontSize = options.fontSize;
    this.notifyOptionsChange();
  }

  getStyle(): Partial<ElementStyle> {
    return readToolStyle(this.getOptions(), NOTE_STYLE);
  }

  setStyle(patch: Partial<ElementStyle>): void {
    const options = toToolOptions(patch, NOTE_STYLE);
    if (Object.keys(options).length > 0) this.setOptions(options);
  }

  private notifyOptionsChange(): void {
    for (const listener of this.optionListeners) listener();
  }

  onPointerDown(_state: PointerState, _ctx: ToolContext): void {
    // Note is placed on pointer up
  }

  onPointerMove(_state: PointerState, _ctx: ToolContext): void {
    // No drag behavior for note placement
  }

  onPointerUp(state: PointerState, ctx: ToolContext): void {
    let world = ctx.camera.screenToWorld({ x: state.x, y: state.y });
    const cs = ctx.constraintService;
    if (cs?.isActive) world = cs.constrainPoint(world);
    const note = createNote({
      position: world,
      size: { ...this.size },
      backgroundColor: this.backgroundColor,
      textColor: this.textColor,
      fontSize: this.fontSize,
      layerId: ctx.activeLayerId ?? '',
    });
    ctx.store.add(note);
    ctx.requestRender();

    ctx.switchTool?.('select');
    ctx.editElement?.(note.id);
  }

  /** Placement happens on pointer up; a cancelled gesture must not place anything. */
  onPointerCancel(_state: PointerState, _ctx: ToolContext): void {
    // Intentionally empty: without this, ToolManager falls back to onPointerUp.
  }
}

import {
  Component,
  ElementRef,
  afterNextRender,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import {
  createColorPicker,
  createFormatPanel,
  createLayersPanel,
  createLibraryPanel,
  createThemeSwitch,
  createToolbar,
  createZoomBar,
  mountEditor,
} from '@fieldnotes/ui';
import type {
  ColorPickerOptions,
  EditorOptions,
  FormatPanelOptions,
  LayersPanelOptions,
  LibraryPanelOptions,
  ThemeSwitchOptions,
  ToolbarOptions,
  ZoomBarOptions,
} from '@fieldnotes/ui';
import { injectViewport } from '@fieldnotes/angular';
import { mountPiece, trackPiece } from './piece';

/** Mounts the @fieldnotes/ui toolbar inside <fn-canvas>; a new `options` object updates it. */
@Component({ selector: 'fn-toolbar', template: '', styles: ':host { display: block; }' })
export class Toolbar {
  readonly options = input<ToolbarOptions>();

  constructor() {
    mountPiece(createToolbar, this.options);
  }
}

/** Mounts the @fieldnotes/ui zoom bar inside <fn-canvas>. */
@Component({ selector: 'fn-zoom-bar', template: '', styles: ':host { display: block; }' })
export class ZoomBar {
  readonly options = input<ZoomBarOptions>();

  constructor() {
    mountPiece(createZoomBar, this.options);
  }
}

/** Mounts the @fieldnotes/ui theme switch inside <fn-canvas>. */
@Component({ selector: 'fn-theme-switch', template: '', styles: ':host { display: block; }' })
export class ThemeSwitch {
  readonly options = input<ThemeSwitchOptions>();

  constructor() {
    mountPiece(createThemeSwitch, this.options);
  }
}

/** Mounts the @fieldnotes/ui format panel inside <fn-canvas>. */
@Component({ selector: 'fn-format-panel', template: '', styles: ':host { display: block; }' })
export class FormatPanel {
  readonly options = input<FormatPanelOptions>();

  constructor() {
    mountPiece(createFormatPanel, this.options);
  }
}

/** Mounts the @fieldnotes/ui layers panel inside <fn-canvas>. */
@Component({ selector: 'fn-layers-panel', template: '', styles: ':host { display: block; }' })
export class LayersPanel {
  readonly options = input<LayersPanelOptions>();

  constructor() {
    mountPiece(createLayersPanel, this.options);
  }
}

/** Mounts the @fieldnotes/ui library panel inside <fn-canvas>. */
@Component({ selector: 'fn-library-panel', template: '', styles: ':host { display: block; }' })
export class LibraryPanel {
  readonly options = input.required<LibraryPanelOptions>();

  constructor() {
    // mountPiece's create takes optional options; this piece requires them. Untracked, so a new
    // options value updates the panel instead of recreating it.
    mountPiece((viewport) => createLibraryPanel(viewport, untracked(this.options)), this.options);
  }
}

/** Mounts the @fieldnotes/ui colour picker. Works outside <fn-canvas>: it needs no viewport. */
@Component({ selector: 'fn-color-picker', template: '', styles: ':host { display: block; }' })
export class ColorPicker {
  readonly options = input.required<ColorPickerOptions>();

  constructor() {
    const host: HTMLElement = inject(ElementRef).nativeElement;
    // Browser only: afterNextRender never runs on the server.
    const rendered = signal(false);
    afterNextRender(() => rendered.set(true));
    trackPiece((initial) => {
      if (!rendered()) return null;
      const picker = createColorPicker(initial);
      host.append(picker.element);
      return picker;
    }, this.options);
  }
}

/** Mounts the editor into <fn-canvas>; place it directly inside. Host style: display: contents. */
@Component({ selector: 'fn-editor', template: '', styles: ':host { display: contents; }' })
export class Editor {
  readonly options = input<EditorOptions>();

  constructor() {
    const host: HTMLElement = inject(ElementRef).nativeElement;
    const viewport = injectViewport();
    trackPiece((initial) => {
      const vp = viewport();
      // Projected content sits beside the board's container, so the parent is fn-canvas.
      const container = host.parentElement;
      if (!vp || !container) return null;
      return mountEditor(vp, container, initial);
    }, this.options);
  }
}

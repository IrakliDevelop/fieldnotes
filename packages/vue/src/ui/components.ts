import { defineComponent, h, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';
import type { PropType } from 'vue';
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
  MountedEditor,
  ThemeSwitchOptions,
  ToolbarOptions,
  UiPiece,
  ZoomBarOptions,
} from '@fieldnotes/ui';
import { useViewport } from '@fieldnotes/vue';
import { usePiece } from './use-piece';

/** Mounts the @fieldnotes/ui toolbar inside <FieldNotesCanvas>; hoist `options`, a new object updates it. */
export const Toolbar = defineComponent({
  name: 'Toolbar',
  props: { options: Object as PropType<ToolbarOptions> },
  setup(props) {
    const host = usePiece(createToolbar, () => props.options);
    return () => h('div', { ref: host });
  },
});

/** Mounts the @fieldnotes/ui zoom bar inside <FieldNotesCanvas>. */
export const ZoomBar = defineComponent({
  name: 'ZoomBar',
  props: { options: Object as PropType<ZoomBarOptions> },
  setup(props) {
    const host = usePiece(createZoomBar, () => props.options);
    return () => h('div', { ref: host });
  },
});

/** Mounts the @fieldnotes/ui theme switch inside <FieldNotesCanvas>. */
export const ThemeSwitch = defineComponent({
  name: 'ThemeSwitch',
  props: { options: Object as PropType<ThemeSwitchOptions> },
  setup(props) {
    const host = usePiece(createThemeSwitch, () => props.options);
    return () => h('div', { ref: host });
  },
});

/** Mounts the @fieldnotes/ui format panel inside <FieldNotesCanvas>. */
export const FormatPanel = defineComponent({
  name: 'FormatPanel',
  props: { options: Object as PropType<FormatPanelOptions> },
  setup(props) {
    const host = usePiece(createFormatPanel, () => props.options);
    return () => h('div', { ref: host });
  },
});

/** Mounts the @fieldnotes/ui layers panel inside <FieldNotesCanvas>. */
export const LayersPanel = defineComponent({
  name: 'LayersPanel',
  props: { options: Object as PropType<LayersPanelOptions> },
  setup(props) {
    const host = usePiece(createLayersPanel, () => props.options);
    return () => h('div', { ref: host });
  },
});

/** Mounts the @fieldnotes/ui library panel inside <FieldNotesCanvas>. */
export const LibraryPanel = defineComponent({
  name: 'LibraryPanel',
  props: { options: { type: Object as PropType<LibraryPanelOptions>, required: true } },
  setup(props) {
    // usePiece's create takes optional options; this piece requires them.
    const host = usePiece(
      (viewport) => createLibraryPanel(viewport, props.options),
      () => props.options,
    );
    return () => h('div', { ref: host });
  },
});

/** Mounts the @fieldnotes/ui colour picker. Works outside <FieldNotesCanvas>: it needs no viewport. */
export const ColorPicker = defineComponent({
  name: 'ColorPicker',
  props: { options: { type: Object as PropType<ColorPickerOptions>, required: true } },
  setup(props) {
    const host = shallowRef<HTMLDivElement | null>(null);
    let picker: UiPiece<ColorPickerOptions> | undefined;
    onMounted(() => {
      picker = createColorPicker(props.options);
      host.value?.append(picker.element);
    });
    watch(
      () => props.options,
      (next) => picker?.update(next),
    );
    onBeforeUnmount(() => picker?.destroy());
    return () => h('div', { ref: host });
  },
});

/** Mounts the editor into its parent element; render it directly inside <FieldNotesCanvas>. */
export const Editor = defineComponent({
  name: 'Editor',
  props: { options: Object as PropType<EditorOptions> },
  setup(props) {
    const viewport = useViewport();
    const host = shallowRef<HTMLDivElement | null>(null);
    let editor: MountedEditor | undefined;
    onMounted(() => {
      const container = host.value?.parentElement;
      if (!container) return;
      editor = mountEditor(viewport, container, props.options);
    });
    watch(
      () => props.options,
      (next) => editor?.update(next),
    );
    onBeforeUnmount(() => editor?.destroy());
    return () => h('div', { ref: host, style: 'display: contents' });
  },
});

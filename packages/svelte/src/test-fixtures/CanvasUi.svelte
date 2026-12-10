<script lang="ts">
  import { SelectTool } from '@fieldnotes/core';
  import type { EditorOptions, LibraryPanelOptions, ToolbarOptions } from '@fieldnotes/ui';
  import { FieldNotesCanvas } from '../index.js';
  import {
    Editor,
    FormatPanel,
    LayersPanel,
    LibraryPanel,
    ThemeSwitch,
    Toolbar,
    ZoomBar,
  } from '../ui/index.js';

  type Piece =
    | 'toolbar'
    | 'zoomBar'
    | 'themeSwitch'
    | 'formatPanel'
    | 'layersPanel'
    | 'libraryPanel'
    | 'editor';
  const {
    pieces,
    options,
    editor,
    library,
  }: {
    pieces: Piece[];
    options?: ToolbarOptions;
    editor?: EditorOptions;
    library?: LibraryPanelOptions;
  } = $props();
  const tools = [new SelectTool()];
</script>

<FieldNotesCanvas {tools}>
  {#if pieces.includes('toolbar')}<Toolbar {options} class="host" />{/if}
  {#if pieces.includes('zoomBar')}<ZoomBar class="host" />{/if}
  {#if pieces.includes('themeSwitch')}<ThemeSwitch class="host" />{/if}
  {#if pieces.includes('formatPanel')}<FormatPanel class="host" />{/if}
  {#if pieces.includes('layersPanel')}<LayersPanel class="host" />{/if}
  {#if pieces.includes('libraryPanel') && library}<LibraryPanel
      options={library}
      class="host"
    />{/if}
  {#if pieces.includes('editor')}<Editor options={editor} />{/if}
</FieldNotesCanvas>

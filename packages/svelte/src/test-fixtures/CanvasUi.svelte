<script lang="ts">
  import { SelectTool } from '@fieldnotes/core';
  import type { EditorOptions, ToolbarOptions } from '@fieldnotes/ui';
  import { FieldNotesCanvas } from '../index.js';
  import {
    Editor,
    FormatPanel,
    LayersPanel,
    ThemeSwitch,
    Toolbar,
    ZoomBar,
  } from '../ui/index.js';

  type Piece = 'toolbar' | 'zoomBar' | 'themeSwitch' | 'formatPanel' | 'layersPanel' | 'editor';
  const {
    pieces,
    options,
    editor,
  }: { pieces: Piece[]; options?: ToolbarOptions; editor?: EditorOptions } = $props();
  const tools = [new SelectTool()];
</script>

<FieldNotesCanvas {tools}>
  {#if pieces.includes('toolbar')}<Toolbar {options} class="host" />{/if}
  {#if pieces.includes('zoomBar')}<ZoomBar class="host" />{/if}
  {#if pieces.includes('themeSwitch')}<ThemeSwitch class="host" />{/if}
  {#if pieces.includes('formatPanel')}<FormatPanel class="host" />{/if}
  {#if pieces.includes('layersPanel')}<LayersPanel class="host" />{/if}
  {#if pieces.includes('editor')}<Editor options={editor} />{/if}
</FieldNotesCanvas>

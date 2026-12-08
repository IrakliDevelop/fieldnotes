<script module lang="ts">
  import type { EditorOptions } from '@fieldnotes/ui';

  /** Props for {@link Editor}. */
  export interface EditorProps {
    /** Hoist it: a new object updates the editor. */
    options?: EditorOptions;
  }
</script>

<!--
  @component
  Mounts the editor into its parent element; render it directly inside `<FieldNotesCanvas>`.
-->
<script lang="ts">
  import { mountEditor } from '@fieldnotes/ui';
  import { useViewport } from '../context.js';
  import { mountPiece } from './piece.svelte.js';

  const { options }: EditorProps = $props();
  const viewport = useViewport();
  let host = $state<HTMLDivElement | null>(null);
  mountPiece(
    () => host?.parentElement ?? null,
    (initial, container) => mountEditor(viewport, container, initial),
    () => options,
  );
</script>

<div bind:this={host} style="display: contents"></div>

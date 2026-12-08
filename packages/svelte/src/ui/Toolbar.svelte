<script module lang="ts">
  import type { ToolbarOptions } from '@fieldnotes/ui';

  /** Props for {@link Toolbar}. */
  export interface ToolbarProps {
    /** Hoist it: a new object updates the toolbar. */
    options?: ToolbarOptions;
    class?: string;
    style?: string;
  }
</script>

<!--
  @component
  Mounts the @fieldnotes/ui toolbar inside `<FieldNotesCanvas>`.
-->
<script lang="ts">
  import { createToolbar } from '@fieldnotes/ui';
  import { useViewport } from '../context.js';
  import { mountPiece } from './piece.svelte.js';

  const { options, class: className, style }: ToolbarProps = $props();
  const viewport = useViewport();
  let host = $state<HTMLDivElement | null>(null);
  mountPiece(
    () => host,
    (initial) => createToolbar(viewport, initial),
    () => options,
  );
</script>

<div bind:this={host} class={className} {style}></div>

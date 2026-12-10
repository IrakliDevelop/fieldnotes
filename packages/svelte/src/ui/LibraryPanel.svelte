<script module lang="ts">
  import type { LibraryPanelOptions } from '@fieldnotes/ui';

  /** Props for {@link LibraryPanel}. */
  export interface LibraryPanelProps {
    /** Hoist it: a new object updates the library panel. */
    options: LibraryPanelOptions;
    class?: string;
    style?: string;
  }
</script>

<!--
  @component
  Mounts the @fieldnotes/ui library panel inside `<FieldNotesCanvas>`.
-->
<script lang="ts">
  import { createLibraryPanel } from '@fieldnotes/ui';
  import { useViewport } from '../context.js';
  import { mountPiece } from './piece.svelte.js';

  const { options, class: className, style }: LibraryPanelProps = $props();
  const viewport = useViewport();
  let host = $state<HTMLDivElement | null>(null);
  mountPiece(
    () => host,
    (initial) => createLibraryPanel(viewport, initial),
    () => options,
  );
</script>

<div bind:this={host} class={className} {style}></div>

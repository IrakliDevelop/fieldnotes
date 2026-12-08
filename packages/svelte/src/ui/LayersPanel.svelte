<script module lang="ts">
  import type { LayersPanelOptions } from '@fieldnotes/ui';

  /** Props for {@link LayersPanel}. */
  export interface LayersPanelProps {
    /** Hoist it: a new object updates the layers panel. */
    options?: LayersPanelOptions;
    class?: string;
    style?: string;
  }
</script>

<!--
  @component
  Mounts the @fieldnotes/ui layers panel inside `<FieldNotesCanvas>`.
-->
<script lang="ts">
  import { createLayersPanel } from '@fieldnotes/ui';
  import { useViewport } from '../context.js';
  import { mountPiece } from './piece.svelte.js';

  const { options, class: className, style }: LayersPanelProps = $props();
  const viewport = useViewport();
  let host = $state<HTMLDivElement | null>(null);
  mountPiece(
    () => host,
    (initial) => createLayersPanel(viewport, initial),
    () => options,
  );
</script>

<div bind:this={host} class={className} {style}></div>

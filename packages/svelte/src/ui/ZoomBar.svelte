<script module lang="ts">
  import type { ZoomBarOptions } from '@fieldnotes/ui';

  /** Props for {@link ZoomBar}. */
  export interface ZoomBarProps {
    /** Hoist it: a new object updates the zoom bar. */
    options?: ZoomBarOptions;
    class?: string;
    style?: string;
  }
</script>

<!--
  @component
  Mounts the @fieldnotes/ui zoom bar inside `<FieldNotesCanvas>`.
-->
<script lang="ts">
  import { createZoomBar } from '@fieldnotes/ui';
  import { useViewport } from '../context.js';
  import { mountPiece } from './piece.svelte.js';

  const { options, class: className, style }: ZoomBarProps = $props();
  const viewport = useViewport();
  let host = $state<HTMLDivElement | null>(null);
  mountPiece(
    () => host,
    (initial) => createZoomBar(viewport, initial),
    () => options,
  );
</script>

<div bind:this={host} class={className} {style}></div>

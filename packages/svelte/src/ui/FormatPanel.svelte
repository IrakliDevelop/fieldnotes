<script module lang="ts">
  import type { FormatPanelOptions } from '@fieldnotes/ui';

  /** Props for {@link FormatPanel}. */
  export interface FormatPanelProps {
    /** Hoist it: a new object updates the format panel. */
    options?: FormatPanelOptions;
    class?: string;
    style?: string;
  }
</script>

<!--
  @component
  Mounts the @fieldnotes/ui format panel inside `<FieldNotesCanvas>`.
-->
<script lang="ts">
  import { createFormatPanel } from '@fieldnotes/ui';
  import { useViewport } from '../context.js';
  import { mountPiece } from './piece.svelte.js';

  const { options, class: className, style }: FormatPanelProps = $props();
  const viewport = useViewport();
  let host = $state<HTMLDivElement | null>(null);
  mountPiece(
    () => host,
    (initial) => createFormatPanel(viewport, initial),
    () => options,
  );
</script>

<div bind:this={host} class={className} {style}></div>

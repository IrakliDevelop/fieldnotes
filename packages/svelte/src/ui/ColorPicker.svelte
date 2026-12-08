<script module lang="ts">
  import type { ColorPickerOptions } from '@fieldnotes/ui';

  /** Props for {@link ColorPicker}. */
  export interface ColorPickerProps {
    /** Hoist it: a new object updates the picker. */
    options: ColorPickerOptions;
    class?: string;
    style?: string;
  }
</script>

<!--
  @component
  Mounts the @fieldnotes/ui colour picker. Works outside `<FieldNotesCanvas>`: it needs no viewport.
-->
<script lang="ts">
  import { createColorPicker } from '@fieldnotes/ui';
  import { mountPiece } from './piece.svelte.js';

  const { options, class: className, style }: ColorPickerProps = $props();
  let host = $state<HTMLDivElement | null>(null);
  mountPiece(
    () => host,
    createColorPicker,
    () => options,
  );
</script>

<div bind:this={host} class={className} {style}></div>

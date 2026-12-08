<script module lang="ts">
  import type { ThemeSwitchOptions } from '@fieldnotes/ui';

  /** Props for {@link ThemeSwitch}. */
  export interface ThemeSwitchProps {
    /** Hoist it: a new object updates the theme switch. */
    options?: ThemeSwitchOptions;
    class?: string;
    style?: string;
  }
</script>

<!--
  @component
  Mounts the @fieldnotes/ui theme switch inside `<FieldNotesCanvas>`.
-->
<script lang="ts">
  import { createThemeSwitch } from '@fieldnotes/ui';
  import { useViewport } from '../context.js';
  import { mountPiece } from './piece.svelte.js';

  const { options, class: className, style }: ThemeSwitchProps = $props();
  const viewport = useViewport();
  let host = $state<HTMLDivElement | null>(null);
  mountPiece(
    () => host,
    (initial) => createThemeSwitch(viewport, initial),
    () => options,
  );
</script>

<div bind:this={host} class={className} {style}></div>

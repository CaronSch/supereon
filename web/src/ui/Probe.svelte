<script lang="ts">
  import { celsius } from "./format";
  import { BIOME_NAMES } from "./labels";
  import type { Session } from "./session.svelte";

  let { session }: { session: Session } = $props();

  /** What lies under the pointer; the metrics make it follow the running world. */
  const under = $derived.by(() => {
    const cell = session.hovered;
    const frame = session.metrics && session.frame;
    if (cell === null || !frame || cell >= frame.biome.length) return null;
    const richness = frame.richness[cell];
    const life = richness === 0 ? "no life" : richness === 1 ? "1 population" : `${richness} populations`;
    return `${BIOME_NAMES[frame.biome[cell] as keyof typeof BIOME_NAMES]}, ${celsius(frame.temperature[cell])}, ${life}`;
  });
</script>

{#if under}<p>{under}</p>{/if}

<style>
  p {
    position: fixed;
    bottom: calc(var(--dock) + var(--gap));
    left: 50%;
    transform: translateX(-50%);
    padding: 3px 10px;
    border-radius: 4px;
    background: var(--panel);
    font-size: 12px;
    white-space: nowrap;
    pointer-events: none;
  }
</style>

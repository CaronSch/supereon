<script lang="ts">
  import { legend } from "../render/planet/colours";
  import type { Overlay } from "../render/types";
  import { digits } from "./format";
  import { BIOME_NAMES } from "./labels";
  import type { Session } from "./session.svelte";

  let { session }: { session: Session } = $props();

  const OVERLAYS: { id: Overlay; name: string }[] = [
    { id: "biomes", name: "Biomes" },
    { id: "species", name: "Species" },
    { id: "biomass", name: "Biomass" },
    { id: "diversity", name: "Diversity" },
    { id: "temperature", name: "Temperature" },
    { id: "precipitation", name: "Rain" },
    { id: "elevation", name: "Elevation" },
    { id: "range", name: "Range" },
  ];

  const key = $derived(session.world && legend(session.overlay, session.world));
</script>

<section class="panel" aria-label="Map colours">
  <div class="choices" role="group" aria-label="Colour the globe by">
    {#each OVERLAYS as option (option.id)}
      <button
        aria-pressed={session.overlay === option.id}
        disabled={option.id === "range" && session.watched === null}
        title={option.id === "range" && session.watched === null ? "Pick a species first" : undefined}
        onclick={() => (session.overlay = option.id)}>{option.name}</button
      >
    {/each}
  </div>
  {#if key?.kind === "ramp"}
    <div>
      <p class="muted">{key.label}{key.unit ? `, ${key.unit}` : ""}</p>
      <div class="ramp" style:background={key.gradient}></div>
      <div class="ends">
        <span>{digits(key.min)}</span>
        {#if key.scale === "log"}<span class="muted">log scale</span>{/if}
        <span>{digits(key.max)}</span>
      </div>
    </div>
  {:else if key}
    <ul>
      {#each key.swatches as { biome, colour } (biome)}
        <li><span class="swatch" style:background={colour}></span>{BIOME_NAMES[biome]}</li>
      {:else}
        <li class="muted">{key.label}</li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  section {
    display: grid;
    gap: 9px;
    flex: none;
  }

  .choices {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px;
  }

  .choices button {
    padding: 3px 8px;
    text-align: left;
  }

  .ramp {
    height: 9px;
    margin: 5px 0 3px;
    border-radius: 2px;
  }

  .ends {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
  }

  ul {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1px 8px;
    font-size: 12px;
  }

  li {
    display: flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
  }

  li:only-child {
    grid-column: 1 / -1;
  }
</style>

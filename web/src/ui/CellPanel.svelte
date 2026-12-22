<script lang="ts">
  import { scaleLabel } from "../render/ecosystem/view";
  import type { CellDetail } from "../sim/protocol";
  import { celsius, count, density, digits, mass, percent, place } from "./format";
  import { BIOME_NAMES, ENERGY_COLOURS, energyName, MEDIUM_PHRASES } from "./labels";
  import type { Session } from "./session.svelte";

  let { session, cell }: { session: Session; cell: CellDetail } = $props();

  let asteroidOpen = $state(false);
  /** log10 of the diameter in km. */
  let size = $state(1);

  const diameter = $derived(Number((10 ** size).toPrecision(2)));
  const oxidant = $derived(session.metrics?.gases[0].name ?? "oxidant");
  const total = $derived(cell.populations.reduce((sum, population) => sum + population.biomass, 0));

  function drop(): void {
    session.dropAsteroid(cell.cell, diameter);
    asteroidOpen = false;
  }
</script>

<section class="panel" aria-label="Selected cell">
  <div class="panel-head">
    <div>
      <h2>{BIOME_NAMES[cell.biome]}</h2>
      <p class="muted">{place(cell.latitude, cell.longitude)}, cell {count(cell.cell)}</p>
    </div>
    {#if !session.ecosystem}
      <button class="close" aria-label="Close" onclick={() => session.select(null)}>×</button>
    {/if}
  </div>

  <dl class="stats">
    <div><dt>Temperature</dt><dd>{celsius(cell.temperature)}</dd></div>
    <div><dt>Rain</dt><dd>{digits(cell.precipitation)} m/yr</dd></div>
    <div><dt>Light</dt><dd>{cell.light.toFixed(1)} × Earth</dd></div>
    <div><dt>{cell.elevation < 0 ? "Depth" : "Height"}</dt><dd>{count(Math.abs(cell.elevation))} m</dd></div>
  </dl>

  {#if session.ecosystem}
    <p class="muted">{scaleLabel(cell)}</p>
    <button class="primary" onclick={() => session.leaveEcosystem()}>Back to the globe</button>
  {:else}
    <div class="actions">
      <button class="primary" disabled={session.status.seeking !== null} onclick={() => session.enterEcosystem(cell.cell)}>Look closer</button>
      <button aria-expanded={asteroidOpen} onclick={() => (asteroidOpen = !asteroidOpen)}>Asteroid</button>
    </div>
    {#if asteroidOpen}
      <div class="asteroid">
        <label>
          <span class="muted">Diameter</span>
          <input type="range" min="0" max="2" step="0.05" bind:value={size} aria-valuetext="{diameter} km" />
          <span class="diameter">{diameter} km</span>
        </label>
        <button onclick={drop} disabled={session.status.seeking !== null}>Drop it here</button>
        {#if !session.status.playing}<p class="muted">It lands when time moves on.</p>{/if}
      </div>
    {/if}
  {/if}

  <h3>
    {#if cell.populations.length === 0}Nothing lives here{:else if cell.populations.length === 1}1 population{:else}{cell.populations
        .length} populations{/if}
  </h3>
  <ul class="scroll">
    {#each cell.populations as population (population.species)}
      <li>
        <button
          class="bare population"
          aria-pressed={session.watched === population.species}
          onclick={() => session.toggleWatch(population.species)}
          title="Show where this species lives"
        >
          <span class="name"><span class="taxon">{session.nameOf(population.species)}</span></span>
          <span class="muted">{density(population.density)}</span>
          <span class="about muted">
            <span class="swatch" style:background={ENERGY_COLOURS[population.energy]}></span>
            {energyName(population.energy, oxidant)}, {MEDIUM_PHRASES[population.medium]}
          </span>
          <span class="muted">{mass(population.traits.logMass)}, {celsius(population.traits.tempOptimum)}</span>
          <span class="share" style:width="{(100 * population.biomass) / (total || 1)}%"></span>
        </button>
      </li>
    {/each}
  </ul>
</section>

<style>
  section {
    display: flex;
    flex-direction: column;
    gap: 10px;
    /* Room for a few populations when the species panel is open too. */
    min-height: min(320px, 55%);
  }

  .actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }

  .asteroid {
    display: grid;
    gap: 8px;
    padding: 10px;
    border: 1px solid var(--line);
    border-radius: 5px;
  }

  .asteroid label {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .asteroid input {
    flex: 1;
    min-width: 0;
  }

  .diameter {
    min-width: 50px;
    text-align: right;
  }

  ul {
    min-height: 60px;
    margin: 0 -14px -12px;
  }

  .population {
    position: relative;
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 0 10px;
    width: 100%;
    padding: 5px 14px 6px;
    border-top: 1px solid var(--line);
    border-radius: 0;
  }

  .population:hover:not(:disabled) {
    background: var(--raised);
  }

  .population[aria-pressed="true"],
  .population[aria-pressed="true"]:hover {
    background: rgb(255 179 92 / 0.14);
    color: inherit;
  }

  .population:focus-visible {
    outline-offset: -2px;
  }

  .about {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Share of the cell's biomass. */
  .share {
    position: absolute;
    left: 0;
    bottom: 0;
    height: 2px;
    background: rgb(255 255 255 / 0.3);
  }
</style>

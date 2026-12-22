<script lang="ts">
  import { carbon, celsius, count, percent, pressure, sentence } from "./format";
  import { ENERGIES, ENERGY_COLOURS, energyName } from "./labels";
  import type { Session } from "./session.svelte";

  let { session, onNewWorld }: { session: Session; onNewWorld: () => void } = $props();

  const metrics = $derived(session.metrics);
  const world = $derived(session.world);
</script>

<section class="panel scroll" aria-label="World">
  <div class="panel-head">
    <div>
      <h2>{world?.preset.name ?? "Making the world"}</h2>
      {#if world}<p class="muted">Seed {world.seed}, {count(world.cellCount)} cells</p>{/if}
    </div>
    <button onclick={onNewWorld}>New world</button>
  </div>

  {#if metrics}
    <dl class="stats">
      {#each metrics.gases as gas (gas.name)}
        <div><dt>{gas.name}</dt><dd>{pressure(gas.bar)}</dd></div>
      {/each}
    </dl>
    <dl class="stats">
      <div><dt>Temperature</dt><dd>{celsius(metrics.meanTemperature)}</dd></div>
      <div><dt>Ice</dt><dd>{percent(metrics.iceFraction)}</dd></div>
      <div>
        <dt>Living species</dt>
        <dd>{count(metrics.livingSpecies)} <span class="muted">of {count(metrics.totalSpecies)}</span></dd>
      </div>
    </dl>

    <div>
      <dl class="facts">
        <dt>Biomass</dt>
        <dd>{carbon(metrics.biomass)}</dd>
      </dl>
      <div class="split" aria-hidden="true">
        {#each ENERGIES as energy (energy)}
          <span style:width="{(100 * metrics.biomassByEnergy[energy]) / (metrics.biomass || 1)}%" style:background={ENERGY_COLOURS[energy]}></span>
        {/each}
      </div>
      <dl class="facts">
        {#each ENERGIES as energy (energy)}
          {#if metrics.biomassByEnergy[energy] > 0}
            <dt class="source">
              <span class="swatch" style:background={ENERGY_COLOURS[energy]}></span>{energyName(energy, metrics.gases[0].name)}
            </dt>
            <dd>{percent(metrics.biomassByEnergy[energy] / metrics.biomass)}</dd>
          {/if}
        {/each}
      </dl>
    </div>

    <div>
      <h3>Transitions reached</h3>
      <p>{metrics.transitions.length ? sentence(metrics.transitions.join(", ")) : "None yet"}</p>
    </div>
  {/if}
</section>

<style>
  section {
    display: grid;
    gap: 11px;
    align-content: start;
  }

  .split {
    display: flex;
    height: 6px;
    margin: 6px 0;
    border-radius: 3px;
    overflow: hidden;
    background: var(--raised);
  }

  .source {
    display: flex;
    align-items: center;
    gap: 7px;
  }
</style>

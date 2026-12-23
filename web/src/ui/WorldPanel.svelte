<script lang="ts">
  import type { Cause } from "../sim/protocol";
  import { carbon, celsius, count, percent, pressure, sentence } from "./format";
  import { CAUSES, ENERGIES, ENERGY_COLOURS, energyName } from "./labels";
  import type { Session } from "./session.svelte";

  let { session, onNewWorld }: { session: Session; onNewWorld: () => void } = $props();

  const TOP_CAUSES = 4;

  const metrics = $derived(session.metrics);
  const world = $derived(session.world);
  const extinctions = $derived(metrics?.extinctions.reduce((sum, n) => sum + n, 0) ?? 0);
  const causes = $derived(
    (metrics?.extinctions ?? [])
      .map((n, cause) => ({ n, name: CAUSES[cause as Cause].name }))
      .filter(({ n }) => n > 0)
      .sort((a, b) => b.n - a.n)
      .slice(0, TOP_CAUSES),
  );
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

    {#if extinctions > 0}
      <div>
        <h3>Why species died out</h3>
        <dl class="facts">
          {#each causes as cause (cause.name)}
            <dt>{cause.name}</dt>
            <dd>{percent(cause.n / extinctions)}</dd>
          {/each}
        </dl>
      </div>
    {/if}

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

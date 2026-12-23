<script lang="ts">
  import type { SpeciesRecord } from "../sim/protocol";
  import { carbon, celsius, count, mass, percent, years } from "./format";
  import { ENERGY_COLOURS, energyName, hueColour, MEDIUM_PHRASES } from "./labels";
  import type { Session } from "./session.svelte";

  let { session, record }: { session: Session; record: SpeciesRecord } = $props();

  const ANCESTORS = 3;

  const oxidant = $derived(session.metrics?.gases[0].name ?? "oxidant");
  const ancestors = $derived.by(() => {
    const line: SpeciesRecord[] = [];
    let at = session.species.get(record.parent);
    while (at && line.length < ANCESTORS) {
      line.push(at);
      at = session.species.get(at.parent);
    }
    return line;
  });
  const descendants = $derived.by(() => {
    let children = 0;
    for (const other of session.species.values()) if (other.parent === record.id) children++;
    return children;
  });
  const fate = $derived(session.fateOf(record));
  const lifetime = $derived((record.diedYear ?? session.metrics?.year ?? record.bornYear) - record.bornYear);
</script>

<section class="panel scroll" aria-label="Watched species">
  <div class="panel-head">
    <div>
      <h2 class="taxon">
        <span class="swatch" style:background={hueColour(record.traits.hue)}></span>
        {session.nameOf(record.id)}
      </h2>
      <p class="source">
        <span class="swatch" style:background={ENERGY_COLOURS[record.energy]}></span>
        {energyName(record.energy, oxidant)}, {MEDIUM_PHRASES[record.medium]}
      </p>
      <p class="muted">
        {#if record.diedYear === null}Alive, {years(lifetime)} old{:else}Died out at {years(record.diedYear)} after {years(lifetime)}{/if}
      </p>
      {#if fate}<p>{fate}</p>{/if}
    </div>
    <button class="close" aria-label="Stop watching" onclick={() => session.watch(null)}>×</button>
  </div>

  <dl class="stats">
    <div><dt>Body mass</dt><dd>{mass(record.traits.logMass)}</dd></div>
    <div><dt>Best at</dt><dd>{celsius(record.traits.tempOptimum)} <span class="muted">± {record.traits.tempTolerance.toFixed(1)}</span></dd></div>
    <div>
      <dt>Range</dt>
      <dd>{count(record.cells)} cells <span class="muted">({percent(record.cells / (session.world?.cellCount ?? 1))})</span></dd>
    </div>
  </dl>
  <dl class="facts">
    <dt>Biomass</dt>
    <dd>{carbon(record.biomass)}</dd>
    <dt>Peak biomass</dt>
    <dd>{carbon(record.peakBiomass)}</dd>
    <dt>Daughter species</dt>
    <dd>{count(descendants)}</dd>
  </dl>

  <div>
    <h3>Descends from</h3>
    <ol>
      {#each ancestors as ancestor (ancestor.id)}
        <li>
          <button class="bare taxon ancestor" onclick={() => session.watch(ancestor.id)}>{session.nameOf(ancestor.id)}</button>
          <span class="muted">{years(ancestor.bornYear)}</span>
        </li>
      {:else}
        <li>{record.parent === 0 ? "One of the first species" : "An ancestor too old to be on record"}</li>
      {/each}
    </ol>
  </div>
</section>

<style>
  section {
    display: grid;
    gap: 10px;
    min-height: 120px;
  }

  .source {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  li {
    display: flex;
    justify-content: space-between;
    gap: 10px;
  }

  .ancestor:hover {
    background: none;
    text-decoration: underline;
  }
</style>

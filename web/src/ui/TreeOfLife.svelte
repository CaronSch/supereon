<script lang="ts">
  import { onMount } from "svelte";
  import type { SpeciesRecord } from "../sim/protocol";
  import { axisTicks, prepare, TRACK_LEFT, TRACK_RIGHT, type YearRange } from "./canvas";
  import { celsius, mass, years } from "./format";
  import { CAUSES, ENERGIES, ENERGY_COLOURS, energyName, hueColour, MEDIA, MEDIUM_COLOURS, MEDIUM_NAMES, MEDIUM_PHRASES } from "./labels";
  import type { Session } from "./session.svelte";
  import { layoutTree } from "./treeLayout";

  let { session, hoverYear = $bindable() }: { session: Session; hoverYear: number | null } = $props();

  type Trait = "energy" | "medium" | "mass" | "temperature" | "hue" | "cause";
  const TRAITS: { id: Trait; name: string }[] = [
    { id: "energy", name: "Energy" },
    { id: "medium", name: "Medium" },
    { id: "mass", name: "Body mass" },
    { id: "temperature", name: "Temperature" },
    { id: "hue", name: "Colour" },
    { id: "cause", name: "Cause of extinction" },
  ];
  const MASS_STOPS = ["#4c5fb8", "#3f9fae", "#7cc27a", "#f0d560"];
  const TEMPERATURE_STOPS = ["#5a8fe0", "#b9c8d8", "#f0b45e", "#df5b43"];
  const ALIVE_COLOUR = "#6b757e";
  const TOP = 84;
  const BOTTOM = 24;

  let canvas: HTMLCanvasElement;
  let width = $state(0);
  let height = $state(0);
  let trait = $state<Trait>("energy");
  /** Visible years and lanes; null shows everything and follows the clock. */
  let window = $state.raw<{ years: YearRange; lane: number; lanes: number } | null>(null);
  let hovered = $state.raw<{ record: SpeciesRecord; x: number; y: number } | null>(null);
  const record = $derived(hovered?.record);
  const fate = $derived(record ? session.fateOf(record) : null);
  let dragging = false;
  let moved = 0;

  const tree = $derived(layoutTree(session.species));
  const oxidant = $derived(session.metrics?.gases[0].name ?? "oxidant");
  const present = $derived(session.metrics?.year ?? 0);
  /** The ones in this tree. */
  const causes = $derived([...new Set(tree.lanes.flatMap(({ cause }) => cause ?? []))].sort((a, b) => a - b).map((cause) => CAUSES[cause]));
  const shown = $derived(window ?? { years: session.range, lane: -0.5, lanes: Math.max(tree.lanes.length, 12) });
  const trackWidth = $derived(Math.max(1, width - TRACK_LEFT - TRACK_RIGHT));
  const trackHeight = $derived(Math.max(1, height - TOP - BOTTOM));
  const laneHeight = $derived(trackHeight / shown.lanes);

  const x = (year: number): number => TRACK_LEFT + ((year - shown.years.from) / (shown.years.to - shown.years.from)) * trackWidth;
  const y = (lane: number): number => TOP + (lane - shown.lane) * laneHeight;

  const spans = $derived.by(() => {
    let massLow = Infinity;
    let massHigh = -Infinity;
    let warmLow = Infinity;
    let warmHigh = -Infinity;
    let peak = 0;
    for (const { traits, peakBiomass } of tree.lanes) {
      massLow = Math.min(massLow, traits.logMass);
      massHigh = Math.max(massHigh, traits.logMass);
      warmLow = Math.min(warmLow, traits.tempOptimum);
      warmHigh = Math.max(warmHigh, traits.tempOptimum);
      peak = Math.max(peak, peakBiomass);
    }
    return { massLow, massHigh, warmLow, warmHigh, peak };
  });

  /** A ramp of 32 ready-made colours, so that thousands of lines need no string building. */
  function ramp(stops: string[]): string[] {
    const context = new OffscreenCanvas(32, 1).getContext("2d")!;
    const gradient = context.createLinearGradient(0, 0, 32, 0);
    stops.forEach((stop, i) => gradient.addColorStop(i / (stops.length - 1), stop));
    context.fillStyle = gradient;
    context.fillRect(0, 0, 32, 1);
    const { data } = context.getImageData(0, 0, 32, 1);
    return Array.from({ length: 32 }, (_, i) => `rgb(${data[4 * i]} ${data[4 * i + 1]} ${data[4 * i + 2]})`);
  }
  const massRamp = ramp(MASS_STOPS);
  const temperatureRamp = ramp(TEMPERATURE_STOPS);
  const hueRamp = Array.from({ length: 32 }, (_, i) => hueColour(i / 32));

  function step(value: number, low: number, high: number): number {
    return high > low ? Math.min(31, Math.floor((32 * (value - low)) / (high - low))) : 16;
  }

  function colour(record: SpeciesRecord): string {
    switch (trait) {
      case "energy":
        return ENERGY_COLOURS[record.energy];
      case "medium":
        return MEDIUM_COLOURS[record.medium];
      case "mass":
        return massRamp[step(record.traits.logMass, spans.massLow, spans.massHigh)];
      case "temperature":
        return temperatureRamp[step(record.traits.tempOptimum, spans.warmLow, spans.warmHigh)];
      case "hue":
        return hueRamp[step(record.traits.hue, 0, 1)];
      case "cause":
        return record.cause === null ? ALIVE_COLOUR : CAUSES[record.cause].colour;
    }
  }

  function draw(): void {
    const context = prepare(canvas, width, height);
    const right = TRACK_LEFT + trackWidth;
    context.font = "11px system-ui, sans-serif";
    context.textBaseline = "middle";
    context.textAlign = "center";
    context.fillStyle = "#a3a9ae";
    for (const { year, label } of axisTicks(shown.years, trackWidth / 130)) {
      const at = x(year);
      context.globalAlpha = 0.25;
      context.fillRect(at, TOP, 0.5, trackHeight);
      context.globalAlpha = 1;
      if (at > TRACK_LEFT + 20 && at < right - 20) context.fillText(label, at, height - BOTTOM / 2);
    }

    context.save();
    context.beginPath();
    context.rect(TRACK_LEFT, TOP - 6, trackWidth + 1, trackHeight + 12);
    context.clip();

    const { lanes, laneOf } = tree;
    const maxWidth = Math.min(7, Math.max(laneHeight * 0.8, 0.8));
    const { from, to } = shown.years;

    // Branches first and in one path: they are all the same faint line.
    context.beginPath();
    for (let lane = 0; lane < lanes.length; lane++) {
      const record = lanes[lane];
      const parent = laneOf.get(record.parent);
      if (parent === undefined || record.bornYear < from || record.bornYear > to) continue;
      const start = y(lane);
      const end = y(parent);
      if (Math.max(start, end) < TOP || Math.min(start, end) > TOP + trackHeight) continue;
      const at = x(record.bornYear);
      context.moveTo(at, start);
      context.lineTo(at, end);
    }
    context.strokeStyle = "rgb(233 230 221 / 0.28)";
    context.lineWidth = Math.min(1, Math.max(0.4, laneHeight / 6));
    context.stroke();

    const first = Math.max(0, Math.floor(shown.lane) - 1);
    const last = Math.min(lanes.length, Math.ceil(shown.lane + shown.lanes) + 1);
    // What matters more goes on top, as lanes can be thinner than a pixel.
    const livingOnTop = trait !== "cause";
    for (const living of [!livingOnTop, livingOnTop]) {
      context.globalAlpha = living === livingOnTop ? 1 : 0.6;
      for (let lane = first; lane < last; lane++) {
        const record = lanes[lane];
        if ((record.diedYear === null) !== living) continue;
        const end = record.diedYear ?? present;
        if (end < from || record.bornYear > to) continue;
        const share = spans.peak > 0 ? Math.sqrt(record.peakBiomass / spans.peak) : 0;
        context.strokeStyle = colour(record);
        context.lineWidth = Math.max(0.9, share * maxWidth);
        const at = y(lane);
        const start = x(Math.max(record.bornYear, from));
        context.beginPath();
        context.moveTo(start, at);
        context.lineTo(Math.max(x(Math.min(end, to)), start + 1), at);
        context.stroke();
      }
    }
    context.globalAlpha = 1;

    if (laneHeight >= 15) {
      context.font = "italic 11px system-ui, sans-serif";
      context.textAlign = "left";
      context.fillStyle = "#e9e6dd";
      for (let lane = first; lane < last; lane++) {
        const record = lanes[lane];
        if ((record.diedYear ?? present) < from || record.bornYear > to) continue;
        context.fillText(session.nameOf(record.id), Math.max(x(record.bornYear), TRACK_LEFT) + 5, y(lane) - 7);
      }
    }

    for (const [id, alpha] of [[session.watched, 1], [hovered?.record.id ?? null, 0.7]] as const) {
      const lane = id === null ? undefined : laneOf.get(id);
      if (lane === undefined) continue;
      const record = lanes[lane];
      context.globalAlpha = alpha;
      context.strokeStyle = "#ffffff";
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(x(Math.max(record.bornYear, from)), y(lane));
      context.lineTo(x(Math.min(record.diedYear ?? present, to)), y(lane));
      context.stroke();
      context.beginPath();
      context.arc(x(record.bornYear), y(lane), 3.5, 0, 2 * Math.PI);
      context.fillStyle = "#ffffff";
      context.fill();
    }

    context.fillStyle = "#ffb35c";
    for (const [year, alpha] of [[present, 1], [hoverYear, 0.4]] as const) {
      if (year === null) continue;
      context.globalAlpha = alpha;
      context.fillRect(x(year) - 0.75, TOP - 6, 1.5, trackHeight + 12);
    }
    context.restore();
  }

  $effect(draw);

  onMount(() => {
    void session.loadSpecies();
    const observer = new ResizeObserver(([entry]) => {
      width = entry.contentRect.width;
      height = entry.contentRect.height;
    });
    observer.observe(canvas);
    canvas.focus();
    return () => {
      observer.disconnect();
      hoverYear = null;
    };
  });

  /** Moves and scales the visible part, keeping the point under (px, py) in place. */
  function change(px: number, py: number, timeScale: number, laneScale: number, dx = 0, dy = 0): void {
    const { from, to } = shown.years;
    const latest = session.range.to;
    const span = Math.min(Math.max((to - from) * timeScale, 20_000), latest);
    const shareX = (px - TRACK_LEFT) / trackWidth;
    const start = from + shareX * (to - from - span) - (dx / trackWidth) * span;
    const clampedStart = Math.min(Math.max(start, 0), latest - span);
    const total = Math.max(tree.lanes.length, 12);
    const lanes = Math.min(Math.max(shown.lanes * laneScale, 6), total);
    const shareY = (py - TOP) / trackHeight;
    const lane = shown.lane + shareY * (shown.lanes - lanes) - (dy / trackHeight) * lanes;
    window = {
      years: { from: clampedStart, to: clampedStart + span },
      lane: Math.min(Math.max(lane, -0.5), total - lanes - 0.5),
      lanes,
    };
  }

  function speciesAt(px: number, py: number): SpeciesRecord | null {
    const year = shown.years.from + ((px - TRACK_LEFT) / trackWidth) * (shown.years.to - shown.years.from);
    const slack = (4 / trackWidth) * (shown.years.to - shown.years.from);
    const centre = shown.lane + (py - TOP) / laneHeight;
    const reach = Math.max(0.5, 6 / laneHeight);
    let best: SpeciesRecord | null = null;
    let distance = Infinity;
    for (let lane = Math.max(0, Math.ceil(centre - reach)); lane <= Math.min(tree.lanes.length - 1, centre + reach); lane++) {
      const record = tree.lanes[lane];
      if (year < record.bornYear - slack || year > (record.diedYear ?? present) + slack) continue;
      const away = Math.abs(lane - centre);
      if (away < distance) {
        distance = away;
        best = record;
      }
    }
    return best;
  }

  function wheel(event: WheelEvent): void {
    event.preventDefault();
    const scale = Math.exp(Math.min(Math.max(event.deltaY || event.deltaX, -80), 80) * 0.004);
    // Lanes are far more crowded than years, so they grow faster.
    change(event.offsetX, event.offsetY, Math.sqrt(scale), scale);
    point(event);
  }

  function down(event: PointerEvent): void {
    if (event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    dragging = true;
    moved = 0;
  }

  function move(event: PointerEvent): void {
    if (dragging) {
      moved += Math.abs(event.movementX) + Math.abs(event.movementY);
      if (moved > 4) {
        hovered = null;
        change(0, 0, 1, 1, event.movementX, event.movementY);
        return;
      }
    }
    point(event);
  }

  function point(event: MouseEvent): void {
    const inside = event.offsetX >= TRACK_LEFT && event.offsetX <= TRACK_LEFT + trackWidth;
    hoverYear = inside ? shown.years.from + ((event.offsetX - TRACK_LEFT) / trackWidth) * (shown.years.to - shown.years.from) : null;
    const record = speciesAt(event.offsetX, event.offsetY);
    hovered = record && { record, x: event.offsetX, y: event.offsetY };
  }

  function up(event: PointerEvent): void {
    if (dragging && moved <= 4) session.watch(speciesAt(event.offsetX, event.offsetY)?.id ?? null);
    dragging = false;
  }

  function key(event: KeyboardEvent): void {
    const middleX = TRACK_LEFT + trackWidth / 2;
    const middleY = TOP + trackHeight / 2;
    if (event.key === "ArrowLeft") change(0, 0, 1, 1, 60, 0);
    else if (event.key === "ArrowRight") change(0, 0, 1, 1, -60, 0);
    else if (event.key === "ArrowUp") change(0, 0, 1, 1, 0, 60);
    else if (event.key === "ArrowDown") change(0, 0, 1, 1, 0, -60);
    else if (event.key === "+" || event.key === "=") change(middleX, middleY, 0.8, 0.8);
    else if (event.key === "-") change(middleX, middleY, 1.25, 1.25);
    else if (event.key === "0") window = null;
    else return;
    event.preventDefault();
  }
</script>

<section aria-label="Tree of life">
  <header>
    <h2>Tree of life</h2>
    <div class="traits" role="group" aria-label="Colour by">
      <span class="muted">Colour by</span>
      {#each TRAITS as option (option.id)}
        <button aria-pressed={trait === option.id} onclick={() => (trait = option.id)}>{option.name}</button>
      {/each}
    </div>
    <div class="key">
      {#if trait === "energy"}
        {#each ENERGIES as energy (energy)}
          <span><span class="swatch" style:background={ENERGY_COLOURS[energy]}></span> {energyName(energy, oxidant)}</span>
        {/each}
      {:else if trait === "medium"}
        {#each MEDIA as medium (medium)}
          <span><span class="swatch" style:background={MEDIUM_COLOURS[medium]}></span> {MEDIUM_NAMES[medium]}</span>
        {/each}
      {:else if trait === "mass" && tree.lanes.length}
        {mass(spans.massLow)} <span class="bar" style:background="linear-gradient(90deg, {MASS_STOPS})"></span> {mass(spans.massHigh)}
      {:else if trait === "temperature" && tree.lanes.length}
        {celsius(spans.warmLow)} <span class="bar" style:background="linear-gradient(90deg, {TEMPERATURE_STOPS})"></span>
        {celsius(spans.warmHigh)}
      {:else if trait === "hue"}
        <span class="muted">Each species in its own body colour</span>
      {:else if trait === "cause"}
        <span><span class="swatch" style:background={ALIVE_COLOUR}></span> Alive</span>
        {#each causes as cause (cause.name)}
          <span><span class="swatch" style:background={cause.colour}></span> {cause.name}</span>
        {/each}
      {/if}
    </div>
    <button disabled={window === null} onclick={() => (window = null)} title="Show everything (0)">Show all</button>
    <button onclick={() => session.showTree(false)}>Back to the globe</button>
  </header>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions, a11y_no_interactive_element_to_noninteractive_role -->
  <canvas
    bind:this={canvas}
    tabindex="0"
    role="application"
    aria-label="Family tree of {tree.lanes.length} species. Arrow keys move, plus and minus zoom, 0 shows everything."
    onwheel={wheel}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={() => (dragging = false)}
    onpointerleave={() => {
      hovered = null;
      hoverYear = null;
    }}
    onkeydown={key}
  ></canvas>
  {#if hovered && record}
    <div
      class="tip panel"
      style:left="{Math.min(hovered.x + 14, width - (fate ? 350 : 250))}px"
      style:top="{hovered.y > height - 130 ? hovered.y - (fate ? 120 : 100) : hovered.y + 16}px"
    >
      <strong class="taxon">{session.nameOf(record.id)}</strong>
      <span>{years(record.bornYear)} to {record.diedYear === null ? "now" : years(record.diedYear)}</span>
      {#if fate}<span>{fate}</span>{/if}
      <span class="muted">
        {energyName(record.energy, oxidant)}, {MEDIUM_PHRASES[record.medium]}
      </span>
      <span class="muted">{mass(record.traits.logMass)}, best at {celsius(record.traits.tempOptimum)}</span>
    </div>
  {/if}
</section>

<style>
  section {
    position: fixed;
    inset: 0 0 var(--dock) 0;
    background: rgb(9 12 15 / 0.96);
  }

  canvas {
    display: block;
    width: 100%;
    height: 100%;
    cursor: crosshair;
    touch-action: none;
  }

  canvas:focus-visible {
    outline: 1px solid var(--muted);
    outline-offset: -1px;
  }

  header {
    position: absolute;
    z-index: 1;
    top: 10px;
    left: 14px;
    right: 14px;
    display: grid;
    grid-template-columns: auto 1fr auto auto;
    align-items: center;
    gap: 6px 8px;
    white-space: nowrap;
  }

  .traits,
  .key,
  .key > span {
    display: flex;
    align-items: center;
    gap: 5px;
  }

  .traits,
  .key {
    margin-left: 14px;
  }

  .key {
    grid-area: 2 / 2 / 3 / 5;
    gap: 14px;
    height: 20px;
    font-size: 12px;
  }

  .key .bar {
    width: 120px;
    height: 8px;
    border-radius: 2px;
  }

  .tip {
    position: absolute;
    display: grid;
    padding: 7px 10px;
    pointer-events: none;
  }
</style>

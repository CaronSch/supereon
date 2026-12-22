<script lang="ts">
  import { onMount } from "svelte";
  import type { SimEvent } from "../sim/protocol";
  import { axisLabel, axisYears, prepare, TRACK_LEFT, TRACK_RIGHT } from "./canvas";
  import { EVENT_SHAPES } from "./EventMark.svelte";
  import { carbon, celsius, count, pressure, years } from "./format";
  import type { Sample } from "./history";
  import { EVENT_KINDS } from "./labels";
  import type { Session } from "./session.svelte";

  let { session, hoverYear = $bindable() }: { session: Session; hoverYear: number | null } = $props();

  const MARKS = 14;
  const ROW = 17;
  const AXIS = 16;
  const HEIGHT = MARKS + 4 * ROW + AXIS;

  const metrics = $derived(session.metrics);
  const oxidant = $derived(metrics?.gases[0].name ?? "Oxidant");
  const rows = $derived<{ label: string; colour: string; value: string; pick: (sample: Sample) => number; fromZero: boolean }[]>([
    { label: "Species", colour: "#e9e6dd", value: metrics ? count(metrics.livingSpecies) : "", pick: (s) => s.species, fromZero: true },
    { label: oxidant, colour: "#7fc0e8", value: metrics ? pressure(metrics.gases[0].bar) : "", pick: (s) => s.oxidant, fromZero: true },
    { label: "Temperature", colour: "#ec9a6d", value: metrics ? celsius(metrics.meanTemperature) : "", pick: (s) => s.temperature, fromZero: false },
    { label: "Biomass", colour: "#8cc078", value: metrics ? carbon(metrics.biomass) : "", pick: (s) => s.biomass, fromZero: true },
  ]);

  let canvas: HTMLCanvasElement;
  let width = $state(0);
  let dragYear = $state<number | null>(null);
  let hoverEvent = $state.raw<SimEvent | null>(null);

  const range = $derived(session.range);
  const trackWidth = $derived(Math.max(1, width - TRACK_LEFT - TRACK_RIGHT));
  const locked = $derived(session.ecosystem !== null || session.creating);
  const year = $derived(metrics?.year ?? 0);
  const x = (at: number): number => TRACK_LEFT + ((at - range.from) / (range.to - range.from)) * trackWidth;

  const shapes = Object.fromEntries(Object.entries(EVENT_SHAPES).map(([kind, path]) => [kind, new Path2D(path)]));

  function sparkline(context: CanvasRenderingContext2D, top: number, row: (typeof rows)[number]): void {
    const { samples } = session.history;
    const from = samples.findIndex((sample) => sample.year >= range.from);
    if (from < 0 || samples.length - from < 2) return;
    let low = Infinity;
    let high = -Infinity;
    for (let i = from; i < samples.length; i++) {
      const value = row.pick(samples[i]);
      if (value < low) low = value;
      if (value > high) high = value;
    }
    if (row.fromZero) low = 0;
    // A nearly constant line should look constant, not like noise blown up to full height.
    const span = Math.max(high - low, row.fromZero ? 1e-12 : 4);
    const base = top + ROW - 3;
    context.beginPath();
    for (let i = from; i < samples.length; i++) {
      context.lineTo(x(samples[i].year), base - ((row.pick(samples[i]) - low) / span) * (ROW - 5));
    }
    context.strokeStyle = row.colour;
    context.lineWidth = 1.25;
    context.stroke();
    context.lineTo(x(samples[samples.length - 1].year), base);
    context.lineTo(x(samples[from].year), base);
    context.globalAlpha = 0.13;
    context.fillStyle = row.colour;
    context.fill();
    context.globalAlpha = 1;
  }

  function draw(): void {
    const context = prepare(canvas, width, HEIGHT);
    const right = TRACK_LEFT + trackWidth;
    context.font = "11px system-ui, sans-serif";
    context.textBaseline = "middle";

    context.fillStyle = "rgb(255 255 255 / 0.035)";
    context.fillRect(TRACK_LEFT, MARKS, trackWidth, 4 * ROW);

    context.fillStyle = "#a3a9ae";
    context.textAlign = "center";
    for (const tick of axisYears(range, trackWidth / 130)) {
      const at = x(tick);
      context.fillRect(at, MARKS, 0.5, 4 * ROW);
      if (at > TRACK_LEFT + 20 && at < right - 20) context.fillText(axisLabel(tick, range), at, HEIGHT - AXIS / 2 + 1);
    }

    rows.forEach((row, i) => {
      const top = MARKS + i * ROW;
      sparkline(context, top, row);
      context.fillStyle = "#a3a9ae";
      context.textAlign = "right";
      context.fillText(row.label, TRACK_LEFT - 10, top + ROW / 2 + 1);
      context.fillStyle = "#e9e6dd";
      context.textAlign = "left";
      context.fillText(row.value, right + 10, top + ROW / 2 + 1);
    });

    context.fillStyle = "#e9e6dd";
    for (const snapshot of session.status.snapshotYears) context.fillRect(x(snapshot) - 0.75, MARKS + 4 * ROW - 2, 1.5, 6);

    // After going back, what lies ahead is known but not reached yet. A running world is also a little ahead of its
    // last frame, which does not count.
    if (year + session.status.achievedSpeed < session.status.presentYear) {
      context.fillStyle = "rgb(7 9 12 / 0.55)";
      context.fillRect(x(year), MARKS, x(session.status.presentYear) - x(year), 4 * ROW);
    }

    for (const event of session.events) {
      const at = x(event.year);
      if (at < TRACK_LEFT || at > right) continue;
      context.fillStyle = EVENT_KINDS[event.kind].colour;
      if (event.kind !== "trigger") {
        context.globalAlpha = 0.45;
        context.fillRect(at - 0.5, MARKS, 1, 4 * ROW);
        context.globalAlpha = 1;
      }
      context.save();
      context.translate(at, MARKS / 2);
      if (event === hoverEvent) context.scale(1.4, 1.4);
      context.fill(shapes[event.kind]);
      context.restore();
    }

    const seeking = session.status.seeking;
    if (seeking) {
      context.fillStyle = "rgb(255 179 92 / 0.25)";
      context.fillRect(x(seeking.from), MARKS, x(seeking.at) - x(seeking.from), 4 * ROW);
      cursor(context, seeking.to, 0.5);
    }
    const pointed = dragYear ?? hoverYear;
    if (pointed !== null) cursor(context, pointed, dragYear === null ? 0.4 : 0.9);
    cursor(context, seeking?.at ?? year, 1);
  }

  function cursor(context: CanvasRenderingContext2D, at: number, alpha: number): void {
    const left = x(at);
    if (left < TRACK_LEFT - 1 || left > TRACK_LEFT + trackWidth + 1) return;
    context.globalAlpha = alpha;
    context.fillStyle = "#ffb35c";
    context.fillRect(left - 0.75, 0, 1.5, MARKS + 4 * ROW);
    context.globalAlpha = 1;
  }

  $effect(draw);

  onMount(() => {
    const observer = new ResizeObserver(([entry]) => (width = entry.contentRect.width));
    observer.observe(canvas);
    return () => observer.disconnect();
  });

  function yearAt(event: PointerEvent): number {
    const share = (event.offsetX - TRACK_LEFT) / trackWidth;
    const pointed = range.from + share * (range.to - range.from);
    return Math.min(Math.max(pointed, range.from), Math.max(session.status.presentYear, range.from));
  }

  function eventAt(event: PointerEvent): SimEvent | null {
    if (event.offsetY > MARKS + 2) return null;
    let best: SimEvent | null = null;
    let distance = 7;
    for (const candidate of session.events) {
      const away = Math.abs(x(candidate.year) - event.offsetX);
      if (away < distance) {
        distance = away;
        best = candidate;
      }
    }
    return best;
  }

  function down(event: PointerEvent): void {
    if (locked || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    dragYear = eventAt(event)?.year ?? yearAt(event);
  }

  function move(event: PointerEvent): void {
    hoverEvent = dragYear === null ? eventAt(event) : null;
    hoverYear = hoverEvent?.year ?? yearAt(event);
    if (dragYear !== null) dragYear = hoverYear;
  }

  function up(): void {
    if (dragYear === null) return;
    void session.seek(dragYear);
    dragYear = null;
  }

  function leave(): void {
    hoverYear = null;
    hoverEvent = null;
  }

  function key(event: KeyboardEvent): void {
    if (event.key === "Escape" && dragYear !== null) {
      dragYear = null;
      event.stopPropagation();
      return;
    }
    if (locked) return;
    const jump = (range.to - range.from) / (event.shiftKey ? 10 : 100);
    const target = { ArrowLeft: year - jump, ArrowRight: year + jump, Home: range.from, End: session.status.presentYear }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    void session.seek(target);
  }
</script>

<div class={["timeline", { locked }]}>
  <canvas
    bind:this={canvas}
    style:height="{HEIGHT}px"
    tabindex="0"
    role="slider"
    aria-label="Timeline"
    aria-valuemin={range.from}
    aria-valuemax={session.status.presentYear}
    aria-valuenow={year}
    aria-valuetext={years(year)}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={() => (dragYear = null)}
    onpointerleave={leave}
    onkeydown={key}
  ></canvas>
  {#if hoverYear !== null && x(hoverYear) >= TRACK_LEFT && x(hoverYear) <= TRACK_LEFT + trackWidth}
    <div class={["tip", { event: hoverEvent }]} style:left="{Math.min(Math.max(x(hoverYear), 130), width - 130)}px">
      {years(hoverYear)}{#if hoverEvent}<span class="muted">{hoverEvent.text}</span>{/if}
    </div>
  {/if}
</div>

<style>
  .timeline {
    position: relative;
  }

  canvas {
    display: block;
    width: 100%;
    cursor: ew-resize;
    touch-action: none;
  }

  .locked canvas {
    cursor: not-allowed;
  }

  .tip {
    position: absolute;
    bottom: 0;
    transform: translateX(-50%);
    padding: 0 8px;
    border-radius: 4px;
    background: #20262d;
    border: 1px solid var(--line);
    text-align: center;
    pointer-events: none;
  }

  /* Above the marker, where the text has room. */
  .tip.event {
    bottom: calc(100% + 2px);
    display: grid;
    max-width: 250px;
    padding: 3px 8px;
  }
</style>

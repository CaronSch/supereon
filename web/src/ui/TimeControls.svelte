<script lang="ts">
  import { speed as speedText, years } from "./format";
  import { REGION_SPEED_LIMIT, type Session } from "./session.svelte";

  let { session, logOpen = $bindable() }: { session: Session; logOpen: boolean } = $props();

  /** Slider notches: twenty per factor of ten from 1 kyr/s to 1 Myr/s, then "maximum". */
  const TOP = 61;

  const status = $derived(session.status);
  const notch = $derived(session.speed === Infinity ? TOP : Math.round(20 * Math.log10(session.speed / 1000)));
  const requested = $derived(session.capped ? REGION_SPEED_LIMIT : session.speed);
  const year = $derived(session.metrics?.year ?? 0);

  function setNotch(value: number): void {
    session.setSpeed(value >= TOP ? Infinity : Math.round(10 ** (3 + value / 20)));
  }

  const achieved = $derived.by(() => {
    if (status.seeking) {
      const { from, to, at } = status.seeking;
      const done = to > from ? Math.round((100 * (at - from)) / (to - from)) : 100;
      return `Replaying to ${years(to)}, ${done}%`;
    }
    if (session.creating) return "Making the world";
    if (session.ecosystem) return "Clock stopped while you look at creatures";
    if (!status.playing) return "Paused";
    return `Running at ${speedText(status.achievedSpeed)}`;
  });
</script>

<div class="controls">
  <button
    class="primary play"
    onclick={() => session.togglePlay()}
    disabled={session.ecosystem !== null || status.seeking !== null}
    title="Play or pause (space)"
    aria-label={status.playing ? "Pause" : "Play"}
  >
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <path d={status.playing ? "M2 1h3v10H2zM7 1h3v10H7z" : "M2.5 1 11 6 2.5 11z"} fill="currentColor" />
    </svg>
  </button>
  <button
    onclick={() => session.stepOnce()}
    disabled={status.playing || session.ecosystem !== null || status.seeking !== null}
    title="Go forward 1,000 years (.)">Step</button
  >
  <output class="year" aria-label="Year">{years(year)}</output>

  <label class="speed">
    <span class="muted">Speed</span>
    <input
      type="range"
      min="0"
      max={TOP}
      value={notch}
      oninput={(event) => setNotch(event.currentTarget.valueAsNumber)}
      aria-valuetext={speedText(session.speed)}
    />
    <span class="requested">{speedText(requested)}</span>
  </label>
  {#if session.capped && !session.ecosystem}
    <span class="cap" title="Zoom out to go back to {speedText(session.speed)}">Limited in the region view</span>
  {/if}
  <span class="muted achieved" title="{Math.round(status.stepsPerSecond)} steps per second on {status.threads} threads">{achieved}</span>

  {#if status.seeking}<button onclick={() => session.client.stopSeek()} title="Stop replaying (Escape)">Stop here</button>{/if}

  <div class="views">
    <button aria-pressed={logOpen} onclick={() => (logOpen = !logOpen)}>Events</button>
    <button
      aria-pressed={session.treeOpen}
      disabled={session.ecosystem !== null}
      onclick={() => session.showTree(!session.treeOpen)}
      title="Tree of life (T)">Tree of life</button
    >
  </div>
</div>

<style>
  .controls {
    display: flex;
    align-items: center;
    gap: 10px;
    white-space: nowrap;
  }

  .play {
    display: grid;
    place-items: center;
    width: 38px;
    height: 30px;
    padding: 0;
  }

  .year {
    min-width: 112px;
    font-size: 21px;
    font-weight: 600;
    text-align: right;
    margin-right: 10px;
  }

  .speed {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .speed input {
    width: clamp(110px, 14vw, 220px);
  }

  .requested {
    min-width: 74px;
  }

  .cap {
    padding: 1px 7px;
    border-radius: 4px;
    background: rgb(255 179 92 / 0.16);
    color: var(--cursor);
  }

  .achieved {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .views {
    display: flex;
    gap: 6px;
    margin-left: auto;
  }
</style>

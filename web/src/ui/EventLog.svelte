<script lang="ts">
  import EventMark from "./EventMark.svelte";
  import { years } from "./format";
  import type { Session } from "./session.svelte";

  let { session, onClose }: { session: Session; onClose: () => void } = $props();

  const newestFirst = $derived(session.events.toReversed());
  const first = $derived(session.range.from);
</script>

<section class="panel appear" aria-label="Events">
  <div class="panel-head">
    <h2>Events</h2>
    <button class="close" aria-label="Close" onclick={onClose}>×</button>
  </div>
  <ol class="scroll">
    {#each newestFirst as event (event.seq)}
      <li>
        <button
          class="bare entry"
          disabled={event.year < first || session.ecosystem !== null}
          title={event.year < first ? "Too old to go back to" : "Go to this moment"}
          onclick={() => session.seek(event.year)}
        >
          <span class="mark"><EventMark kind={event.kind} /></span>
          <span>{event.text}</span>
          <span class="muted">{years(event.year)}</span>
        </button>
      </li>
    {:else}
      <li class="muted">Nothing has happened yet.</li>
    {/each}
  </ol>
</section>

<style>
  section {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 46vh;
  }

  ol {
    margin: 0 -14px -12px;
  }

  li.muted {
    padding: 0 14px 12px;
  }

  .entry {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 8px;
    width: 100%;
    padding: 6px 14px;
    border-top: 1px solid var(--line);
    border-radius: 0;
    white-space: normal;
  }

  .entry:focus-visible {
    outline-offset: -2px;
  }

  .mark {
    padding-top: 1px;
  }
</style>

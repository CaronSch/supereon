<script lang="ts">
  import EventMark from "./EventMark.svelte";
  import { years } from "./format";
  import type { Session } from "./session.svelte";

  let { session }: { session: Session } = $props();
</script>

<div class="notices">
  <div role="alert">
    {#each session.errors as message (message)}
      <div class="panel notice error">
        <span>{message}</span>
        <button class="close" aria-label="Dismiss" onclick={() => session.dismissError(message)}>×</button>
      </div>
    {/each}
  </div>
  <div role="status">
    {#each session.toasts as event (event.seq)}
      <div class="panel notice appear">
        <span class="mark"><EventMark kind={event.kind} /></span>
        <span>{event.text} <span class="muted">{years(event.year)}</span></span>
        <button class="close" aria-label="Dismiss" onclick={() => session.dismissToast(event)}>×</button>
      </div>
    {/each}
  </div>
</div>

<style>
  .notices,
  .notices > div {
    display: grid;
    gap: 6px;
    justify-items: center;
  }

  .notice {
    display: flex;
    align-items: start;
    gap: 9px;
    max-width: 440px;
    padding: 8px 10px 8px 12px;
    pointer-events: auto;
  }

  .mark {
    padding-top: 1px;
  }

  .error {
    border-color: var(--bad);
    background: #2c1618;
    overflow-wrap: anywhere;
  }
</style>

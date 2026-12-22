<script lang="ts">
  import { untrack } from "svelte";
  import type { PresetInfo } from "../sim/protocol";
  import type { Session } from "./session.svelte";

  let { session, onClose }: { session: Session; onClose: () => void } = $props();

  const LEVELS = [
    { level: 5, name: "Full", cells: "10,242 cells" },
    { level: 4, name: "Medium", cells: "2,562 cells" },
    { level: 3, name: "Fast", cells: "642 cells" },
  ];

  let presets = $state.raw<PresetInfo[]>([]);
  /** The form starts from the running world. */
  const current = untrack(() => session.world);
  let preset = $state(current?.preset.id ?? "earth");
  let seed = $state<number | null>(current?.seed ?? 1);
  let level = $state(current?.level ?? 5);

  const validSeed = $derived(seed !== null && Number.isInteger(seed) && seed >= 0 && seed <= 4294967295);

  function open(dialog: HTMLDialogElement): void {
    dialog.showModal();
    session.client.presets().then(
      (list) => (presets = list),
      (error) => session.fail(error),
    );
  }

  async function create(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!validSeed) return;
    try {
      await session.newWorld({ preset, seed: seed!, level });
    } catch (error) {
      session.fail(error);
    }
    onClose();
  }
</script>

<dialog class="panel" {@attach open} onclose={onClose} aria-labelledby="new-world">
  <form onsubmit={create}>
    <div class="panel-head">
      <h2 id="new-world">New world</h2>
      <button type="button" class="close" aria-label="Close" onclick={onClose}>×</button>
    </div>

    <div class="cards" role="radiogroup" aria-label="Kind of world">
      {#each presets as option (option.id)}
        <label class="card">
          <input type="radio" name="preset" value={option.id} bind:group={preset} />
          <strong>{option.name}</strong>
          <span class="muted">{option.description}</span>
        </label>
      {/each}
    </div>

    <div class="options">
      <label class="seed">
        <span>Seed</span>
        <input type="number" min="0" max="4294967295" step="1" bind:value={seed} aria-invalid={!validSeed} />
      </label>
      <button type="button" onclick={() => (seed = Math.floor(Math.random() * 1e6))}>Random</button>
      <fieldset>
        <legend>Grid</legend>
        {#each LEVELS as option (option.level)}
          <label title={option.cells}>
            <input type="radio" name="level" value={option.level} bind:group={level} />
            {option.name} <span class="muted">{option.cells}</span>
          </label>
        {/each}
      </fieldset>
    </div>

    <div class="actions">
      <p class="muted">The world you have now and its history will be deleted.</p>
      <button type="button" onclick={onClose}>Cancel</button>
      <button class="primary" disabled={!validSeed || session.creating || presets.length === 0}>
        {session.creating ? "Creating" : "Create world"}
      </button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    width: min(860px, calc(100vw - 48px));
    max-height: calc(100vh - 48px);
    padding: 18px 20px;
    color: inherit;
    background: #14191e;
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 0.55);
  }

  form {
    display: grid;
    gap: 16px;
  }

  .cards {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    min-height: 120px;
  }

  .card {
    display: grid;
    align-content: start;
    gap: 3px;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: 5px;
    cursor: pointer;
  }

  .card:hover {
    background: var(--raised);
  }

  .card:has(input:checked) {
    border-color: var(--text);
    background: var(--raised);
  }

  .card:has(input:focus-visible) {
    outline: 2px solid var(--cursor);
    outline-offset: 1px;
  }

  .card input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }

  .options,
  .actions,
  fieldset,
  fieldset label,
  .seed {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  fieldset {
    gap: 14px;
    margin: 0 0 0 18px;
    padding: 0;
    border: 0;
  }

  fieldset label {
    gap: 5px;
  }

  legend {
    float: left;
    padding: 0;
  }

  input[type="number"] {
    width: 116px;
    padding: 5px 8px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--raised);
  }

  input[aria-invalid="true"] {
    border-color: var(--bad);
  }

  input[type="radio"] {
    accent-color: var(--text);
    margin: 0;
  }

  .actions p {
    margin-right: auto;
  }
</style>

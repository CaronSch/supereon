<script lang="ts">
  import { onMount } from "svelte";
  import { createEcosystemView } from "../render/ecosystem/view";
  import type { EcosystemView } from "../render/types";
  import type { CellDetail } from "../sim/protocol";
  import type { Session } from "./session.svelte";

  let { session, cell, view = $bindable() }: { session: Session; cell: CellDetail; view: EcosystemView | null } = $props();

  let canvas: HTMLCanvasElement;

  onMount(() => {
    let gone = false;
    let created: EcosystemView | null = null;
    createEcosystemView(canvas).then(
      (ready) => {
        if (gone) {
          ready.dispose();
          return;
        }
        created = ready;
        ready.setScene(cell, session.world!, session.metrics!);
        ready.onExit(() => session.leaveEcosystem());
        ready.onPick((species) => session.watch(species));
        view = ready;
      },
      (error) => {
        session.fail(error);
        session.leaveEcosystem();
      },
    );
    return () => {
      gone = true;
      created?.dispose();
      view = null;
    };
  });
</script>

<canvas bind:this={canvas} aria-label="Creatures of the selected cell"></canvas>
{#if !view}<p class="muted">Gathering creatures</p>{/if}

<style>
  canvas {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    background: var(--space);
  }

  p {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
  }
</style>

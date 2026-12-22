<script lang="ts" module>
  import type { EcosystemView, PlanetView } from "./render/types";
  import type { SimClient } from "./sim/protocol";

  declare global {
    interface Window {
      /** For the browser gates in e2e/. */
      __supereon: { readonly client: SimClient; readonly planet: PlanetView | null; readonly ecosystem: EcosystemView | null };
    }
  }
</script>

<script lang="ts">
  import { onMount } from "svelte";
  import { createPlanetView } from "./render/planet/view";
  import { createSimClient } from "./sim/client";
  import { connectDaemon } from "./sim/reload";
  import CellPanel from "./ui/CellPanel.svelte";
  import Ecosystem from "./ui/Ecosystem.svelte";
  import EventLog from "./ui/EventLog.svelte";
  import NewWorldDialog from "./ui/NewWorldDialog.svelte";
  import Notices from "./ui/Notices.svelte";
  import OverlayPicker from "./ui/OverlayPicker.svelte";
  import Probe from "./ui/Probe.svelte";
  import { Session } from "./ui/session.svelte";
  import SpeciesPanel from "./ui/SpeciesPanel.svelte";
  import TimeControls from "./ui/TimeControls.svelte";
  import Timeline from "./ui/Timeline.svelte";
  import TreeOfLife from "./ui/TreeOfLife.svelte";
  import WorldPanel from "./ui/WorldPanel.svelte";

  const client = createSimClient();
  const session = new Session(client);

  let globe: HTMLCanvasElement;
  let ecosystemView = $state.raw<EcosystemView | null>(null);
  let dockHeight = $state(0);
  let logOpen = $state(false);
  let dialogOpen = $state(false);
  /** Year under the pointer, shared by the timeline and the tree of life. */
  let hoverYear = $state<number | null>(null);

  const cell = $derived(session.ecosystem ?? session.detail);

  window.__supereon = {
    client,
    get planet() {
      return session.planet;
    },
    get ecosystem() {
      return ecosystemView;
    },
  };

  onMount(() => {
    const stop = session.start(client.resumed());
    connectDaemon(client);
    createPlanetView(globe).then(
      (planet) => {
        if (session.world) planet.setWorld(session.world);
        if (session.frame) planet.setFrame(session.frame);
        planet.onPick((picked) => session.select(picked));
        planet.onHover((hovered) => (session.hovered = hovered));
        planet.onZoomLevel((level) => session.setZoom(level));
        planet.onEnter((entered) => void session.enterEcosystem(entered));
        session.planet = planet;
      },
      (error) => session.fail(error),
    );
    return () => {
      stop();
      session.planet?.dispose();
    };
  });

  $effect(() => session.planet?.setOverlay(session.overlay));
  $effect(() => session.planet?.setSelected(session.selected));
  $effect(() => session.planet?.setWatchedDispersal(session.watchedRecord?.traits.dispersal ?? null));

  function key(event: KeyboardEvent): void {
    if (dialogOpen || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (event.key === " ") {
      if (target.closest("button")) return;
      event.preventDefault();
      session.togglePlay();
    } else if (event.key === ".") {
      session.stepOnce();
    } else if (event.key === "t" && !session.ecosystem) {
      session.showTree(!session.treeOpen);
    } else if (event.key === "Escape") {
      if (session.status.seeking) session.stopSeek();
      else if (session.treeOpen) session.showTree(false);
      else if (session.ecosystem) session.leaveEcosystem();
      else if (logOpen) logOpen = false;
      else if (session.watched !== null) session.watch(null);
      else session.select(null);
    }
  }

  /** A button clicked with the mouse gives up the focus, so that space keeps meaning play or pause. */
  function click(event: MouseEvent): void {
    if (event.detail > 0 && document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
  }
</script>

<svelte:window onkeydown={key} onclick={click} />

<div class="app" style:--dock="{dockHeight}px">
  <canvas class={["globe", { hidden: session.ecosystem !== null || session.treeOpen }]} bind:this={globe} aria-label="The planet"></canvas>

  {#if session.ecosystem}
    <Ecosystem {session} cell={session.ecosystem} bind:view={ecosystemView} />
  {:else if session.treeOpen}
    <TreeOfLife {session} bind:hoverYear />
  {:else}
    <div class="column left">
      <WorldPanel {session} onNewWorld={() => (dialogOpen = true)} />
      <OverlayPicker {session} />
    </div>
    <Probe {session} />
  {/if}

  <div class={["column", "right", { "beside-tree": session.treeOpen }]}>
    {#if session.watchedRecord}<SpeciesPanel {session} record={session.watchedRecord} />{/if}
    {#if cell && !session.treeOpen}<CellPanel {session} {cell} />{/if}
  </div>

  {#if logOpen}
    <div class="log"><EventLog {session} onClose={() => (logOpen = false)} /></div>
  {/if}

  <div class={["top", { "beside-tree": session.treeOpen }]}><Notices {session} /></div>

  <footer bind:clientHeight={dockHeight}>
    <TimeControls {session} bind:logOpen />
    <Timeline {session} bind:hoverYear />
  </footer>

  {#if dialogOpen}<NewWorldDialog {session} onClose={() => (dialogOpen = false)} />{/if}
</div>

<style>
  .globe {
    position: fixed;
    inset: 0;
    width: 100%;
    height: calc(100% - var(--dock));
    display: block;
  }

  .hidden {
    visibility: hidden;
  }

  .column {
    position: fixed;
    top: var(--gap);
    bottom: calc(var(--dock) + var(--gap));
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    pointer-events: none;
  }

  .column > :global(*) {
    pointer-events: auto;
  }

  .left {
    left: var(--gap);
    width: 256px;
    justify-content: space-between;
  }

  .right {
    right: var(--gap);
    width: 322px;
  }

  /* Old times are the emptiest part of the tree. */
  .right.beside-tree {
    top: 84px;
    right: auto;
    left: var(--gap);
  }

  .log {
    position: fixed;
    z-index: 2;
    right: var(--gap);
    bottom: calc(var(--dock) + var(--gap));
    width: 380px;
  }

  .top {
    position: fixed;
    z-index: 3;
    top: var(--gap);
    left: 50%;
    transform: translateX(-50%);
    pointer-events: none;
  }

  .top.beside-tree {
    top: 84px;
  }

  footer {
    position: fixed;
    inset: auto 0 0 0;
    display: grid;
    gap: 6px;
    padding: 10px 14px 4px;
    background: rgb(12 15 19 / 0.93);
    border-top: 1px solid var(--line);
  }

  footer > :global(.timeline) {
    margin: 0 -14px;
  }
</style>

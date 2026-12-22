/** Owns the wasm simulation: runs the steps that are due, posts frames, stores snapshots. */
import init, { initThreadPool, presets as builtinPresets, Simulation } from "./pkg/index.js";
import { build } from "./pkg/build.json";
import {
  type CellDetail,
  type Frame,
  type NewWorldOptions,
  type PresetInfo,
  type SimEvent,
  type SimStatus,
  type SpeciesRecord,
  type WorldInfo,
  YEARS_PER_STEP,
} from "./protocol";
import { RateMeter, Scheduler } from "./scheduler";
import { messageOf, type SnapshotKey, SnapshotStore } from "./snapshots";

export type FromWorker =
  | { type: "result"; id: number; value: unknown }
  | { type: "failure"; id: number; message: string }
  | { type: "world"; world: WorldInfo }
  | { type: "frame"; frame: Frame }
  | { type: "status"; status: SimStatus }
  | { type: "event"; event: SimEvent }
  | { type: "error"; message: string };

export interface ToWorker {
  id: number;
  method: keyof Commands;
  args: unknown[];
}

export type Commands = typeof commands;

interface Seek {
  from: number;
  to: number;
  at: number;
  /** False while the snapshot loads. */
  running: boolean;
  /** Stop at the loaded snapshot instead of replaying. */
  stopped: boolean;
  done: Promise<void>;
  finish: () => void;
}

const SNAPSHOT_YEARS = 10_000_000;
const FRAME_MS = 40;
const STATUS_MS = 250;

let ready: Promise<boolean>;
let threads = 0;
let store: SnapshotStore | null = null;

let sim: Simulation | null = null;
let worldKey = "";
let playing = false;
let targetSpeed = Infinity;
let seek: Seek | null = null;
let presentYear = 0;
/** Every action on this timeline as JSON, including those after the current year. */
let actionLog = "[]";
let watched: number | undefined;
let lastEvent = 0;

let frameDirty = false;
let frameInFlight = false;
let framePostedAt = 0;
let statusPostedAt = 0;

const scheduler = new Scheduler();
const meter = new RateMeter();

function post(message: FromWorker, transfer: Transferable[] = []): void {
  self.postMessage(message, { transfer });
}

const reportError = (message: string) => post({ type: "error", message });

// Ticks. A message channel comes back at once, after waiting messages; setTimeout(0) would add 4 ms.

let timer: ReturnType<typeof setTimeout> | undefined;
let tickQueued = false;
const immediate = new MessageChannel();
immediate.port1.onmessage = () => {
  tickQueued = false;
  tick();
};

const active = () => sim !== null && (seek ? seek.running : playing);

function scheduleTick(): void {
  clearTimeout(timer);
  if (tickQueued || !active()) return;
  const delay = seek ? 0 : scheduler.delay();
  if (delay > 0) {
    timer = setTimeout(tick, delay);
  } else {
    tickQueued = true;
    immediate.port2.postMessage(null);
  }
}

function tick(): void {
  if (!sim || !active()) return;
  try {
    const due = seek ? Math.min(scheduler.fit(), (seek.to - sim.year) / YEARS_PER_STEP) : scheduler.due(performance.now());
    if (due > 0) advance(sim, due);
    if (seek) {
      seek.at = sim.year;
      if (seek.at === seek.to) {
        endSeek();
        setPlaying(playing);
      }
    }
    postFrame(false);
    if (performance.now() - statusPostedAt >= STATUS_MS) postStatus();
    scheduleTick();
  } catch (error) {
    crash(error);
  }
}

function advance(sim: Simulation, steps: number): void {
  const untilSnapshot = (SNAPSHOT_YEARS - (sim.year % SNAPSHOT_YEARS)) / YEARS_PER_STEP;
  const batch = Math.min(steps, untilSnapshot);
  const start = performance.now();
  sim.step(batch);
  const end = performance.now();
  scheduler.ran(batch, end - start);
  meter.add(batch, end);
  frameDirty = true;
  if (sim.year > presentYear) {
    presentYear = sim.year;
    if (sim.year % SNAPSHOT_YEARS === 0) void saveSnapshot(sim);
  }
  postEvents(sim);
}

/** A panic leaves the wasm instance unusable, so the world stops for good until the page reloads. */
function crash(error: unknown): void {
  sim = null;
  endSeek();
  setPlaying(false);
  reportError(`The simulation stopped: ${messageOf(error)}. Reload the page to go back to the last snapshot.`);
}

// World

function world(): Simulation {
  if (!sim) throw new Error("There is no world yet");
  return sim;
}

function adopt(next: Simulation): void {
  sim?.free();
  sim = next;
  worldKey = `${JSON.parse(next.presetInfo()).id}-${next.seed}-${next.level}`;
  presentYear = next.year;
  actionLog = next.actions();
  lastEvent = next.lastEvent;
  watched = undefined;
  frameDirty = true;
  const world: WorldInfo = {
    preset: JSON.parse(next.presetInfo()),
    seed: next.seed,
    level: next.level,
    cellCount: next.cellCount,
    positions: next.positions(),
    neighbours: next.neighbours(),
    elevation: next.elevation(),
  };
  post({ type: "world", world }, [world.positions.buffer, world.neighbours.buffer, world.elevation.buffer]);
}

function setPlaying(value: boolean): void {
  playing = value;
  const now = performance.now();
  scheduler.start(now);
  meter.start(now);
  scheduleTick();
  postFrame(true);
  postStatus();
}

function endSeek(): void {
  seek?.finish();
  seek = null;
}

async function saveSnapshot(sim: Simulation): Promise<boolean> {
  if (!store) return false;
  const saved = await store.save({ world: worldKey, year: sim.year, build }, sim.snapshot());
  postStatus();
  return saved;
}

/** Loads the first snapshot that the current code can read. */
async function loadFirst(store: SnapshotStore, keys: SnapshotKey[]): Promise<{ sim: Simulation; key: SnapshotKey } | null> {
  for (const key of keys) {
    try {
      return { sim: Simulation.fromSnapshot(await store.load(key)), key };
    } catch (error) {
      reportError(`Could not load the snapshot at year ${key.year}: ${messageOf(error)}`);
    }
  }
  return null;
}

/** Carries on with the stored world, if there is one. */
async function resume(store: SnapshotStore): Promise<boolean> {
  const manifest = await store.readManifest();
  const loaded = await loadFirst(store, await store.upTo(manifest?.year ?? Infinity));
  if (!loaded) {
    await store.deleteManifest();
    return false;
  }
  const { sim: next, key } = loaded;
  if (manifest) next.addFeatureEvent(manifest.feature.id, manifest.feature.title);
  adopt(next);
  if (manifest || key.build !== build) {
    // New code would replay the past differently, so rewind starts again here.
    if (await saveSnapshot(next)) await store.keepOnly((other) => other.year === key.year && other.build === build);
  } else {
    await store.keepOnly((other) => other.build === build);
  }
  if (manifest) {
    await store.deleteManifest();
    commands.setSpeed(manifest.speed ?? Infinity);
  }
  setPlaying(manifest?.playing ?? false);
  return true;
}

async function start(threadCount: number): Promise<boolean> {
  await init();
  await initThreadPool(threadCount);
  threads = threadCount;
  try {
    store = await SnapshotStore.open(reportError);
  } catch (error) {
    reportError(`Rewind is off because snapshots can't be stored: ${messageOf(error)}`);
  }
  return store ? resume(store) : false;
}

// Reports to the page

/** Posts the latest state unless the page is still busy with the previous frame. */
function postFrame(now: boolean): void {
  if (!sim || !frameDirty || frameInFlight) return;
  if (!now && performance.now() - framePostedAt < FRAME_MS) return;
  sim.renderFrame(watched);
  const frame: Frame = {
    metrics: JSON.parse(sim.metrics()),
    temperature: sim.temperature(),
    precipitation: sim.precipitation(),
    biomass: sim.biomass(),
    richness: sim.richness(),
    biome: sim.biome(),
    dominant: sim.dominant(),
    dominantHue: sim.dominantHue(),
    watched: sim.watched(),
  };
  const { metrics: _, ...arrays } = frame;
  post(
    { type: "frame", frame },
    Object.values(arrays).map((array) => array.buffer),
  );
  frameDirty = false;
  frameInFlight = true;
  framePostedAt = performance.now();
}

function postStatus(): void {
  const stepsPerSecond = playing || seek ? meter.rate() : 0;
  const years = store?.list().map((key) => key.year) ?? [];
  statusPostedAt = performance.now();
  post({
    type: "status",
    status: {
      playing,
      targetSpeed,
      achievedSpeed: stepsPerSecond * YEARS_PER_STEP,
      stepsPerSecond,
      seeking: seek && { from: seek.from, to: seek.to, at: seek.at },
      presentYear,
      snapshotYears: [...new Set(years)],
      threads,
      build,
    },
  });
}

function postEvents(sim: Simulation): void {
  if (sim.lastEvent === lastEvent) return;
  for (const event of JSON.parse(sim.eventsAfter(lastEvent)) as SimEvent[]) post({ type: "event", event });
  lastEvent = sim.lastEvent;
}

// Commands from the page

const commands = {
  start(threadCount: number): Promise<boolean> {
    ready = start(threadCount);
    return ready;
  },

  /** The page is done with the last frame. */
  frameDone(): void {
    frameInFlight = false;
    postFrame(!active());
  },

  presets(): PresetInfo[] {
    return JSON.parse(builtinPresets());
  },

  async newWorld({ preset, seed, level }: NewWorldOptions): Promise<void> {
    const next = new Simulation(preset, seed, level);
    endSeek();
    adopt(next);
    setPlaying(false);
    void store?.keepOnly(() => false);
    await saveSnapshot(next);
  },

  play(): void {
    world();
    setPlaying(true);
  },

  pause(): void {
    setPlaying(false);
  },

  stepOnce(): void {
    if (playing || seek) return;
    advance(world(), 1);
    postFrame(true);
    postStatus();
  },

  setSpeed(yearsPerSecond: number): void {
    targetSpeed = yearsPerSecond;
    scheduler.setSpeed(yearsPerSecond, performance.now());
    scheduleTick();
    postStatus();
  },

  /** Resolves when the year is reached, or when another seek or world takes over. */
  async seek(year: number): Promise<void> {
    const current = world();
    const first = store?.list()[0]?.year ?? current.year;
    const to = Math.min(Math.max(Math.round(year / YEARS_PER_STEP) * YEARS_PER_STEP, first), presentYear);
    endSeek();
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const mine: Seek = { from: current.year, to, at: current.year, running: false, stopped: false, done, finish };
    seek = mine;
    setPlaying(false);
    try {
      const nearest = (await store?.upTo(to)) ?? [];
      // Going forward, the world may already be closer than any snapshot.
      if (to < current.year || (nearest[0]?.year ?? 0) > current.year) {
        const loaded = store && (await loadFirst(store, nearest));
        if (!loaded) throw new Error("No snapshot before that year could be loaded");
        if (seek !== mine) {
          loaded.sim.free();
          return;
        }
        loaded.sim.replayActions(actionLog);
        current.free();
        sim = loaded.sim;
        lastEvent = sim.lastEvent;
        frameDirty = true;
        mine.from = mine.at = sim.year;
      }
    } catch (error) {
      if (seek === mine) {
        endSeek();
        postStatus();
      }
      throw error;
    }
    if (mine.stopped) endSeek();
    else mine.running = true;
    setPlaying(playing);
    await done;
  },

  stopSeek(): void {
    if (!seek) return;
    // While the snapshot loads the world is still at the old year; `seek` ends once it is in.
    if (seek.running) endSeek();
    else seek.stopped = true;
    setPlaying(false);
  },

  triggerAsteroid(cell: number, diameterKm: number): void {
    const sim = world();
    if (seek) throw new Error("Wait until the rewind has finished");
    sim.asteroid(cell, diameterKm);
    if (sim.year < presentYear) {
      // The past changed: what came after it belongs to a timeline that is gone.
      const year = sim.year;
      presentYear = year;
      // At once: playing on may pass the old present before the files are deleted.
      postStatus();
      void store?.keepOnly((key) => key.year <= year).then(postStatus);
    }
    actionLog = sim.actions();
  },

  watchSpecies(id: number | null): void {
    watched = id ?? undefined;
    frameDirty = true;
    postFrame(!active());
  },

  cellDetail(cell: number): CellDetail {
    return JSON.parse(world().cellDetail(cell));
  },

  speciesTree(): SpeciesRecord[] {
    return JSON.parse(world().speciesTree());
  },

  events(): SimEvent[] {
    return JSON.parse(world().eventsAfter(0));
  },

  async prepareReload(feature: { title: string; id: string }): Promise<void> {
    while (seek) await seek.done;
    if (!sim) return;
    if (!store) throw new Error("The world can't be saved, so the page keeps the old code");
    const speed = targetSpeed === Infinity ? null : targetSpeed;
    const manifest = { feature, year: sim.year, playing, speed };
    setPlaying(false);
    if (!(await saveSnapshot(sim))) throw new Error("The world could not be saved, so the page keeps the old code");
    await store.writeManifest(manifest);
  },

  /** Hex; equals `sim-cli hash` for the same run. */
  stateHash(): string {
    return world().stateHash();
  },
};

self.onmessage = async ({ data: { id, method, args } }: MessageEvent<ToWorker>) => {
  try {
    if (method !== "start") await ready;
    const value = await (commands[method] as (...args: unknown[]) => unknown)(...args);
    post({ type: "result", id, value });
  } catch (error) {
    post({ type: "failure", id, message: messageOf(error) });
  }
};

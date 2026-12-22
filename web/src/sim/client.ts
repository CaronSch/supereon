import type { Frame, SimClient, SimEvent, SimStatus, WorldInfo } from "./protocol";
import type { Commands, FromWorker, ToWorker } from "./worker";

/** Share of cores to step on. A step ends when its slowest thread does, so slow cores do harm. */
const CORE_SHARE = 0.7;

export interface WorkerSimClient extends SimClient {
  /** Whether a stored world was found at startup; `onWorld` has then fired. */
  resumed(): Promise<boolean>;
  /** Hex; equals `sim-cli hash` for the same run. */
  stateHash(): Promise<string>;
}

class Listeners<T> {
  private callbacks = new Set<(value: T) => void>();

  /** `current` is delivered right away, so a late subscriber doesn't wait for the next change. */
  add(callback: (value: T) => void, current: T | null = null): () => void {
    this.callbacks.add(callback);
    if (current !== null) queueMicrotask(() => this.callbacks.has(callback) && callback(current));
    return () => this.callbacks.delete(callback);
  }

  emit(value: T): void {
    for (const callback of this.callbacks) callback(value);
  }
}

export function createSimClient(): WorkerSimClient {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });

  const calls = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let nextId = 1;

  function call<M extends keyof Commands>(
    method: M,
    ...args: Parameters<Commands[M]>
  ): Promise<Awaited<ReturnType<Commands[M]>>> {
    const id = nextId++;
    const message: ToWorker = { id, method, args };
    worker.postMessage(message);
    return new Promise((resolve, reject) => calls.set(id, { resolve: resolve as (value: unknown) => void, reject }));
  }

  const worlds = new Listeners<WorldInfo>();
  const frames = new Listeners<Frame>();
  const statuses = new Listeners<SimStatus>();
  const events = new Listeners<SimEvent>();
  const errors = new Listeners<string>();
  let world: WorldInfo | null = null;
  let frame: Frame | null = null;
  let status: SimStatus | null = null;

  /** For calls that return nothing to the page: failures go to `onError`. */
  function send<M extends keyof Commands>(method: M, ...args: Parameters<Commands[M]>): void {
    call(method, ...args).catch((error: Error) => errors.emit(error.message));
  }

  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    switch (data.type) {
      case "result":
        calls.get(data.id)?.resolve(data.value);
        calls.delete(data.id);
        break;
      case "failure":
        calls.get(data.id)?.reject(new Error(data.message));
        calls.delete(data.id);
        break;
      case "world":
        world = data.world;
        frame = null;
        worlds.emit(world);
        break;
      case "frame":
        frame = data.frame;
        try {
          frames.emit(frame);
        } finally {
          send("frameDone");
        }
        break;
      case "status":
        status = data.status;
        statuses.emit(status);
        break;
      case "event":
        events.emit(data.event);
        break;
      case "error":
        errors.emit(data.message);
        break;
    }
  };
  worker.onerror = (event) => errors.emit(`The simulation worker failed: ${event.message}`);

  const started = call("start", Math.ceil(navigator.hardwareConcurrency * CORE_SHARE)).catch((error: Error) => {
    errors.emit(`The simulation could not start: ${error.message}`);
    return false;
  });

  return {
    resumed: () => started,
    stateHash: () => call("stateHash"),
    presets: () => call("presets"),
    async newWorld(options) {
      await call("newWorld", options);
      return world!;
    },
    play: () => send("play"),
    pause: () => send("pause"),
    stepOnce: () => send("stepOnce"),
    setSpeed: (yearsPerSecond) => send("setSpeed", yearsPerSecond),
    seek: (year) => call("seek", year),
    stopSeek: () => send("stopSeek"),
    triggerAsteroid: (cell, diameterKm) => send("triggerAsteroid", cell, diameterKm),
    watchSpecies: (id) => send("watchSpecies", id),
    cellDetail: (cell) => call("cellDetail", cell),
    speciesTree: () => call("speciesTree"),
    events: () => call("events"),
    async prepareReload(feature) {
      try {
        await call("prepareReload", feature);
      } catch (error) {
        errors.emit((error as Error).message);
        throw error;
      }
    },
    onWorld: (callback) => worlds.add(callback, world),
    onFrame: (callback) => frames.add(callback, frame),
    onStatus: (callback) => statuses.add(callback, status),
    onEvent: (callback) => events.add(callback),
    onError: (callback) => errors.add(callback),
  };
}

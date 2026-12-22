import type { Overlay, PlanetView, ZoomLevel } from "../render/types";
import type { CellDetail, Frame, Metrics, NewWorldOptions, SimClient, SimEvent, SimStatus, SpeciesRecord, WorldInfo } from "../sim/protocol";
import { YEARS_PER_STEP } from "../sim/protocol";
import type { YearRange } from "./canvas";
import { History, type Sample } from "./history";
import { NameBook } from "./names";

export const REGION_SPEED_LIMIT = 10_000;
const DEFAULT_SPEED = 100_000;
const STORAGE_KEY = "supereon.session";
/** Panels are redrawn this often; faster numbers cannot be read. */
const PANEL_INTERVAL_MS = 200;
const TOAST_MS = 9000;

interface Saved {
  speed: number;
  playing: boolean;
  preset: string;
  seed: number;
  level: number;
  history: Sample[];
}

/** What the page knows and what the user is looking at. Panels read it; only its methods change it. */
export class Session {
  readonly client: SimClient;
  readonly history = new History();

  planet = $state.raw<PlanetView | null>(null);
  world = $state.raw<WorldInfo | null>(null);
  metrics = $state.raw<Metrics | null>(null);
  status = $state.raw<SimStatus>({
    playing: false,
    targetSpeed: DEFAULT_SPEED,
    achievedSpeed: 0,
    stepsPerSecond: 0,
    seeking: null,
    presentYear: 0,
    snapshotYears: [],
    threads: 0,
    build: "",
  });
  /** Ascending by seq. */
  events = $state.raw<SimEvent[]>([]);
  toasts = $state.raw<SimEvent[]>([]);
  errors = $state.raw<string[]>([]);
  species = $state.raw<ReadonlyMap<number, SpeciesRecord>>(new Map());

  /** The speed the user asked for; the region view may run slower. */
  speed = $state(DEFAULT_SPEED);
  overlay = $state<Overlay>("biomes");
  zoom = $state<ZoomLevel>("planet");
  selected = $state.raw<number | null>(null);
  hovered = $state.raw<number | null>(null);
  detail = $state.raw<CellDetail | null>(null);
  watched = $state.raw<number | null>(null);
  treeOpen = $state(false);
  /** The cell shown close up, or null while the globe is shown. */
  ecosystem = $state.raw<CellDetail | null>(null);
  creating = $state(false);

  readonly capped = $derived(this.zoom === "region" && !this.treeOpen && this.speed > REGION_SPEED_LIMIT);
  readonly range: YearRange = $derived.by(() => {
    const from = this.status.snapshotYears[0] ?? 0;
    return { from, to: Math.max(this.status.presentYear, this.metrics?.year ?? 0, from + 1e6) };
  });
  readonly watchedRecord = $derived(this.watched === null ? null : (this.species.get(this.watched) ?? null));

  /** Newest frame, for reading single cells; not reactive because it changes up to 30 times a second. */
  frame: Frame | null = null;
  readonly #names = new NameBook();
  #resumeOnExit = false;
  #overlayBeforeRange: Overlay = "biomes";
  #detailBusy = false;
  #speciesBusy = false;
  #speciesYear = -1;
  #speciesAt = 0;
  #seekId = 0;

  constructor(client: SimClient) {
    this.client = client;
  }

  /** Subscribes to the worker and brings up a world. Returns the clean-up. */
  start(resumed: Promise<boolean>): () => void {
    const { client } = this;
    const stops = [
      client.onWorld((world) => {
        this.world = world;
        this.planet?.setWorld(world);
      }),
      client.onFrame((frame) => {
        this.frame = frame;
        this.history.add(frame.metrics);
        this.planet?.setFrame(frame);
      }),
      client.onStatus((status) => {
        // The present only moves back when the past was changed.
        if (status.presentYear < this.status.presentYear) this.#forgetAfter(status.presentYear);
        this.status = status;
      }),
      client.onEvent((event) => this.#addEvent(event)),
      client.onError((message) => this.fail(message)),
    ];
    const timer = setInterval(() => this.#refresh(), PANEL_INTERVAL_MS);
    const save = () => this.#save();
    addEventListener("pagehide", save);
    void this.#begin(resumed);
    return () => {
      clearInterval(timer);
      removeEventListener("pagehide", save);
      for (const stop of stops) stop();
    };
  }

  async #begin(resumed: Promise<boolean>): Promise<void> {
    try {
      if (!(await resumed)) {
        await this.newWorld({ preset: "earth", seed: 1, level: 5 });
        return;
      }
      const text = localStorage.getItem(STORAGE_KEY);
      const saved = text ? (JSON.parse(text) as Saved) : null;
      this.events = await this.client.events();
      if (saved) {
        this.speed = saved.speed ?? Infinity;
        const world = this.world;
        if (world && world.preset.id === saved.preset && world.seed === saved.seed && world.level === saved.level) {
          this.history.restore(saved.history.filter((sample) => sample.year <= this.status.presentYear));
        }
        if (saved.playing) this.client.play();
      }
      this.applySpeed();
    } catch (error) {
      this.fail(error);
    }
  }

  #save(): void {
    if (!this.world) return;
    const saved: Saved = {
      speed: this.speed,
      playing: this.status.playing || this.#resumeOnExit,
      preset: this.world.preset.id,
      seed: this.world.seed,
      level: this.world.level,
      history: this.history.samples,
    };
    // JSON has no Infinity: maximum speed is stored as null.
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  }

  /** Copies the newest numbers to the panels and asks the worker for whatever is on show. */
  #refresh(): void {
    const metrics = this.frame?.metrics;
    if (!metrics || metrics === this.metrics) return;
    this.metrics = metrics;
    if (this.selected !== null && !this.ecosystem) void this.#loadDetail();
    if ((this.treeOpen || this.watched !== null) && performance.now() - this.#speciesAt > 2000) void this.loadSpecies();
  }

  async #loadDetail(): Promise<void> {
    const cell = this.selected;
    if (cell === null || this.#detailBusy) return;
    this.#detailBusy = true;
    try {
      const detail = await this.client.cellDetail(cell);
      if (detail.populations.some((population) => !this.species.has(population.species))) await this.loadSpecies();
      if (this.selected === cell) this.detail = detail;
    } catch (error) {
      this.fail(error);
    } finally {
      this.#detailBusy = false;
    }
    if (this.selected !== null && this.selected !== cell) void this.#loadDetail();
  }

  nameOf(species: number): string {
    return this.#names.name(species, this.species);
  }

  async loadSpecies(): Promise<void> {
    const year = this.frame?.metrics.year ?? 0;
    if (this.#speciesBusy || year === this.#speciesYear) return;
    this.#speciesBusy = true;
    try {
      const species = new Map((await this.client.speciesTree()).map((record) => [record.id, record]));
      this.species = species;
      this.#speciesYear = year;
      this.#speciesAt = performance.now();
    } catch (error) {
      this.fail(error);
    } finally {
      this.#speciesBusy = false;
    }
  }

  #forgetAfter(year: number): void {
    this.history.truncate(year);
    this.events = this.events.filter((event) => event.year <= year);
  }

  #addEvent(event: SimEvent): void {
    const known = this.events.find((other) => other.seq === event.seq);
    // Replaying the past reports the same events again.
    if (known && known.year === event.year && known.code === event.code) return;
    this.events = [...this.events.filter((other) => other.seq < event.seq), event];
    this.toasts = [...this.toasts, event].slice(-3);
    setTimeout(() => this.dismissToast(event), TOAST_MS);
  }

  dismissToast(event: SimEvent): void {
    this.toasts = this.toasts.filter((other) => other !== event);
  }

  fail(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (!this.errors.includes(message)) this.errors = [...this.errors, message];
  }

  dismissError(message: string): void {
    this.errors = this.errors.filter((other) => other !== message);
  }

  async newWorld(options: NewWorldOptions): Promise<void> {
    this.creating = true;
    try {
      this.#resumeOnExit = false;
      this.ecosystem = null;
      await this.client.newWorld(options);
      this.#seekId++;
      this.history.restore([]);
      this.#names.clear();
      this.species = new Map();
      this.#speciesYear = -1;
      this.toasts = [];
      this.select(null);
      this.watch(null);
      this.events = await this.client.events();
      this.speed = DEFAULT_SPEED;
      this.applySpeed();
      this.client.play();
    } finally {
      this.creating = false;
    }
  }

  setSpeed(yearsPerSecond: number): void {
    this.speed = yearsPerSecond;
    this.applySpeed();
  }

  setZoom(level: ZoomLevel): void {
    this.zoom = level;
    this.applySpeed();
  }

  showTree(open: boolean): void {
    this.treeOpen = open;
    this.applySpeed();
  }

  applySpeed(): void {
    this.client.setSpeed(this.capped ? REGION_SPEED_LIMIT : this.speed);
  }

  togglePlay(): void {
    if (this.ecosystem || this.status.seeking) return;
    if (this.status.playing) this.client.pause();
    else this.client.play();
  }

  stepOnce(): void {
    if (!this.ecosystem && !this.status.seeking && !this.status.playing) this.client.stepOnce();
  }

  /** A newer seek replaces one that is still running. */
  async seek(year: number): Promise<void> {
    const id = ++this.#seekId;
    const { from } = this.range;
    const target = Math.round(Math.min(Math.max(year, from), this.status.presentYear) / YEARS_PER_STEP) * YEARS_PER_STEP;
    try {
      await this.client.seek(target);
    } catch (error) {
      if (id === this.#seekId) this.fail(error);
    }
  }

  /** Ends a running replay a little ahead of where it is; aiming behind it would start over from a snapshot. */
  stopSeek(): void {
    const { seeking } = this.status;
    if (seeking) void this.seek(Math.min(seeking.at + 100_000, seeking.to));
  }

  select(cell: number | null): void {
    if (cell === this.selected) return;
    this.selected = cell;
    this.detail = null;
    if (cell !== null) void this.#loadDetail();
  }

  watch(species: number | null): void {
    if (species === this.watched) return;
    if (species === null) {
      if (this.overlay === "range") this.overlay = this.#overlayBeforeRange;
    } else {
      if (this.overlay !== "range") this.#overlayBeforeRange = this.overlay;
      this.overlay = "range";
      void this.loadSpecies();
    }
    this.watched = species;
    this.client.watchSpecies(species);
  }

  async enterEcosystem(cell: number): Promise<void> {
    if (this.ecosystem || this.status.seeking) return;
    this.#resumeOnExit = this.status.playing;
    this.client.pause();
    this.select(cell);
    try {
      this.ecosystem = await this.client.cellDetail(cell);
    } catch (error) {
      this.fail(error);
      this.#resume();
    }
  }

  leaveEcosystem(): void {
    if (!this.ecosystem) return;
    this.ecosystem = null;
    this.#resume();
  }

  #resume(): void {
    if (this.#resumeOnExit) this.client.play();
    this.#resumeOnExit = false;
  }

  dropAsteroid(cell: number, diameterKm: number): void {
    this.client.triggerAsteroid(cell, diameterKm);
    this.planet?.flyTo(cell, "planet");
    this.planet?.impact(cell, diameterKm);
  }
}

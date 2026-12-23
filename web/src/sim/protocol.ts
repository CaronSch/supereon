/**
 * The contract between the simulation worker and the page. Everything the UI and the renderers know
 * about the world arrives through these types; they mirror the serde types in `sim-core`.
 */

export const YEARS_PER_STEP = 1000;

/** How a population gets its energy. Matches `sim_core::Energy`. */
export enum Energy {
  Chemical = 0,
  AnoxygenicLight = 1,
  OxygenicLight = 2,
  Prey = 3,
}

/** Where a population lives. Matches `sim_core::Medium`. */
export enum Medium {
  Water = 0,
  Land = 1,
  Air = 2,
}

/** Why a species died out. Matches `sim_core::Cause`. */
export enum Cause {
  Outcompeted = 0,
  ScarcePrey = 1,
  LittleLight = 2,
  Cold = 3,
  Heat = 4,
  Eaten = 5,
  Air = 6,
  Asteroid = 7,
  Evolved = 8,
}

/** Matches `sim_core::Biome`. "Liquid" is whatever the preset's solvent is. */
export enum Biome {
  DeepLiquid = 0,
  ShallowLiquid = 1,
  FrozenLiquid = 2,
  IceSheet = 3,
  ColdDesert = 4,
  Tundra = 5,
  ColdForest = 6,
  Grassland = 7,
  TemperateForest = 8,
  HotDesert = 9,
  Savanna = 10,
  Rainforest = 11,
  Scorched = 12,
}

export interface Gas {
  /** Display name, e.g. "O₂". */
  name: string;
  /** Partial pressure in bar. */
  bar: number;
}

export interface PresetInfo {
  id: string;
  name: string;
  description: string;
  /** Blackbody temperature of the star in K, for light colour. */
  starTemperature: number;
  /** One side always faces the star. The point facing it is cell-space direction (1, 0, 0). */
  tidallyLocked: boolean;
  /** Surface gravity relative to Earth. */
  gravity: number;
  solvent: { name: string; freezeK: number; boilK: number };
}

/** Sent once whenever a world is created, loaded or migrated. */
export interface WorldInfo {
  preset: PresetInfo;
  seed: number;
  level: number;
  cellCount: number;
  /** Cell centres as unit vectors, xyz per cell. The rotation axis is +y. */
  positions: Float32Array;
  /** Six neighbours per cell, in order around the cell. Pentagons repeat their own index last. */
  neighbours: Uint32Array;
  /** Metres above (positive) or below (negative) sea level. */
  elevation: Float32Array;
}

/** World-level numbers. Same shape as one line of `sim-cli run --json`. */
export interface Metrics {
  year: number;
  livingSpecies: number;
  /** Species that ever existed. */
  totalSpecies: number;
  /** Species that ever died out, indexed by `Cause`. */
  extinctions: number[];
  /** Mean number of populations in cells that hold any life. */
  meanRichness: number;
  /** Fraction of cells that hold life. */
  occupied: number;
  /** Total living biomass in Gt C. */
  biomass: number;
  /** Biomass per energy source in Gt C, indexed by `Energy`. */
  biomassByEnergy: [number, number, number, number];
  /** Biomass per medium in Gt C, indexed by `Medium`. */
  biomassByMedium: [number, number, number];
  /** [oxidant, carbon, reduced], each named by the preset. */
  gases: [Gas, Gas, Gas];
  meanTemperature: number;
  iceFraction: number;
  /** log10 kg of the largest living species. */
  maxLogMass: number;
  /** Transitions reached, e.g. "oxygenicPhotosynthesis". */
  transitions: string[];
}

/** Per-cell state copied out of the simulation after a batch of steps. */
export interface Frame {
  metrics: Metrics;
  /** K. */
  temperature: Float32Array;
  /** Metres of liquid per year. */
  precipitation: Float32Array;
  /** kg C per m², all populations. */
  biomass: Float32Array;
  /** Number of populations in the cell. */
  richness: Uint8Array;
  biome: Uint8Array;
  /** Species id with the most biomass, 0 when the cell is empty. */
  dominant: Uint32Array;
  /** Hue gene of the dominant population, 0..1. */
  dominantHue: Float32Array;
  /** kg C per m² of the watched species; all zero when none is watched. */
  watched: Float32Array;
}

export interface Traits {
  /** log10 body mass in kg. */
  logMass: number;
  /** log10 (own mass / prey mass) the population hunts best. */
  preyRatio: number;
  /** K. */
  tempOptimum: number;
  /** Width of the thermal niche in K. */
  tempTolerance: number;
  /** Tolerance of the oxidant, 0..1. */
  chemTolerance: number;
  /** log10 fraction of biomass that leaves the cell per step. */
  dispersal: number;
  /** Body-plan genes, 0..1 each; drawing only. */
  segments: number;
  symmetry: number;
  limbs: number;
  hue: number;
}

export interface Population {
  species: number;
  energy: Energy;
  medium: Medium;
  /** kg C per m². */
  biomass: number;
  /** Individuals per km². */
  density: number;
  traits: Traits;
}

export interface CellDetail {
  cell: number;
  year: number;
  /** Degrees. */
  latitude: number;
  longitude: number;
  elevation: number;
  temperature: number;
  precipitation: number;
  biome: Biome;
  /** Yearly mean light relative to the mean on Earth; above 1 near the equator. */
  light: number;
  /** Sorted by biomass, largest first. */
  populations: Population[];
}

export interface SpeciesRecord {
  id: number;
  /** 0 for the founders. */
  parent: number;
  bornYear: number;
  /** null while alive. */
  diedYear: number | null;
  /** null while alive, and when an older build did not record it. */
  cause: Cause | null;
  energy: Energy;
  medium: Medium;
  /** Traits at the time the species was named. */
  traits: Traits;
  /** Gt C now, and at its peak. */
  biomass: number;
  peakBiomass: number;
  /** Cells occupied now. */
  cells: number;
}

export type EventKind =
  | "transition"
  | "impact"
  /** A large volcanic eruption veiled the sky. */
  | "eruption"
  | "massExtinction"
  /** An observer found something worth a new feature; the page forwards it to the agent daemon. */
  | "trigger"
  /** A new feature was hot-reloaded into the running world. */
  | "feature";

export interface SimEvent {
  /** Increases by one per event within a world. */
  seq: number;
  year: number;
  kind: EventKind;
  /** Machine-readable name, e.g. "oxygenicPhotosynthesis", "stagnantDiversity". */
  code: string;
  /** One sentence for people. */
  text: string;
}

export interface SimStatus {
  playing: boolean;
  /** Requested years per second; Infinity means as fast as possible. */
  targetSpeed: number;
  /** Years per second actually achieved, averaged over about a second. */
  achievedSpeed: number;
  stepsPerSecond: number;
  /** Set while a seek replays from a snapshot. */
  seeking: { from: number; to: number; at: number } | null;
  /** Latest year reached on this timeline; seeking never goes past it. */
  presentYear: number;
  /** Years that have a stored snapshot, ascending. Rewind reaches back to the first. */
  snapshotYears: number[];
  threads: number;
  /** Identifies the simulation build; snapshots from another build are migrated, not replayed. */
  build: string;
}

export interface NewWorldOptions {
  preset: string;
  seed: number;
  /** Geodesic subdivision level: 5 is 10,242 cells, 3 is 642. */
  level: number;
}

type Unsubscribe = () => void;

/** The page's handle on the worker. Implemented in `client.ts`. */
export interface SimClient {
  presets(): Promise<PresetInfo[]>;
  /** Replaces the running world and its snapshots. */
  newWorld(options: NewWorldOptions): Promise<WorldInfo>;
  play(): void;
  pause(): void;
  /** Runs one 1,000-year step while paused. */
  stepOnce(): void;
  setSpeed(yearsPerSecond: number): void;
  /** Loads the nearest earlier snapshot and replays to `year`. */
  seek(year: number): Promise<void>;
  /** Ends a running seek, paused at the year it has reached. */
  stopSeek(): void;
  /** Applied at the start of the next step and logged, so replays repeat it. */
  triggerAsteroid(cell: number, diameterKm: number): void;
  /** Fills `Frame.watched` with this species' range; null stops. */
  watchSpecies(id: number | null): void;
  cellDetail(cell: number): Promise<CellDetail>;
  /** Living species plus the extinct ones the simulation kept. */
  speciesTree(): Promise<SpeciesRecord[]>;
  events(): Promise<SimEvent[]>;
  /** Saves the running world so the page can reload with new code and carry on. */
  prepareReload(feature: { title: string; id: string }): Promise<void>;
  onWorld(callback: (world: WorldInfo) => void): Unsubscribe;
  onFrame(callback: (frame: Frame) => void): Unsubscribe;
  onStatus(callback: (status: SimStatus) => void): Unsubscribe;
  onEvent(callback: (event: SimEvent) => void): Unsubscribe;
  onError(callback: (message: string) => void): Unsubscribe;
}

import type { CellDetail, Frame, Metrics, WorldInfo } from "../sim/protocol";

/** What colours the globe. */
export type Overlay =
  | "biomes"
  | "species"
  | "biomass"
  | "diversity"
  | "temperature"
  | "precipitation"
  | "elevation"
  /** The range and migration of the watched species. */
  | "range";

export type ZoomLevel = "planet" | "region";

export interface PlanetEvents {
  pick(cell: number): void;
  hover(cell: number | null): void;
  zoomLevel(level: ZoomLevel): void;
  /** The user kept zooming in past the region view: open the ecosystem at this cell. */
  enter(cell: number): void;
}

/** The globe, from full planet down to about 1,000 km. Implemented in `planet/view.ts`. */
export interface PlanetView {
  setWorld(world: WorldInfo): void;
  setFrame(frame: Frame): void;
  setOverlay(overlay: Overlay): void;
  /** Highlights a cell; null clears it. */
  setSelected(cell: number | null): void;
  /** Dispersal trait (log10 fraction per step) of the watched species, for migration arrows. */
  setWatchedDispersal(dispersal: number | null): void;
  /** Turns the camera to a cell. */
  flyTo(cell: number, level: ZoomLevel): void;
  /** Plays an impact at a cell. */
  impact(cell: number, diameterKm: number): void;
  stats(): RenderStats;
  dispose(): void;
}

export interface EcosystemEvents {
  /** The user zoomed out: go back to the globe. */
  exit(): void;
  /** The user clicked a creature. */
  pick(species: number): void;
}

/** Creatures of one cell, about 1 km across. Implemented in `ecosystem/view.ts`. */
export interface EcosystemView {
  setScene(cell: CellDetail, world: WorldInfo, metrics: Metrics): void;
  /** Makes the creatures of a species glow; null clears it. The page decides, clicks only report. */
  setWatched(species: number | null): void;
  stats(): RenderStats & { creatures: number };
  dispose(): void;
}

export interface RenderStats {
  fps: number;
  backend: "webgpu" | "webgl2";
}

export type CreatePlanetView = (canvas: HTMLCanvasElement, events: PlanetEvents) => Promise<PlanetView>;
export type CreateEcosystemView = (canvas: HTMLCanvasElement, events: EcosystemEvents) => Promise<EcosystemView>;

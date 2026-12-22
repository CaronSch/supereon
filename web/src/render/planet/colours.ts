import { Biome, type Frame, type WorldInfo } from "../../sim/protocol";
import type { Overlay } from "../types";

/** A colour scale. The globe is painted from the same stops, so a legend always matches it. */
export interface RampLegend {
  kind: "ramp";
  label: string;
  unit: string;
  /** Values at the two ends of the gradient. */
  min: number;
  max: number;
  /** On a log scale, equal distances are equal factors. */
  scale: "linear" | "log";
  /** Evenly spaced colours from min to max. */
  stops: string[];
  /** The stops as a CSS `linear-gradient`, min on the left. */
  gradient: string;
}

export interface SwatchLegend {
  kind: "swatches";
  label: string;
  /** Empty when every species has its own colour. */
  swatches: { label: string; colour: string }[];
}

export type Legend = RampLegend | SwatchLegend;

type RGB = readonly [number, number, number];

interface Ramp {
  label: string;
  unit: string;
  min: number;
  max: number;
  scale: "linear" | "log";
  /** Added to the simulation's value to get the shown unit. */
  offset: number;
  /** The per-cell values this scale colours. */
  read: (frame: Frame, world: WorldInfo) => Float32Array | Uint8Array;
  stops: readonly string[];
  /** 256 interpolated sRGB colours. */
  table: Uint8Array;
}

const rgb = (hex: string): RGB => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];
const hex = (c: RGB) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);

function ramp(
  label: string,
  unit: string,
  [min, max]: readonly [number, number],
  scale: "linear" | "log",
  stops: readonly string[],
  read: Ramp["read"],
  offset = 0,
): Ramp {
  const colours = stops.map(rgb);
  const table = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const at = (i / 255) * (stops.length - 1);
    const from = Math.min(Math.floor(at), stops.length - 2);
    table.set(mix(colours[from], colours[from + 1], at - from), i * 3);
  }
  return { label, unit, min, max, scale, offset, read, stops, table };
}

const VIRIDIS = ["#440154", "#472d7b", "#3b528b", "#2c728e", "#21918c", "#28ae80", "#5ec962", "#addc30", "#fde725"];
const MAKO = ["#dcc48e", "#c3cf9b", "#8fcaa0", "#54b8a6", "#349aa9", "#2f7aa3", "#345a97", "#36397a", "#251d4f"];
const PLASMA = ["#2a0a5e", "#5b02a3", "#8b0aa5", "#b83289", "#db5c68", "#f48849", "#febd2a", "#f0f921"];
/** Pale at the middle, which is the solvent's freezing point. */
const TEMPERATURE = ["#1d2f7a", "#2f62b5", "#5b9bd2", "#a5cde4", "#f3f1e6", "#fbcf8a", "#f0935a", "#d14a3d", "#80152c"];
/** The middle is sea level. */
const RELIEF = ["#0b1f45", "#123a6b", "#1f5f95", "#4a93bd", "#a5d3dc", "#5f9a5b", "#b9b56b", "#b98a55", "#9a7a70", "#f5f3f0"];
const RANGE = ["#5a2a86", "#8e2f93", "#c43d85", "#ec5f67", "#fb9555", "#fdc95f", "#fcf6b0"];

const BIOMASS = ramp("Living biomass", "kg C/m²", [1e-5, 1], "log", VIRIDIS, (frame) => frame.biomass);
const DIVERSITY = ramp("Populations per cell", "", [0, 32], "linear", PLASMA, (frame) => frame.richness);
const PRECIPITATION = ramp("Precipitation", "m/yr", [0.01, 3], "log", MAKO, (frame) => frame.precipitation);
const WATCHED = ramp("Biomass of this species", "kg C/m²", [1e-6, 0.1], "log", RANGE, (frame) => frame.watched);

/** Bare and fully grown colour of each biome, indexed by `Biome`. */
type BiomePalette = { bare: RGB; grown: RGB }[];

export interface Palette {
  biomes: BiomePalette;
  temperature: Ramp;
  elevation: Ramp;
}

const BIOME_NAMES: Record<Biome, string> = {
  [Biome.DeepLiquid]: "Deep sea",
  [Biome.ShallowLiquid]: "Shallow sea",
  [Biome.FrozenLiquid]: "Sea ice",
  [Biome.IceSheet]: "Ice sheet",
  [Biome.ColdDesert]: "Cold desert",
  [Biome.Tundra]: "Tundra",
  [Biome.ColdForest]: "Cold forest",
  [Biome.Grassland]: "Grassland",
  [Biome.TemperateForest]: "Temperate forest",
  [Biome.HotDesert]: "Hot desert",
  [Biome.Savanna]: "Savanna",
  [Biome.Rainforest]: "Rainforest",
  [Biome.Scorched]: "Scorched",
};

/** Deep and shallow sea, each bare and full of life, for the three kinds of solvent. */
function seaColours(freezeK: number): [string, string, string, string] {
  if (freezeK > 250) return ["#0d3261", "#104a66", "#318bb0", "#3da394"]; // water
  if (freezeK > 150) return ["#232a5c", "#2c3f63", "#6d86b8", "#6fa0a0"]; // ammonia–water
  return ["#1a100b", "#2a2012", "#5e4226", "#6c6030"]; // methane–ethane
}

export function createPalette(world: WorldInfo): Palette {
  const { freezeK, boilK } = world.preset.solvent;
  const [deep, deepGrown, shallow, shallowGrown] = seaColours(freezeK);
  // Hydrocarbon worlds are covered in orange organic dust.
  const dust = (c: string): RGB => (freezeK > 150 ? rgb(c) : mix(rgb(c), [176, 112, 48], 0.55));
  const biome = (bare: string, grown: string) => ({ bare: dust(bare), grown: dust(grown) });
  const span = (boilK - freezeK) * 0.6;
  const highest = world.elevation.reduce((most, metres) => Math.max(most, Math.abs(metres)), 1);
  const unit = 10 ** Math.floor(Math.log10(highest)) / 2;
  const relief = Math.ceil(highest / unit) * unit;
  return {
    biomes: [
      { bare: rgb(deep), grown: rgb(deepGrown) },
      { bare: rgb(shallow), grown: rgb(shallowGrown) },
      biome("#cfe3ee", "#c3dcdc"),
      biome("#e1e9f0", "#d6e2de"),
      biome("#a39a8f", "#95967f"),
      biome("#958c7e", "#8a9a68"),
      biome("#8b7d6c", "#3d6f56"),
      biome("#b39c76", "#93b25a"),
      biome("#a0866a", "#4c9150"),
      biome("#dcb67f", "#c9b26a"),
      biome("#c49d68", "#b0ac4c"),
      biome("#99714f", "#237a42"),
      biome("#6b4139", "#74503c"),
    ],
    temperature: ramp(
      "Temperature",
      "°C",
      [freezeK - span - 273.15, freezeK + span - 273.15],
      "linear",
      TEMPERATURE,
      (frame) => frame.temperature,
      -273.15,
    ),
    elevation: ramp("Elevation", "m", [-relief, relief], "linear", RELIEF, (_, { elevation }) => elevation),
  };
}

function rampOf(overlay: Overlay, palette: Palette): Ramp | null {
  switch (overlay) {
    case "biomass":
      return BIOMASS;
    case "diversity":
      return DIVERSITY;
    case "temperature":
      return palette.temperature;
    case "precipitation":
      return PRECIPITATION;
    case "elevation":
      return palette.elevation;
    case "range":
      return WATCHED;
    case "biomes":
    case "species":
      return null;
  }
}

/** Describes the colours of an overlay, taken from the same scales the globe is painted with. */
export function legend(overlay: Overlay, world: WorldInfo): Legend {
  const palette = createPalette(world);
  const ramp = rampOf(overlay, palette);
  if (ramp) {
    const { label, unit, min, max, scale } = ramp;
    const stops = [...ramp.stops];
    return { kind: "ramp", label, unit, min, max, scale, stops, gradient: `linear-gradient(to right, ${stops.join(", ")})` };
  }
  if (overlay === "species") return { kind: "swatches", label: "Most common species, one colour each", swatches: [] };
  return {
    kind: "swatches",
    label: "Biomes",
    swatches: palette.biomes.map(({ grown }, biome) => ({ label: BIOME_NAMES[biome as Biome], colour: hex(grown) })),
  };
}

const LOG10 = Math.LOG10E;

/** Position of a value on a ramp, 0..1. */
function place(ramp: Ramp, value: number): number {
  if (ramp.scale === "linear") return clamp01((value + ramp.offset - ramp.min) / (ramp.max - ramp.min));
  if (!(value > 0)) return 0;
  const from = Math.log(ramp.min) * LOG10;
  return clamp01((Math.log(value) * LOG10 - from) / (Math.log(ramp.max) * LOG10 - from));
}

/** 0..1 pseudo-random number per integer. */
const hash = (n: number) => (Math.imul(n ^ (n >>> 15), 0x9e3779b1) >>> 0) / 4294967296;

const gamma = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * clamp01(v) : 1.055 * Math.pow(Math.min(v, 1), 1 / 2.4) - 0.055);

/** Writes an OKLCH colour, whose lightness looks the same for every hue, as sRGB bytes. */
function writeOklch(out: Uint8Array, at: number, lightness: number, chroma: number, hue: number) {
  const a = chroma * Math.cos(hue * Math.PI * 2);
  const b = chroma * Math.sin(hue * Math.PI * 2);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  out[at] = gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  out[at + 1] = gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  out[at + 2] = gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
}

function writeBiome(out: Uint8Array, at: number, cell: number, frame: Frame, world: WorldInfo, palette: Palette) {
  const biome = frame.biome[cell];
  const life = clamp01((Math.log10(frame.biomass[cell] + 1e-9) + 4.5) / 3);
  let { bare, grown } = palette.biomes[biome];
  let r = bare[0] + (grown[0] - bare[0]) * life;
  let g = bare[1] + (grown[1] - bare[1]) * life;
  let b = bare[2] + (grown[2] - bare[2]) * life;
  if (biome <= Biome.ShallowLiquid) {
    // Depth shades the sea continuously; the two sea biomes are only its ends.
    ({ bare, grown } = palette.biomes[Biome.DeepLiquid]);
    const shallow = palette.biomes[Biome.ShallowLiquid];
    const t = Math.exp(world.elevation[cell] / 1500);
    const live = life * 0.8;
    r = bare[0] + (grown[0] - bare[0]) * live;
    g = bare[1] + (grown[1] - bare[1]) * live;
    b = bare[2] + (grown[2] - bare[2]) * live;
    r += (shallow.bare[0] + (shallow.grown[0] - shallow.bare[0]) * live - r) * t;
    g += (shallow.bare[1] + (shallow.grown[1] - shallow.bare[1]) * live - g) * t;
    b += (shallow.bare[2] + (shallow.grown[2] - shallow.bare[2]) * live - b) * t;
  } else if (biome > Biome.IceSheet && life > 0) {
    // The dominant population lends the land a little of its own colour.
    writeOklch(out, at, 0.6, 0.1, frame.dominantHue[cell]);
    const tint = 0.09 * life;
    r += (out[at] - r) * tint;
    g += (out[at + 1] - g) * tint;
    b += (out[at + 2] - b) * tint;
  }
  const shade = 0.96 + 0.08 * hash(cell + 1);
  out[at] = Math.min(r * shade, 255);
  out[at + 1] = Math.min(g * shade, 255);
  out[at + 2] = Math.min(b * shade, 255);
}

/** Writes the sRGB colour of every cell for an overlay. `out` holds four bytes per cell. */
export function paint(overlay: Overlay, frame: Frame, world: WorldInfo, palette: Palette, out: Uint8Array) {
  const cells = world.cellCount;
  if (overlay === "biomes") {
    for (let cell = 0; cell < cells; cell++) writeBiome(out, cell * 4, cell, frame, world, palette);
    return;
  }
  if (overlay === "species") {
    for (let cell = 0; cell < cells; cell++) {
      const id = frame.dominant[cell];
      if (id === 0) {
        out[cell * 4] = 46;
        out[cell * 4 + 1] = 48;
        out[cell * 4 + 2] = 54;
        continue;
      }
      const hue = frame.dominantHue[cell] + (hash(id) - 0.5) * 0.3;
      writeOklch(out, cell * 4, 0.52 + 0.28 * hash(id + 0x5bd1), 0.09 + 0.07 * hash(id + 0x1b87), hue);
    }
    return;
  }
  const ramp = rampOf(overlay, palette)!;
  const values = ramp.read(frame, world);
  for (let cell = 0; cell < cells; cell++) {
    const at = cell * 4;
    const value = values[cell];
    if (overlay === "range" && value <= 0) {
      writeBiome(out, at, cell, frame, world, palette);
      const grey = (out[at] + out[at + 1] + out[at + 2]) / 3;
      out[at] = 14 + 0.2 * grey + 0.16 * out[at];
      out[at + 1] = 16 + 0.2 * grey + 0.16 * out[at + 1];
      out[at + 2] = 20 + 0.2 * grey + 0.16 * out[at + 2];
      continue;
    }
    const from = Math.round(place(ramp, value) * 255) * 3;
    out[at] = ramp.table[from];
    out[at + 1] = ramp.table[from + 1];
    out[at + 2] = ramp.table[from + 2];
  }
}

/** Writes what the surface is made of: red for open liquid, green for ice. */
export function paintSurface(frame: Frame, out: Uint8Array) {
  const { biome } = frame;
  for (let cell = 0; cell < biome.length; cell++) {
    out[cell * 4] = biome[cell] <= Biome.ShallowLiquid ? 255 : 0;
    out[cell * 4 + 1] = biome[cell] === Biome.FrozenLiquid || biome[cell] === Biome.IceSheet ? 255 : 0;
  }
}

/** Approximate sRGB colour of a black body, for star light. */
export function starColour(kelvin: number): RGB {
  const t = Math.min(Math.max(kelvin, 1000), 15000) / 100;
  const r = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332;
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  return [Math.min(r, 255), Math.min(Math.max(g, 0), 255), Math.min(Math.max(b, 0), 255)];
}

import { Biome, Cause, Energy, Medium, type EventKind } from "../sim/protocol";

export const ENERGIES = [Energy.Chemical, Energy.AnoxygenicLight, Energy.OxygenicLight, Energy.Prey] as const;
export const MEDIA = [Medium.Water, Medium.Land, Medium.Air] as const;

/** `oxidant` is the preset's name for its oxidising gas. */
export function energyName(energy: Energy, oxidant: string): string {
  switch (energy) {
    case Energy.Chemical:
      return "Chemicals";
    case Energy.AnoxygenicLight:
      return `Light, no ${oxidant}`;
    case Energy.OxygenicLight:
      return `Light, makes ${oxidant}`;
    case Energy.Prey:
      return "Prey";
  }
}

export const ENERGY_COLOURS: Record<Energy, string> = {
  [Energy.Chemical]: "#d9a440",
  [Energy.AnoxygenicLight]: "#b07cc6",
  [Energy.OxygenicLight]: "#74b35f",
  [Energy.Prey]: "#dc6a55",
};

export const MEDIUM_NAMES: Record<Medium, string> = {
  [Medium.Water]: "Water",
  [Medium.Land]: "Land",
  [Medium.Air]: "Air",
};

export const MEDIUM_PHRASES: Record<Medium, string> = {
  [Medium.Water]: "in water",
  [Medium.Land]: "on land",
  [Medium.Air]: "in the air",
};

export const MEDIUM_COLOURS: Record<Medium, string> = {
  [Medium.Water]: "#4f9bd0",
  [Medium.Land]: "#bd8f50",
  [Medium.Air]: "#d5dde3",
};

export const CAUSES: Record<Cause, { name: string; colour: string }> = {
  [Cause.Outcompeted]: { name: "Outcompeted for food", colour: "#d9a440" },
  [Cause.ScarcePrey]: { name: "Prey became too rare", colour: "#dc6a55" },
  [Cause.LittleLight]: { name: "Too little light or rain", colour: "#74b35f" },
  [Cause.Cold]: { name: "Too cold", colour: "#5a8fe0" },
  [Cause.Heat]: { name: "Too hot", colour: "#f2a07b" },
  [Cause.Eaten]: { name: "Eaten by predators", colour: "#b07cc6" },
  [Cause.Air]: { name: "The air changed", colour: "#5fc0b5" },
  [Cause.Asteroid]: { name: "Asteroid impact", colour: "#ffffff" },
  [Cause.Evolved]: { name: "Evolved into another species", colour: "#c3cf6b" },
};

export const BIOME_NAMES: Record<Biome, string> = {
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

export const EVENT_KINDS: Record<EventKind, { name: string; colour: string }> = {
  transition: { name: "Transition", colour: "#8fd0a4" },
  impact: { name: "Impact", colour: "#ff9a62" },
  eruption: { name: "Eruption", colour: "#e3c75a" },
  massExtinction: { name: "Mass extinction", colour: "#ef6a6a" },
  trigger: { name: "Observation", colour: "#9aa7b4" },
  feature: { name: "New feature", colour: "#86b8f2" },
};

export function hueColour(hue: number): string {
  return `oklch(0.74 0.13 ${(hue * 360).toFixed(0)})`;
}

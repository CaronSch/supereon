import { Biome, Energy, Medium, type CellDetail, type Population } from "../../sim/protocol";
import { clamp } from "./random";

export enum Form {
  Plant,
  Vent,
  Animal,
  Microbe,
}

export enum Motion {
  Rooted,
  Walk,
  Swim,
  Fly,
  /** Hangs in the air or water and pulses along. */
  Drift,
}

/** One population as it appears in the scene. */
export interface Group {
  population: Population;
  form: Form;
  motion: Motion;
  /** Water life of a land cell; it lives in the pond. */
  inPond: boolean;
  /** Body length or plant height in scene units. */
  size: number;
  count: number;
  /** Indices of the groups it eats. */
  eats: number[];
  /** Eats other animals, not only plants and microbes. */
  carnivore: boolean;
}

export interface Sample {
  liquid: boolean;
  /** A land cell that also holds water life. */
  pond: boolean;
  /** The cell holds nothing visible to the naked eye, so the scene shows microbes under magnification. */
  magnified: boolean;
  groups: Group[];
  /** Populations shown as mats, blooms and tinted water. Empty when magnified. */
  microbes: Population[];
}

/** log10 kg below which a creature is too small to see. */
const VISIBLE_LOG_MASS = -9;
const MIN_CREATURES = 500;
const MAX_CREATURES = 1500;
const MIN_PER_GROUP = 4;
/** Part of the creatures that live in the pond when there is life on land as well. */
const POND_SHARE = 0.28;
/** Anything bigger would stick out of the pond. */
const POND_SIZE = 8;
/**
 * Real numbers span many orders of magnitude; these powers bring them into one scene. Animals count
 * by head, plants by biomass, so a forest shows its trees and not only its moss.
 */
const DENSITY_POWER = 0.18;
const BIOMASS_POWER = 0.4;
/** How far, in log10 mass ratio, a meal may be from the ratio a hunter prefers. */
const DIET_WINDOW = 2;

export function isLiquid(biome: Biome): boolean {
  return biome === Biome.DeepLiquid || biome === Biome.ShallowLiquid || biome === Biome.FrozenLiquid;
}

function isMicrobe(population: Population): boolean {
  return population.traits.logMass < VISIBLE_LOG_MASS;
}

/** True when the cell only holds microbes and the scene shows them magnified. */
function isMagnified(cell: CellDetail): boolean {
  return cell.populations.length > 0 && cell.populations.every(isMicrobe);
}

/** What the scale of the scene is, for the UI. */
export function scaleLabel(cell: CellDetail): string {
  if (cell.populations.length === 0) return "About 1 km across. Nothing lives here.";
  return isMagnified(cell)
    ? "Only microbes live here. A drop of their world, about 1 mm across."
    : "About 1 km across. Creatures are drawn larger than life.";
}

export function sample(cell: CellDetail): Sample {
  const liquid = isLiquid(cell.biome);
  const magnified = isMagnified(cell);
  const shown = magnified ? cell.populations : cell.populations.filter((p) => !isMicrobe(p));
  const groups = shown.map((population) => createGroup(population, cell, magnified, liquid));
  linkDiets(groups);
  allocate(groups);
  const pond = groups.some((group) => group.inPond);
  return { liquid, pond, magnified, groups, microbes: magnified ? [] : cell.populations.filter(isMicrobe) };
}

function createGroup(population: Population, cell: CellDetail, magnified: boolean, liquid: boolean): Group {
  const { logMass } = population.traits;
  const form = formOf(population, magnified);
  const size = magnified
    ? 1.1 * 10 ** (0.075 * clamp(logMass + 18, 0, 9))
    : 1.1 * 10 ** (0.067 * clamp(logMass - VISIBLE_LOG_MASS, 0, 15));
  const inPond = !liquid && !magnified && population.medium === Medium.Water;
  const height = form === Form.Plant ? size * 1.9 : form === Form.Vent ? size * 1.3 : size;
  return {
    population,
    form,
    motion: motionOf(population, form, cell),
    inPond,
    size: inPond ? Math.min(height, POND_SIZE) : height,
    count: 0,
    eats: [],
    carnivore: false,
  };
}

function formOf({ energy }: Population, magnified: boolean): Form {
  if (magnified) return Form.Microbe;
  if (energy === Energy.Prey) return Form.Animal;
  return energy === Energy.Chemical ? Form.Vent : Form.Plant;
}

function motionOf({ medium, traits }: Population, form: Form, cell: CellDetail): Motion {
  if (form === Form.Microbe) return traits.limbs > 0.3 ? Motion.Swim : Motion.Drift;
  if (form !== Form.Animal) {
    const floats = medium === Medium.Air || (form === Form.Plant && cell.biome === Biome.DeepLiquid);
    return floats ? Motion.Drift : Motion.Rooted;
  }
  if (medium === Medium.Air) return isRadial(traits.symmetry) ? Motion.Drift : Motion.Fly;
  if (medium === Medium.Land) return Motion.Walk;
  if (isRadial(traits.symmetry)) return traits.segments > 0.6 ? Motion.Walk : Motion.Drift;
  // Many-legged bodies with few segments read as crabs: they walk on the sea floor.
  return traits.limbs > 0.4 && traits.segments < 0.45 ? Motion.Walk : Motion.Swim;
}

export function isRadial(symmetry: number): boolean {
  return symmetry < 0.35;
}

function linkDiets(groups: Group[]): void {
  for (const eater of groups) {
    const { energy, traits } = eater.population;
    if (energy !== Energy.Prey) continue;
    groups.forEach((food, index) => {
      if (food === eater || food.inPond !== eater.inPond) return;
      const ratio = traits.logMass - food.population.traits.logMass;
      if (Math.abs(ratio - traits.preyRatio) > DIET_WINDOW) return;
      eater.eats.push(index);
      if (food.population.energy === Energy.Prey) eater.carnivore = true;
    });
  }
}

/** Shares out 500 to 1,500 creatures, with a few of every population and room for the big ones. */
function allocate(groups: Group[]): void {
  if (groups.length === 0) return;
  const total = Math.round(MIN_CREATURES + (MAX_CREATURES - MIN_CREATURES) * (1 - Math.exp(-groups.length / 9)));
  const wet = groups.filter((group) => group.inPond);
  const dry = groups.filter((group) => !group.inPond);
  const wetTotal = Math.round(total * split(wet, dry, POND_SHARE));
  for (const [place, count] of [[wet, wetTotal], [dry, total - wetTotal]] as const) {
    const moving = place.filter((group) => group.motion !== Motion.Rooted);
    const rooted = place.filter((group) => group.motion === Motion.Rooted);
    const movingCount = Math.round(count * split(moving, rooted, 0.6));
    share(moving, movingCount);
    share(rooted, count - movingCount);
  }

  // Few, large species leave places over; hand them out until the scene is full enough.
  let missing = MIN_CREATURES - groups.reduce((sum, group) => sum + group.count, 0);
  for (let i = 0; missing > 0; i = (i + 1) % groups.length) {
    const extra = Math.min(missing, Math.ceil(MIN_CREATURES / groups.length / 4));
    groups[i].count += extra;
    missing -= extra;
  }
}

/** The first part's share of the total, or everything when the other part is empty. */
function split(first: Group[], second: Group[], share: number): number {
  if (first.length === 0) return 0;
  return second.length === 0 ? 1 : share;
}

function share(groups: Group[], total: number): void {
  let left = total;
  let open = [...groups].sort((a, b) => room(a) - room(b));
  while (open.length > 0) {
    const [group, ...rest] = open;
    const weight = open.reduce((sum, other) => sum + weightOf(other), 0);
    const fair = Math.round((left * weightOf(group)) / weight);
    group.count = Math.max(MIN_PER_GROUP, Math.min(room(group), fair));
    left = Math.max(0, left - group.count);
    open = rest;
  }
}

function weightOf(group: Group): number {
  const { density, biomass } = group.population;
  return group.motion === Motion.Rooted ? Math.max(biomass, 1e-9) ** BIOMASS_POWER : Math.max(density, 1e-6) ** DENSITY_POWER;
}

/** How many of a kind fit before the big ones crowd everything else out. */
function room(group: Group): number {
  return Math.round((group.motion === Motion.Rooted ? 8000 : 2600) / group.size ** 1.7);
}

import type { BufferGeometry } from "three/webgpu";
import type { Random } from "../random";
import { Form, type Group } from "../sample";
import { buildAnimal } from "./animals";
import { buildMicrobe } from "./microbes";
import { buildPlant, buildVentLife } from "./plants";

/** How the whole body bends in the vertex shader, in body lengths. */
export interface Flex {
  /** Side-to-side wave running from head to tail. */
  bend?: number;
  /** Bell pulse of radial swimmers. */
  pulse?: number;
  /** Swaying of stems and tentacles, growing with distance from the origin. */
  sway?: number;
  /** Largest wing or fin angle in radians. */
  beat?: number;
}

export interface Body {
  geometry: BufferGeometry;
  flex: Flex;
}

/** What the look of a body depends on besides its own genes. */
export interface Surroundings {
  liquid: boolean;
  gravity: number;
  /** Colour temperature of the star in K; plants under red stars are darker. */
  starTemperature: number;
}

export function buildBody(group: Group, random: Random, surroundings: Surroundings): Body {
  switch (group.form) {
    case Form.Animal:
      return buildAnimal(group, random, surroundings.gravity);
    case Form.Plant:
      return buildPlant(group, random, surroundings);
    case Form.Vent:
      return buildVentLife(group, random, surroundings.liquid);
    case Form.Microbe:
      return buildMicrobe(group, random);
  }
}

import { Biome, type CellDetail } from "../../sim/protocol";
import { clamp, mix, noise2, seedFrom, smoothstep } from "./random";
import type { Sample } from "./sample";

/** Animals stay within this distance of the centre. One scene unit is about 4 m. */
export const PATCH_RADIUS = 128;
/** Plants grow a little further out, so the patch has no visible rim. */
export const PLANT_RADIUS = 185;
export const TERRAIN_HALF = 400;
const GRID = 180;
const POND_DEPTH = 13;
const SPACING = (2 * TERRAIN_HALF) / GRID;

export interface Pond {
  x: number;
  z: number;
  radius: number;
  /** Height of the water surface. */
  level: number;
}

/** The shape of the ground and the room above it. */
export class Habitat {
  readonly gridSize = GRID + 1;
  /** Row by row along x, then z. */
  readonly heights = new Float32Array(this.gridSize * this.gridSize);
  /** Top of the water column, or the highest a flier goes. */
  readonly ceiling: number;
  readonly liquid: boolean;
  readonly pond: Pond | null;

  constructor(cell: CellDetail, sample: Sample) {
    this.liquid = sample.liquid || sample.magnified;
    this.ceiling = !this.liquid ? 34 : sample.magnified ? 44 : cell.biome === Biome.DeepLiquid ? 62 : 46;
    const seed = seedFrom(cell.cell, 1);
    const alone = sample.groups.every((group) => group.inPond);
    // With life on land as well, the pond lies off-centre so that both are in view.
    const angle = noise2(seed, 0.5, 0.5) * Math.PI * 2;
    const away = alone ? 0 : 60;
    this.pond = sample.pond
      ? { x: Math.cos(angle) * away, z: Math.sin(angle) * away, radius: alone ? 70 : 50, level: -1.2 }
      : null;
    const relief = this.liquid ? 7 : mix(4, 13, smoothstep(300, 3500, cell.elevation));
    const hills = this.liquid ? 30 : mix(34, 120, smoothstep(300, 3500, cell.elevation));
    for (let row = 0; row < this.gridSize; row++) {
      for (let column = 0; column < this.gridSize; column++) {
        const x = this.coordinate(column);
        const z = this.coordinate(row);
        const rolling = noise2(seed, x / 95, z / 95) - 0.5;
        const bumps = noise2(seed + 1, x / 34, z / 34) - 0.5;
        const grit = noise2(seed + 2, x / 9, z / 9) - 0.5;
        const ridge = 1 - Math.abs(2 * noise2(seed + 3, x / 120, z / 120) - 1);
        const far = smoothstep(PATCH_RADIUS + 20, TERRAIN_HALF, Math.hypot(x, z));
        let height = relief * (rolling * 1.6 + bumps * 0.6) + grit * 0.7 + far * hills * (0.15 + ridge * ridge);
        if (this.pond) {
          const { x: px, z: pz, radius, level } = this.pond;
          const out = Math.hypot(x - px, z - pz) / radius;
          // Level the shore, then scoop out the basin.
          height = mix(level + 0.9 + grit * 0.8, height, smoothstep(1, 1.7, out));
          height -= POND_DEPTH * (1 - smoothstep(0.45, 1.06, out));
        }
        this.heights[row * this.gridSize + column] = height;
      }
    }
  }

  coordinate(index: number): number {
    return index * SPACING - TERRAIN_HALF;
  }

  /** Whether a point is on the pond, or within `margin` of its shore. */
  onPond(x: number, z: number, margin = 0): boolean {
    return this.pond !== null && Math.hypot(x - this.pond.x, z - this.pond.z) < this.pond.radius + margin;
  }

  /** The ground, or the pond's surface where that is higher. */
  surface(x: number, z: number): number {
    const ground = this.ground(x, z);
    return this.pond && this.onPond(x, z) ? Math.max(ground, this.pond.level) : ground;
  }

  /** Ground height at a point. */
  ground(x: number, z: number): number {
    const gx = clamp((x + TERRAIN_HALF) / SPACING, 0, GRID - 0.001);
    const gz = clamp((z + TERRAIN_HALF) / SPACING, 0, GRID - 0.001);
    const column = gx | 0;
    const row = gz | 0;
    const u = gx - column;
    const v = gz - row;
    const at = row * this.gridSize + column;
    const h = this.heights;
    // The same two triangles per square as the terrain mesh, so feet touch the ground.
    return u + v < 1
      ? h[at] + (h[at + 1] - h[at]) * u + (h[at + this.gridSize] - h[at]) * v
      : h[at + this.gridSize + 1] +
          (h[at + this.gridSize] - h[at + this.gridSize + 1]) * (1 - u) +
          (h[at + 1] - h[at + this.gridSize + 1]) * (1 - v);
  }
}

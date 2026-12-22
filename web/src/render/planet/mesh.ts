import { BufferAttribute, BufferGeometry } from "three/webgpu";
import type { WorldInfo } from "../../sim/protocol";

const PLANET_RADIUS_M = 6_371_000;
const EXAGGERATION = 22;

/** Drawn height above the unit sphere. Liquid lies flat at sea level. */
export const surfaceHeight = (metres: number) => (metres > 0 ? (metres * EXAGGERATION) / PLANET_RADIUS_M : 0);

/**
 * The cells as polygons. The corner of three adjacent cells is the normalised mean of their centres.
 *
 * Every trio of adjacent cells gets seven vertices (three centres, three edge midpoints and the shared
 * corner) and six triangles, two for each cell. The vertices carry the trio and their weight towards
 * each of its cells, so the shader knows which cell it is in, how far the border is, and who is
 * across it.
 */
export function buildCells(world: WorldInfo): BufferGeometry {
  const { cellCount, positions, neighbours, elevation } = world;
  const height = new Float32Array(cellCount);
  for (let cell = 0; cell < cellCount; cell++) height[cell] = surfaceHeight(elevation[cell]);
  const normals = slopeNormals(world, height);

  const trios = 2 * cellCount - 4;
  const position = new Float32Array(trios * 7 * 3);
  const normal = new Float32Array(trios * 7 * 3);
  const cells = new Float32Array(trios * 7 * 3);
  const weights = new Float32Array(trios * 7 * 3);
  const index = new Uint32Array(trios * 6 * 3);
  // Weights of the seven vertices, and the triangles around the corner (vertex 6).
  const W = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [0.5, 0.5, 0],
    [0, 0.5, 0.5],
    [0.5, 0, 0.5],
    [1 / 3, 1 / 3, 1 / 3],
  ] as const;
  const RING = [0, 3, 1, 4, 2, 5];

  let vertex = 0;
  let face = 0;
  for (let first = 0; first < cellCount; first++) {
    for (let k = 0; k < 6; k++) {
      let second = neighbours[first * 6 + k];
      let third = neighbours[first * 6 + ((k + 1) % 6)];
      if (second === first) continue;
      if (third === first) third = neighbours[first * 6]; // pentagon: wrap past the padding
      if (first > second || first > third) continue;
      if (turnsLeft(positions, first, second, third) < 0) [second, third] = [third, second];
      const trio = [first, second, third] as const;
      const coast = trio.map((cell) => elevation[cell] <= 0);
      for (const w of W) {
        let [x, y, z, nx, ny, nz, h, flat] = [0, 0, 0, 0, 0, 0, 0, false];
        for (let i = 0; i < 3; i++) {
          const cell = trio[i];
          x += w[i] * positions[cell * 3];
          y += w[i] * positions[cell * 3 + 1];
          z += w[i] * positions[cell * 3 + 2];
          nx += w[i] * normals[cell * 3];
          ny += w[i] * normals[cell * 3 + 1];
          nz += w[i] * normals[cell * 3 + 2];
          h += w[i] * height[cell];
          flat ||= w[i] > 0 && coast[i];
        }
        const scale = (1 + (flat ? 0 : h)) / Math.hypot(x, y, z);
        const unit = 1 / Math.hypot(nx, ny, nz);
        position.set([x * scale, y * scale, z * scale], vertex * 3);
        normal.set([nx * unit, ny * unit, nz * unit], vertex * 3);
        cells.set(trio, vertex * 3);
        weights.set(w, vertex * 3);
        vertex++;
      }
      const base = vertex - 7;
      for (let i = 0; i < 6; i++) index.set([base + 6, base + RING[i], base + RING[(i + 1) % 6]], face++ * 3);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(position, 3));
  geometry.setAttribute("normal", new BufferAttribute(normal, 3));
  geometry.setAttribute("cells", new BufferAttribute(cells, 3));
  geometry.setAttribute("weights", new BufferAttribute(weights, 3));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

/** Positive when a, b, c run counter-clockwise seen from outside. */
function turnsLeft(p: Float32Array, a: number, b: number, c: number): number {
  const [ax, ay, az] = [p[a * 3], p[a * 3 + 1], p[a * 3 + 2]];
  const [bx, by, bz] = [p[b * 3], p[b * 3 + 1], p[b * 3 + 2]];
  const [cx, cy, cz] = [p[c * 3], p[c * 3 + 1], p[c * 3 + 2]];
  return ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
}

/** Normal per cell from the slope towards its neighbours. */
function slopeNormals({ cellCount, positions, neighbours }: WorldInfo, height: Float32Array): Float32Array {
  const normals = new Float32Array(cellCount * 3);
  for (let cell = 0; cell < cellCount; cell++) {
    const at = cell * 3;
    let [x, y, z] = [positions[at], positions[at + 1], positions[at + 2]];
    if (height[cell] > 0) {
      let [sx, sy, sz] = [0, 0, 0];
      for (let k = 0; k < 6; k++) {
        const other = neighbours[cell * 6 + k];
        if (other === cell) continue;
        const dx = positions[other * 3] - positions[at];
        const dy = positions[other * 3 + 1] - positions[at + 1];
        const dz = positions[other * 3 + 2] - positions[at + 2];
        // Least-squares gradient over six evenly spread directions.
        const rise = (height[other] - height[cell]) / (3 * (dx * dx + dy * dy + dz * dz));
        sx += dx * rise;
        sy += dy * rise;
        sz += dz * rise;
      }
      x -= sx;
      y -= sy;
      z -= sz;
    }
    const unit = 1 / Math.hypot(x, y, z);
    normals[at] = x * unit;
    normals[at + 1] = y * unit;
    normals[at + 2] = z * unit;
  }
  return normals;
}

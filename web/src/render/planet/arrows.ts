import {
  BufferAttribute,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
} from "three/webgpu";
import { Fn, attribute, cameraProjectionMatrix, cross, float, mix, normalize, sin, smoothstep, varying, vec3, vec4, cameraViewMatrix } from "three/tsl";
import type { Frame, WorldInfo } from "../../sim/protocol";
import { surfaceHeight } from "./mesh";
import type { Uniforms } from "./uniforms";

/** Cells within this many steps of the middle of the view get arrows. */
const RINGS = 9;
const MAX_ARROWS = 3 * (1 + 3 * RINGS * (RINGS + 1));
/** Flows this many powers of ten below the largest one in view are not drawn. */
const DECADES = 2;
/** Smallest flow worth an arrow, kg C per m² and step. */
const MIN_FLOW = 1e-9;

export interface Arrows {
  mesh: Mesh;
  /** Places arrows for the net flow of the watched species between the cells around `centre`. */
  update(frame: Frame, dispersal: number, centre: number): void;
  clear(): void;
  dispose(): void;
}

export function createArrows(world: WorldInfo, u: Uniforms): Arrows {
  const from = new InstancedBufferAttribute(new Float32Array(MAX_ARROWS * 4), 4).setUsage(DynamicDrawUsage);
  const to = new InstancedBufferAttribute(new Float32Array(MAX_ARROWS * 4), 4).setUsage(DynamicDrawUsage);
  const geometry = new InstancedBufferGeometry();
  // A tapered shaft and a head along +x, one unit long, over a slightly larger dark copy (z = 1).
  const shape = [
    [-0.03, -0.45, 1, 0.68, -0.95, 1, 0.68, 0.95, 1, -0.03, 0.45, 1, 0.55, -2.3, 1, 1.07, 0, 1, 0.55, 2.3, 1],
    [0, -0.15, 0, 0.7, -0.5, 0, 0.7, 0.5, 0, 0, 0.15, 0, 0.6, -1.6, 0, 1, 0, 0, 0.6, 1.6, 0],
  ].flat();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(shape), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 7, 8, 9, 7, 9, 10, 11, 12, 13]);
  geometry.setAttribute("arrowTail", from);
  geometry.setAttribute("arrowTip", to);
  geometry.instanceCount = 0;

  const material = new MeshBasicNodeMaterial();
  material.side = DoubleSide;
  material.transparent = true;
  material.depthTest = false;
  material.depthWrite = false;
  const shapePoint = attribute("position", "vec3");
  const start = attribute("arrowTail", "vec4");
  const end = attribute("arrowTip", "vec4");
  const strength = end.w;
  material.vertexNode = Fn(() => {
    const share = shapePoint.x.mul(0.6).add(0.2);
    const middle = normalize(start.xyz.add(end.xyz));
    const span = end.xyz.sub(start.xyz);
    const sideways = normalize(cross(middle, span));
    const width = strength.mul(0.0022).add(0.0009);
    const point = mix(start.xyz, end.xyz, share).add(sideways.mul(shapePoint.y.mul(width)));
    return cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(normalize(point).mul(start.w), 1));
  })();
  const along = varying(shapePoint.x);
  const outline = varying(shapePoint.z);
  const power = varying(strength);
  // A wave of light runs towards the tip.
  const flow = sin(along.mul(4).sub(u.time.mul(4))).mul(0.2).add(0.8);
  material.colorNode = mix(vec3(0.85, 0.95, 1).mul(flow), vec3(0.02, 0.03, 0.06), outline);
  material.opacityNode = mix(float(1), float(0.55), outline)
    .mul(smoothstep(0, 0.35, power).mul(0.9).add(0.1))
    .mul(smoothstep(0.35, 0.8, u.near));

  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;

  const { positions, neighbours, elevation } = world;
  const queue = new Uint32Array(1 + 3 * RINGS * (RINGS + 1));
  const visited = new Uint32Array(world.cellCount);
  let visit = 0;

  /** Collects the cells around `centre` into `queue` and returns their number. */
  function gather(centre: number): number {
    visit++;
    queue[0] = centre;
    visited[centre] = visit;
    let count = 1;
    let next = 0;
    for (let ring = 0; ring < RINGS; ring++) {
      const end = count;
      for (; next < end; next++) {
        for (let k = 0; k < 6; k++) {
          const other = neighbours[queue[next] * 6 + k];
          if (visited[other] === visit) continue;
          visited[other] = visit;
          queue[count++] = other;
        }
      }
    }
    return count;
  }

  function place(out: Float32Array, at: number, cell: number, last: number) {
    out[at] = positions[cell * 3];
    out[at + 1] = positions[cell * 3 + 1];
    out[at + 2] = positions[cell * 3 + 2];
    out[at + 3] = last;
  }

  return {
    mesh,
    update({ watched }, dispersal, centre) {
      const cells = gather(centre);
      const share = 10 ** dispersal / 6;
      let count = 0;
      let largest = 0;
      for (let i = 0; i < cells; i++) {
        const cell = queue[i];
        for (let k = 0; k < 6; k++) {
          const other = neighbours[cell * 6 + k];
          const flow = share * (watched[cell] - watched[other]);
          // Seen from the cell it leaves, so every pair counts once.
          // Not into cells without the species: it cannot live there.
          if (flow < MIN_FLOW || watched[other] <= 0 || visited[other] !== visit) continue;
          const high = 1.004 + Math.max(surfaceHeight(elevation[cell]), surfaceHeight(elevation[other]));
          place(from.array as Float32Array, count * 4, cell, high);
          place(to.array as Float32Array, count * 4, other, flow);
          largest = Math.max(largest, flow);
          count++;
        }
      }
      for (let i = 0; i < count; i++) {
        const flow = to.array[i * 4 + 3];
        to.array[i * 4 + 3] = Math.max(1 + Math.log10(flow / largest) / DECADES, 0);
      }
      geometry.instanceCount = count;
      from.needsUpdate = to.needsUpdate = true;
    },
    clear() {
      geometry.instanceCount = 0;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

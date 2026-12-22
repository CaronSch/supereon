import {
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  type Color,
} from "three/webgpu";
import { attribute, cameraPosition, cos, float, Fn, positionGeometry, sin, smoothstep, uniform, vec3 } from "three/tsl";
import type { SceneUniforms } from "./material";
import type { Random } from "./random";

export interface Mote {
  x: number;
  y: number;
  z: number;
  size: number;
  colour: Color;
}

function speckGeometry(count: number, attributes: Record<string, [data: Float32Array, size: number]>): InstancedBufferGeometry {
  const speck = new IcosahedronGeometry(1, 0);
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", speck.getAttribute("position"));
  geometry.instanceCount = count;
  for (const [name, [data, size]] of Object.entries(attributes)) {
    geometry.setAttribute(name, new InstancedBufferAttribute(data, size));
  }
  return geometry;
}

/** Pollen, dust, snow, plankton: specks that drift around where they started. */
export function createMotes(motes: Mote[], scene: SceneUniforms, fall: number, height: number): Mesh {
  const places = new Float32Array(motes.length * 4);
  const colours = new Float32Array(motes.length * 3);
  motes.forEach(({ x, y, z, size, colour }, i) => {
    places.set([x, y, z, size], i * 4);
    colours.set([colour.r, colour.g, colour.b], i * 3);
  });
  const material = new MeshBasicNodeMaterial();
  material.positionNode = Fn(() => {
    const place = attribute<"vec4">("place", "vec4");
    const own = place.x.mul(12.9).add(place.z.mul(7.7));
    const t = scene.clock.mul(0.35).add(own);
    const drift = vec3(sin(t).mul(2.2), sin(t.mul(0.7)).mul(1.2), cos(t.mul(0.83)).mul(2.2));
    const y = place.y.sub(scene.clock.mul(fall)).mod(height);
    const centre = vec3(place.x, y, place.z).add(drift).toVar();
    // Specks right in front of the camera would be large discs; shrink them away.
    const near = smoothstep(3, 28, centre.distance(cameraPosition));
    return positionGeometry.mul(place.w.mul(near)).add(centre);
  })();
  material.colorNode = attribute<"vec3">("colour", "vec3");
  const mesh = new Mesh(speckGeometry(motes.length, { place: [places, 4], colour: [colours, 3] }), material);
  mesh.frustumCulled = false;
  return mesh;
}

/** Smoke rising from vents. `sources` holds xyz per vent. */
export function createPlumes(sources: Float32Array, colour: Color, scene: SceneUniforms, random: Random): Mesh {
  const PUFFS = 26;
  const vents = sources.length / 3;
  const places = new Float32Array(vents * PUFFS * 4);
  for (let i = 0; i < vents * PUFFS; i++) {
    const vent = Math.floor(i / PUFFS) * 3;
    places.set([sources[vent], sources[vent + 1], sources[vent + 2], (i % PUFFS) / PUFFS + random() * 0.03], i * 4);
  }
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  const place = attribute<"vec4">("place", "vec4");
  const age = scene.clock.mul(0.09).add(place.w).fract();
  material.positionNode = Fn(() => {
    const swirl = place.w.mul(40).add(scene.clock.mul(0.4));
    const wide = age.mul(2.6);
    const size = age.sqrt().mul(1.9).add(0.25);
    return positionGeometry
      .mul(size)
      .add(place.xyz)
      .add(vec3(sin(swirl).mul(wide), age.mul(17), cos(swirl.mul(1.3)).mul(wide)));
  })();
  material.colorNode = uniform(colour);
  material.opacityNode = age.oneMinus().mul(0.32);
  const mesh = new Mesh(speckGeometry(vents * PUFFS, { place: [places, 4] }), material);
  mesh.frustumCulled = false;
  return mesh;
}

/** The puff where a hunter catches its prey. A ring buffer: the oldest burst makes room. */
export class Bursts {
  private static readonly BURSTS = 24;
  private static readonly SPECKS = 12;
  readonly mesh: Mesh;
  private readonly origins: InstancedBufferAttribute;
  private readonly tints: InstancedBufferAttribute;
  private next = 0;

  constructor(
    private readonly scene: SceneUniforms,
    random: Random,
  ) {
    const count = Bursts.BURSTS * Bursts.SPECKS;
    const directions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const angle = random() * Math.PI * 2;
      directions.set([Math.cos(angle) * (0.4 + random()), 0.5 + random() * 1.1, Math.sin(angle) * (0.4 + random())], i * 3);
    }
    const geometry = speckGeometry(count, {
      // w is the start time; far in the past means nothing to see.
      origin: [new Float32Array(count * 4).fill(-1e3), 4],
      direction: [directions, 3],
      tint: [new Float32Array(count * 4), 4],
    });
    this.origins = geometry.getAttribute("origin") as InstancedBufferAttribute;
    this.tints = geometry.getAttribute("tint") as InstancedBufferAttribute;
    const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    const tint = attribute<"vec4">("tint", "vec4");
    material.positionNode = Fn(() => {
      const origin = attribute<"vec4">("origin", "vec4");
      const age = scene.clock.sub(origin.w).div(0.9).toVar();
      const alive = age.lessThan(1).select(float(1), float(0));
      const size = tint.w.mul(age.oneMinus()).mul(0.055).mul(alive);
      const flight = attribute<"vec3">("direction", "vec3").mul(age.sqrt().mul(tint.w));
      return positionGeometry.mul(size).add(origin.xyz).add(flight).sub(vec3(0, age.mul(age).mul(tint.w).mul(0.9), 0));
    })();
    material.colorNode = tint.rgb;
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
  }

  add(x: number, y: number, z: number, size: number, colour: Color): void {
    const first = this.next * Bursts.SPECKS;
    for (let i = first; i < first + Bursts.SPECKS; i++) {
      this.origins.setXYZW(i, x, y, z, this.scene.clock.value);
      this.tints.setXYZW(i, colour.r + 0.1, colour.g + 0.08, colour.b + 0.05, size);
    }
    this.origins.needsUpdate = true;
    this.tints.needsUpdate = true;
    this.next = (this.next + 1) % Bursts.BURSTS;
  }
}

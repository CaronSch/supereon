import {
  AdditiveBlending,
  BackSide,
  BufferGeometry,
  CircleGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  Group as SceneGroup,
  HemisphereLight,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  MeshLambertNodeMaterial,
  Object3D,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  Vector2,
  Vector3,
  type NodeMaterial,
} from "three/webgpu";
import {
  attribute,
  cameraPosition,
  dot,
  float,
  mix as blendNodes,
  mx_cell_noise_float,
  mx_fractal_noise_float,
  mx_noise_float,
  normalize,
  positionLocal,
  positionWorld,
  smoothstep as step,
  uniform,
  uv,
  vec3,
} from "three/tsl";
import { Biome, Energy, Medium, type CellDetail, type Population, type WorldInfo } from "../../sim/protocol";
import { hasHydrocarbonSeas, type Ambience } from "./ambience";
import { BodyBuilder, hsl, shade, type Tint } from "./bodies/builder";
import { foliage } from "./bodies/plants";
import { PATCH_RADIUS, PLANT_RADIUS, type Habitat, type Pond } from "./habitat";
import { causticLight, lookOf, type SceneUniforms } from "./material";
import { createMotes, createPlumes, type Mote } from "./particles";
import { clamp, mix, noise2, smoothstep, type Random } from "./random";
import { Form, Motion, type Sample } from "./sample";

interface Site {
  cell: CellDetail;
  world: WorldInfo;
  sample: Sample;
  habitat: Habitat;
  ambience: Ambience;
  uniforms: SceneUniforms;
  creatureMaterial: NodeMaterial;
  random: Random;
  /** Feet of chimneys, xyz each. */
  vents: Float32Array;
}

export interface Environment {
  root: SceneGroup;
  sun: DirectionalLight;
  /** Drawn around the camera wherever it goes. */
  sky: Object3D;
}

/** Bare ground per biome: the mineral colour, before any life covers it. */
const GROUND: Record<Biome, [low: string, high: string]> = {
  [Biome.DeepLiquid]: ["#3a4250", "#5b6470"],
  [Biome.ShallowLiquid]: ["#a08c6a", "#cdbd98"],
  [Biome.FrozenLiquid]: ["#6d7c86", "#93a4ab"],
  [Biome.IceSheet]: ["#b9cedb", "#eef5f8"],
  [Biome.ColdDesert]: ["#7d7468", "#a89d8c"],
  [Biome.Tundra]: ["#6b6250", "#8f866f"],
  [Biome.ColdForest]: ["#4f4334", "#75684f"],
  [Biome.Grassland]: ["#7d6a45", "#a3905f"],
  [Biome.TemperateForest]: ["#5b4934", "#83704f"],
  [Biome.HotDesert]: ["#b9763f", "#e0a860"],
  [Biome.Savanna]: ["#8a6a3c", "#b8965a"],
  [Biome.Rainforest]: ["#56392a", "#80563c"],
  [Biome.Scorched]: ["#2b2422", "#574038"],
};

export function createEnvironment(site: Site): Environment {
  const { ambience, sample, vents, uniforms, random } = site;
  const habitatPond = site.habitat.pond;
  const root = new SceneGroup();
  const sun = new DirectionalLight(ambience.sunColour, ambience.sunIntensity);
  sun.position.copy(ambience.sun).multiplyScalar(240);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -115, right: 115, top: 115, bottom: -115, near: 10, far: 500 });
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.12;
  root.add(sun, sun.target, new HemisphereLight(ambience.skyLight, ambience.bounceLight, ambience.fillIntensity));

  const sky = createSky(site);
  root.add(sky, createGround(site), createRocks(site));
  const undergrowth = createUndergrowth(site);
  if (undergrowth) root.add(undergrowth);
  if (vents.length > 0) {
    const smoke = sample.liquid ? new Color(0.07, 0.08, 0.1) : new Color(0.75, 0.76, 0.74).multiply(ambience.horizon);
    root.add(createChimneys(site), createPlumes(vents, smoke, uniforms, random));
  }
  if (sample.liquid || sample.magnified) {
    root.add(createSurface(site));
    if (ambience.caustics > 0.2) root.add(createShafts(site));
  }
  if (habitatPond) root.add(createPondSurface(site, habitatPond));
  root.add(createDrift(site));
  return { root, sun, sky };
}

/** Light users that can cover the ground here. */
function groundCover({ populations }: CellDetail, submerged: boolean): { cover: number; dominant: Population | undefined } {
  const medium = submerged ? Medium.Water : Medium.Land;
  const light = populations.filter(
    (p) => (p.energy === Energy.OxygenicLight || p.energy === Energy.AnoxygenicLight) && p.medium === medium,
  );
  const biomass = light.reduce((sum, p) => sum + p.biomass, 0);
  return { cover: clamp(biomass / 0.6, 0, 1) ** 0.35, dominant: light[0] };
}

function createGround({ cell, world, sample, habitat, uniforms, random }: Site): Mesh {
  const size = habitat.gridSize;
  const seed = Math.floor(random() * 1e9);
  const [low, high] = sample.magnified && !sample.liquid ? (["#8a7558", "#c4ab80"] as const) : GROUND[cell.biome];
  const lowColour = new Color(low);
  const highColour = new Color(high);
  const { cover, dominant } = groundCover(cell, sample.liquid);
  const green = dominant ? foliage(dominant, world.preset.starTemperature) : null;
  const cold = world.preset.solvent.freezeK - cell.temperature;
  const frost = sample.liquid || sample.magnified ? 0 : smoothstep(-6, 18, cold) * mix(0.35, 1, clamp(cell.precipitation / 0.5, 0, 1));

  const positions = new Float32Array(size * size * 3);
  const colours = new Float32Array(size * size * 3);
  const colour = new Color();
  const snow = new Color("#e9f1f6");
  const mud = lowColour.clone().lerp(new Color("#8d8263"), 0.5).multiplyScalar(0.8);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const at = row * size + column;
      const x = habitat.coordinate(column);
      const z = habitat.coordinate(row);
      const height = habitat.heights[at];
      positions.set([x, height, z], at * 3);
      const slope = Math.abs(habitat.ground(x + 3, z) - habitat.ground(x - 3, z)) + Math.abs(habitat.ground(x, z + 3) - habitat.ground(x, z - 3));
      const wet = habitat.pond ? smoothstep(habitat.pond.level + 0.8, habitat.pond.level - 0.6, height) : 0;
      const patch = noise2(seed, x / 26, z / 26) * 0.7 + noise2(seed + 1, x / 7, z / 7) * 0.3;
      colour.copy(lowColour).lerp(highColour, clamp(patch * 1.3 - 0.15 + height * 0.01, 0, 1));
      if (green && !sample.magnified) {
        const grows = cover * smoothstep(0.1, 0.5, patch + cover * 0.45) * (1 - smoothstep(3, 7, slope));
        const own = 0.55 + noise2(seed + 2, x / 12, z / 12) * 0.45;
        // Leaf litter and stems between the blades keep the cover duller than a single leaf.
        colour.lerp(new Color(green[0] * own + 0.03, green[1] * own + 0.015, green[2] * own), grows * 0.7);
      }
      if (wet > 0) colour.lerp(mud, wet * 0.8);
      if (frost > 0) colour.lerp(snow, frost * smoothstep(0.75 - frost * 0.8, 1 - frost * 0.55, patch + 0.1));
      colours.set([colour.r, colour.g, colour.b], at * 3);
    }
  }
  const indices: number[] = [];
  for (let row = 0; row < size - 1; row++) {
    for (let column = 0; column < size - 1; column++) {
      const at = row * size + column;
      indices.push(at, at + size, at + 1, at + 1, at + size, at + size + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("soil", new Float32BufferAttribute(colours, 3));
  geometry.setIndex(indices);

  const material = new MeshLambertNodeMaterial({ flatShading: true });
  const grain = mx_noise_float(positionWorld.xz.mul(1.9)).mul(0.09).add(mx_noise_float(positionWorld.xz.mul(0.4)).mul(0.08)).add(1);
  let surface = attribute<"vec3">("soil", "vec3").mul(grain);
  // Microbial mats: ragged stains, one layer per population that lives on the ground.
  let glow = vec3(0, 0, 0).mul(1);
  matsOn(sample, world).forEach(({ tint, cover: share }, layer) => {
    const p = positionWorld.xz.mul(0.055 + layer * 0.02).add(layer * 37.7);
    const ragged = mx_noise_float(p).add(mx_noise_float(positionWorld.xz.mul(0.45).add(layer * 11)).mul(0.45));
    const mask = step(0.48 - share * 0.62, 0.66 - share * 0.62, ragged);
    const mat = uniform(new Color(tint[0], tint[1], tint[2]));
    surface = blendNodes(surface, mat.mul(grain.mul(0.75)), mask.mul(0.6));
    glow = glow.add(mat.mul(mask).mul(0.12));
  });
  material.colorNode = surface.mul(causticLight(uniforms.clock).mul(uniforms.caustics).mul(1.4).add(1));
  material.emissiveNode = glow.mul(uniforms.glow);
  const mesh = new Mesh(geometry, material);
  mesh.receiveShadow = true;
  return mesh;
}

export function microbeTint(population: Population, starTemperature: number): Tint {
  if (population.energy === Energy.Prey) return hsl(population.traits.hue, 0.5, 0.5);
  return foliage(population, starTemperature);
}

/** How much of the scene a microbe population colours, from its biomass on a compressed scale. */
function microbeShare(population: Population): number {
  return clamp(0.25 + 0.18 * Math.log10(Math.max(population.biomass, 1e-6) / 1e-4), 0.12, 0.8);
}

function matsOn(sample: Sample, world: WorldInfo): { tint: Tint; cover: number }[] {
  return sample.microbes
    .filter((p) => (sample.liquid ? p.energy === Energy.Chemical : p.medium === Medium.Land))
    .filter((p) => p.energy !== Energy.Prey)
    .slice(0, 3)
    .map((p) => ({ tint: microbeTint(p, world.preset.starTemperature), cover: microbeShare(p) }));
}

/** Drifting specks: plankton blooms from the microbe populations, plus dust, pollen or snow. */
function createDrift({ cell, world, sample, habitat, ambience, uniforms, random }: Site): Mesh {
  const motes: Mote[] = [];
  const submerged = sample.liquid || sample.magnified;
  const top = submerged ? habitat.ceiling : 38;
  const snowing = !submerged && cell.temperature < world.preset.solvent.freezeK && cell.precipitation > 0.15;
  const scatter = (count: number, reach: number, size: number, colour: Color) => {
    for (let i = 0; i < count; i++) {
      const angle = random() * Math.PI * 2;
      const radius = reach * Math.sqrt(random());
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      motes.push({ x, y: random() * top, z, size: size * (0.5 + random()), colour });
    }
  };
  const light = ambience.horizon.clone().lerp(new Color(1, 1, 1), 0.35).multiplyScalar(mix(1, 0.4, ambience.darkness));
  if (snowing) scatter(1600, 130, 0.13, light.clone().multiplyScalar(1.3));
  else scatter(submerged ? 900 : 260, 120, submerged ? 0.09 : 0.06, light);

  const lit = mix(0.95, 0.5, ambience.darkness);
  const clouded = sample.microbes.filter((p) => p.medium === (sample.liquid ? Medium.Water : Medium.Air)).slice(0, 4);
  for (const population of clouded) {
    const [r, g, b] = microbeTint(population, world.preset.starTemperature);
    const colour = new Color(r, g, b).multiplyScalar(1.7 * lit);
    const count = Math.round(1100 * microbeShare(population));
    const clouds = 5;
    for (let c = 0; c < clouds; c++) {
      const angle = random() * Math.PI * 2;
      const radius = PATCH_RADIUS * 0.8 * Math.sqrt(random());
      const cy = top * (0.35 + random() * 0.5);
      for (let i = 0; i < count / clouds; i++) {
        const spread = () => (random() + random() + random() - 1.5) * 34;
        motes.push({
          x: Math.cos(angle) * radius + spread(),
          y: clamp(cy + spread() * 0.4, 0, top),
          z: Math.sin(angle) * radius + spread(),
          size: 0.06 + random() * 0.1,
          colour,
        });
      }
    }
  }
  return createMotes(motes, uniforms, snowing ? 2.4 : submerged ? 0.12 : 0, top);
}

/** Places copies of a small fixed shape with the creature material. */
function scatterMesh(
  builder: BodyBuilder,
  count: number,
  material: NodeMaterial,
  sway: number,
  random: Random,
  place: (i: number, position: Vector3, scale: Vector3) => void,
): InstancedMesh {
  const geometry = builder.build();
  const poses = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) poses.set([random() * 6.28, 1, 0, random()], i * 4);
  geometry.setAttribute("pose", new InstancedBufferAttribute(poses, 4));
  const mesh = new InstancedMesh(geometry, material, count);
  const matrix = new Matrix4();
  const position = new Vector3();
  const scale = new Vector3();
  const turn = new Quaternion();
  const up = new Vector3(0, 1, 0);
  for (let i = 0; i < count; i++) {
    place(i, position, scale);
    mesh.setMatrixAt(i, matrix.compose(position, turn.setFromAxisAngle(up, random() * 6.28), scale));
  }
  Object.assign(mesh.userData, lookOf({ sway }));
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  return mesh;
}

function createRocks({ cell, sample, habitat, creatureMaterial, random }: Site): Object3D {
  const [low, high] = GROUND[sample.magnified ? Biome.ShallowLiquid : cell.biome];
  const rock = new Color(low).lerp(new Color(high), 0.35).lerp(new Color("#7f8082"), 0.45);
  const root = new SceneGroup();
  for (let kind = 0; kind < 3; kind++) {
    const builder = new BodyBuilder(random);
    const own: Tint = [rock.r * (0.75 + kind * 0.18), rock.g * (0.75 + kind * 0.18), rock.b * (0.75 + kind * 0.18), 0];
    builder.blob([0, 0.15, 0], [1, 0.62 + kind * 0.16, 0.8], (h) => shade(own, 0.65 + h * 0.5), { wobble: 0.42 });
    const count = sample.magnified ? 46 : 30;
    const mesh = scatterMesh(builder, count, creatureMaterial, 0, random, (i, position, scale) => {
      const inside = i < count * 0.6;
      const angle = random() * Math.PI * 2;
      const radius = inside ? 12 + random() * PATCH_RADIUS : PATCH_RADIUS + random() * 160;
      position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
      position.y = habitat.ground(position.x, position.z) - 0.1;
      // Under magnification the ground is made of sand grains, so boulders are everywhere.
      const size = (0.5 + random() ** 3 * (inside ? 3.2 : 9)) * (sample.magnified ? 2.1 : 1);
      scale.set(size, size * (0.7 + random() * 0.5), size);
    });
    mesh.castShadow = true;
    root.add(mesh);
  }
  return root;
}

/** Low growth of the commonest plant between the sampled ones; scenery, not counted as creatures. */
function createUndergrowth({ cell, world, sample, habitat, creatureMaterial, random }: Site): Object3D | null {
  const plants = sample.groups.find((group) => group.form === Form.Plant && group.motion === Motion.Rooted && !group.inPond);
  if (!plants) return null;
  const { cover } = groundCover(cell, sample.liquid);
  const count = Math.round(cover * 9000);
  if (count === 0) return null;
  const leaf = foliage(plants.population, world.preset.starTemperature);
  const builder = new BodyBuilder(random);
  for (let b = 0; b < 6; b++) {
    const angle = b * 1.05 + random() * 0.4;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const tall = 0.55 + random() * 0.45;
    const out = 0.12 + random() * 0.25;
    builder.strip(
      [
        [c * 0.05 - s * 0.05, 0, s * 0.05 + c * 0.05],
        [c * out * 0.6 - s * 0.04, tall * 0.65, s * out * 0.6 + c * 0.04],
        [c * out, tall, s * out],
      ],
      [
        [c * 0.05 + s * 0.05, 0, s * 0.05 - c * 0.05],
        [c * out * 0.6 + s * 0.04, tall * 0.65, s * out * 0.6 - c * 0.04],
        [c * out, tall, s * out],
      ],
      (t) => shade(leaf, 0.55 + t * 0.85, 0),
    );
  }
  const seed = Math.floor(random() * 1e9);
  return scatterMesh(builder, count, creatureMaterial, sample.liquid ? 0.16 : 0.1, random, (_, position, scale) => {
    // Grow where the soil noise is favourable, so tufts form meadows with bare gaps.
    for (let attempt = 0; attempt < 5; attempt++) {
      const angle = random() * Math.PI * 2;
      const radius = PLANT_RADIUS * Math.sqrt(random());
      position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
      if (habitat.onPond(position.x, position.z)) continue;
      if (noise2(seed, position.x / 22, position.z / 22) > 0.45) break;
    }
    position.y = habitat.ground(position.x, position.z) - 0.05;
    const size = 0.7 + random() * 0.9;
    scale.set(size, size * (0.7 + random() * 0.6), size);
  });
}

/** Mineral chimneys where chemical energy comes out of the ground. */
function createChimneys({ sample, vents, creatureMaterial, random }: Site): Object3D {
  const builder = new BodyBuilder(random);
  const crust = hsl(0.07, 0.18, sample.liquid ? 0.2 : 0.34);
  const ember = hsl(0.06, 0.9, 0.5, 1);
  for (let c = 0; c < 4; c++) {
    const tall = c === 0 ? 1 : 0.35 + random() * 0.4;
    const x = c === 0 ? 0 : (random() - 0.5) * 0.7;
    const z = c === 0 ? 0 : (random() - 0.5) * 0.7;
    const rings = Array.from({ length: 7 }, (_, k) => {
      const t = k / 6;
      return { x: x + (random() - 0.5) * 0.05, y: t * tall - 0.05, z: z + (random() - 0.5) * 0.05, rx: mix(0.24, 0.07, t ** 0.6) * (0.85 + random() * 0.35) };
    });
    builder.tube(rings, 7, (along) => (along > 0.95 ? ember : shade(crust, 0.7 + along * 0.8)));
  }
  const mesh = scatterMesh(builder, vents.length / 3, creatureMaterial, 0, random, (i, position, scale) => {
    position.fromArray(vents, i * 3);
    const size = sample.liquid ? 6 + random() * 5 : 2.5 + random() * 2;
    // The plume starts at the mouth.
    vents[i * 3 + 1] += size * 0.95;
    scale.setScalar(size);
  });
  mesh.castShadow = true;
  return mesh;
}

function createSky({ sample, ambience, uniforms }: Site): Mesh {
  const material = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false, fog: false });
  const direction = normalize(positionLocal);
  const up = direction.y;
  const horizon = uniform(ambience.horizon);
  const zenith = uniform(ambience.zenith);
  if (sample.liquid || sample.magnified) {
    material.colorNode = blendNodes(horizon, zenith, step(0.05, 0.95, up)).mul(step(-0.9, 0, up).mul(0.5).add(0.5));
  } else {
    const sun = uniform(ambience.sun);
    const glow = uniform(ambience.glowColour);
    const lit = 1 - ambience.darkness;
    let colour = blendNodes(horizon, zenith, step(0, 0.42, up).pow(0.8));
    const high = up.max(0).add(0.16);
    const plane = direction.xz.div(high);
    if (ambience.clouds > 0.05) {
      const billow = mx_fractal_noise_float(vec3(plane.x, plane.y, uniforms.clock.mul(0.012)).mul(1.1), 3);
      const cover = step(0.28 - ambience.clouds * 0.5, 0.75 - ambience.clouds * 0.4, billow).mul(step(0.02, 0.22, up));
      const white = horizon.mul(1.12).add(glow.mul(0.12 * lit));
      colour = blendNodes(colour, white, cover.mul(0.85));
    }
    const towards = dot(direction, sun).max(0);
    if (lit > 0) {
      const radius = 0.028 * ambience.starSize;
      const disc = step(Math.cos(radius), Math.cos(radius * 0.8), towards);
      colour = colour.add(glow.mul(towards.pow(7).mul(0.2).add(towards.pow(90).mul(0.55)).add(disc.mul(3)).mul(lit)));
    }
    if (ambience.darkness > 0) {
      const spark = step(0.9965, 1, mx_cell_noise_float(direction.mul(230)));
      const curtain = mx_noise_float(vec3(plane.x.mul(0.8), plane.y.mul(0.8), uniforms.clock.mul(0.04)));
      const aurora = curtain.abs().oneMinus().max(0).pow(9).mul(step(0.05, 0.35, up)).mul(step(1, 0.5, up));
      colour = colour
        .add(vec3(0.8, 0.85, 1).mul(spark).mul(step(0, 0.25, up)).mul(ambience.darkness))
        .add(vec3(0.05, 0.42, 0.26).mul(aurora).mul(0.4 * ambience.darkness));
      // Light that leaks over the horizon from the day side.
      const flat = new Vector2(ambience.sun.x, ambience.sun.z).normalize();
      const leak = direction.x.mul(flat.x).add(direction.z.mul(flat.y)).max(0).pow(3).mul(up.max(0).mul(-7).exp());
      colour = colour.add(glow.mul(leak).mul(0.3 * ambience.darkness));
    }
    material.colorNode = colour;
  }
  const mesh = new Mesh(new SphereGeometry(1400, 32, 24), material);
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;
  return mesh;
}

/** The water surface from below, or the underside of the ice. */
function createSurface({ cell, habitat, ambience, uniforms }: Site): Mesh {
  const material = new MeshBasicNodeMaterial({ side: DoubleSide });
  const horizon = uniform(ambience.horizon);
  const zenith = uniform(ambience.zenith);
  const up = normalize(positionWorld.sub(cameraPosition)).y;
  const p = positionWorld.xz;
  if (cell.biome === Biome.FrozenLiquid) {
    const plates = mx_noise_float(p.mul(0.035)).abs();
    const crack = step(0.05, 0, plates);
    const snow = mx_noise_float(p.mul(0.016).add(9)).mul(0.5).add(0.6);
    material.colorNode = blendNodes(horizon, zenith, snow).add(zenith.mul(crack).mul(0.8));
  } else {
    const t = uniforms.clock;
    const wave = mx_noise_float(vec3(p.x.mul(0.07), p.y.mul(0.07), t.mul(0.3)));
    const chop = mx_noise_float(vec3(p.x.mul(0.2), p.y.mul(0.2), t.mul(0.5)));
    const ripple = wave.add(chop.mul(0.5)).abs().oneMinus().max(0).pow(5);
    // Seen steeply the surface shows the sky; at a slant it mirrors the water below.
    const window = step(0.35, 0.85, up.add(wave.mul(0.12)));
    material.colorNode = blendNodes(horizon.mul(0.95), zenith.mul(1.25), window).add(zenith.mul(ripple).mul(window.mul(0.6).add(0.2)));
  }
  const geometry = new PlaneGeometry(2200, 2200);
  geometry.rotateX(Math.PI / 2);
  const mesh = new Mesh(geometry, material);
  mesh.position.y = habitat.ceiling + 2;
  return mesh;
}

/** The pond seen from above: clear when looking down, mirroring the sky at a slant. */
function createPondSurface({ world, sample, ambience, uniforms }: Site, pond: Pond): Mesh {
  const amber = hasHydrocarbonSeas(world);
  const water = new Color().setHSL(amber ? 0.085 : 0.52, 0.6, 0.2).lerp(new Color(0, 0, 0), ambience.darkness * 0.75);
  const algae = sample.microbes.find((p) => p.medium === Medium.Water && p.energy !== Energy.Chemical && p.energy !== Energy.Prey);
  if (algae) {
    const [r, g, b] = microbeTint(algae, world.preset.starTemperature);
    water.lerp(new Color(r, g, b).multiplyScalar(1 - ambience.darkness * 0.8), microbeShare(algae) * 0.5);
  }
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  const down = normalize(cameraPosition.sub(positionWorld)).y.max(0);
  const p = positionWorld.xz;
  const wave = mx_noise_float(vec3(p.x.mul(0.16), p.y.mul(0.16), uniforms.clock.mul(0.35)));
  const chop = mx_noise_float(vec3(p.x.mul(0.7), p.y.mul(0.7), uniforms.clock.mul(0.8)));
  const mirror = down.add(wave.add(chop.mul(0.5)).mul(0.09)).oneMinus().clamp(0, 1).pow(3);
  const glint = wave.mul(0.6).add(chop).abs().oneMinus().max(0).pow(14).mul(0.15);
  const sky = uniform(ambience.horizon);
  material.colorNode = blendNodes(uniform(water), sky, mirror).add(sky.mul(glint));
  material.opacityNode = mirror.mul(0.6).add(0.34).add(glint.mul(0.4)).min(0.95);
  const geometry = new CircleGeometry(pond.radius * 1.25, 48);
  geometry.rotateX(-Math.PI / 2);
  const mesh = new Mesh(geometry, material);
  mesh.position.set(pond.x, pond.level, pond.z);
  return mesh;
}

/** Slanting beams of light in sunlit water. */
function createShafts({ habitat, ambience, uniforms, random }: Site): Object3D {
  const material = new MeshBasicNodeMaterial({
    side: DoubleSide,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const across = uv().x.mul(2).sub(1).abs().oneMinus();
  const distance = positionWorld.sub(cameraPosition).length();
  const flicker = mx_noise_float(vec3(positionWorld.x.mul(0.05), positionWorld.z.mul(0.05), uniforms.clock.mul(0.25))).mul(0.5).add(0.6);
  material.colorNode = uniform(ambience.zenith.clone().multiplyScalar(0.3 * ambience.caustics));
  material.opacityNode = step(0, 1, across)
    .mul(uv().y.pow(1.4))
    .mul(flicker)
    .mul(step(8, 40, distance))
    .mul(distance.mul(-0.009).exp())
    .mul(float(0.8));
  const height = habitat.ceiling + 8;
  const root = new SceneGroup();
  const geometry = new PlaneGeometry(1, height);
  geometry.translate(0, -height / 2, 0);
  const lean = ambience.sun.clone().negate();
  const tilt = new Quaternion().setFromUnitVectors(new Vector3(0, -1, 0), lean.setY(Math.min(lean.y, -0.8)).normalize());
  for (let i = 0; i < 26; i++) {
    const mesh = new Mesh(geometry, material);
    const angle = random() * Math.PI * 2;
    const radius = 130 * Math.sqrt(random());
    mesh.position.set(Math.cos(angle) * radius, habitat.ceiling + 2, Math.sin(angle) * radius);
    mesh.scale.set(4 + random() * 9, 1, 1);
    mesh.quaternion.copy(tilt).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), random() * Math.PI));
    root.add(mesh);
  }
  return root;
}

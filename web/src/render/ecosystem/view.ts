import {
  Color,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Mesh,
  NeutralToneMapping,
  PerspectiveCamera,
  Scene,
  Vector2,
  Vector3,
  WebGPURenderer,
} from "three/webgpu";
import { densityFogFactor, fog, uniform } from "three/tsl";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Energy, type CellDetail, type Metrics, type WorldInfo } from "../../sim/protocol";
import type { CreateEcosystemView, EcosystemView } from "../types";
import { createAmbience } from "./ambience";
import { buildBody } from "./bodies/body";
import { createEnvironment, microbeTint, type Environment } from "./environment";
import { Habitat, PATCH_RADIUS } from "./habitat";
import { createCreatureMaterial, createSceneUniforms, lookOf, type CreatureLook } from "./material";
import { Bursts } from "./particles";
import { clamp, createRandom, seedFrom } from "./random";
import { Form, Motion, sample, type Sample } from "./sample";
import { STEP_SECONDS, Swarm, type InstanceTarget } from "./swarm";

const START_DISTANCE = 58;
/** Zooming out this far leaves the ecosystem. */
const EXIT_DISTANCE = 185;
/** Steps run in one frame at most; a slow frame slows the creatures down instead of piling up work. */
const MAX_STEPS_PER_FRAME = 4;
const CLICK_PIXELS = 5;

interface Herd {
  species: number;
  mesh: InstancedMesh;
  pose: InstancedBufferAttribute;
  target: InstanceTarget;
}

/** Everything that belongs to one cell and is thrown away with it. */
interface Stage {
  scene: Scene;
  sample: Sample;
  habitat: Habitat;
  swarm: Swarm;
  herds: Herd[];
  environment: Environment;
}

export const createEcosystemView: CreateEcosystemView = async (canvas) => {
  const renderer = new WebGPURenderer({ canvas, antialias: true });
  await renderer.init();
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  const backend = "isWebGPUBackend" in renderer.backend ? "webgpu" : "webgl2";

  const camera = new PerspectiveCamera(46, 1, 0.5, 3000);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 7;
  controls.maxDistance = EXIT_DISTANCE + 10;
  controls.zoomSpeed = 0.8;

  const uniforms = createSceneUniforms();
  const creatureMaterial = createCreatureMaterial(uniforms);
  const exitListeners: (() => void)[] = [];
  const pickListeners: ((species: number) => void)[] = [];
  let stage: Stage | null = null;
  let leaving = false;
  let last = performance.now();
  let owed = 0;
  let fps = 0;
  let frames = 0;
  let countedSince = last;

  function setScene(cell: CellDetail, world: WorldInfo, metrics: Metrics): void {
    clearStage();
    stage = createStage(cell, world, metrics);
    leaving = false;
    owed = 0;
    frameCamera(stage);
  }

  function createStage(cell: CellDetail, world: WorldInfo, metrics: Metrics): Stage {
    const seed = seedFrom(cell.cell, cell.year, Math.floor(cell.year / 2 ** 32), world.seed);
    const random = createRandom(seed);
    const { starTemperature, gravity } = world.preset;
    const picked = sample(cell);
    const habitat = new Habitat(cell, picked);
    const ambience = createAmbience(cell, picked, world, metrics);
    uniforms.glow.value = ambience.darkness * 0.9;
    uniforms.caustics.value = ambience.caustics;
    uniforms.rim.value = picked.magnified ? 0.55 : 0;

    const scene = new Scene();
    scene.fogNode = fog(uniform(ambience.horizon), densityFogFactor(uniform(ambience.fogDensity)));
    const swarm = new Swarm(picked.groups, habitat, seed);
    const environment = createEnvironment({
      cell,
      world,
      sample: picked,
      habitat,
      ambience,
      uniforms,
      creatureMaterial,
      random,
      vents: ventPlaces(picked, swarm, habitat),
    });
    scene.add(environment.root);

    const submerged = picked.liquid || picked.magnified;
    const herds = picked.groups.map((group): Herd => {
      const { species } = group.population;
      const { geometry, flex } = buildBody(group, createRandom(seedFrom(species, 11)), {
        liquid: submerged || group.inPond,
        gravity,
        starTemperature,
      });
      const pose = new InstancedBufferAttribute(new Float32Array(group.count * 4), 4);
      pose.setUsage(DynamicDrawUsage);
      geometry.setAttribute("pose", pose);
      const mesh = new InstancedMesh(geometry, creatureMaterial, group.count);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      Object.assign(mesh.userData, lookOf(flex));
      scene.add(mesh);
      return {
        species,
        mesh,
        pose,
        target: { matrices: mesh.instanceMatrix.array as Float32Array, poses: pose.array as Float32Array },
      };
    });

    const bursts = new Bursts(uniforms, random);
    scene.add(bursts.mesh);
    const colours = picked.groups.map(({ population }) => new Color(...microbeTint(population, starTemperature).slice(0, 3)));
    swarm.onCatch = (x, y, z, group) => bursts.add(x, y, z, picked.groups[group].size, colours[group]);
    return { scene, sample: picked, habitat, swarm, herds, environment };
  }

  function clearStage(): void {
    if (!stage) return;
    stage.environment.sun.dispose();
    stage.scene.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      object.geometry.dispose();
      if (object.material !== creatureMaterial) object.material.dispose();
      if (object instanceof InstancedMesh) object.dispose();
    });
    stage = null;
  }

  function frameCamera(opened: Stage): void {
    const { habitat, environment, sample: { liquid, magnified, groups } } = opened;
    const submerged = liquid || magnified;
    const floor = habitat.ground(0, 0);
    const height = submerged ? floor + habitat.ceiling * 0.34 : floor + 4;
    controls.target.set(0, height, 0);
    controls.minPolarAngle = 0.2;
    controls.maxPolarAngle = submerged ? 2.1 : 1.54;
    const { sun } = environment;
    // Look across the light rather than into it, so shapes stay readable.
    const azimuth = Math.atan2(sun.position.x, sun.position.z) + 1.8;
    const tilt = submerged ? 1.5 : groups.some((group) => group.size > 12) ? 1.33 : 1.25;
    // Turn a little further where a tree would stand in the way.
    let fewest = Infinity;
    const position = new Vector3();
    for (const turn of [0, 0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.6]) {
      position.setFromSphericalCoords(START_DISTANCE, tilt, azimuth + turn).add(controls.target);
      const blocking = plantsInTheWay(opened, position);
      if (blocking >= fewest) continue;
      fewest = blocking;
      camera.position.copy(position);
    }
    controls.update();
  }

  /** Tall plants close to the line from a camera position to the middle of the scene. */
  function plantsInTheWay({ swarm, sample: { groups } }: Stage, from: Vector3): number {
    const length = Math.hypot(from.x, from.z);
    let blocking = 0;
    for (let i = 0; i < swarm.count; i++) {
      if (groups[swarm.group[i]].motion !== Motion.Rooted || swarm.scale[i] < 4) continue;
      const along = clamp((swarm.x[i] * from.x + swarm.z[i] * from.z) / length, 0, length + 6);
      const aside = Math.hypot(swarm.x[i] - (from.x / length) * along, swarm.z[i] - (from.z / length) * along);
      // Leaves next to the lens hide more than a trunk in the distance.
      if (aside < 2 + swarm.scale[i] * 0.4) blocking += along / length;
    }
    return blocking;
  }

  function moveCamera({ habitat, environment }: Stage): void {
    const { target } = controls;
    const outside = Math.hypot(target.x, target.z) / (PATCH_RADIUS * 0.9);
    if (outside > 1) {
      target.x /= outside;
      target.z /= outside;
    }
    const low = habitat.surface(target.x, target.z) + 1.5;
    target.y = clamp(target.y, low, habitat.liquid ? habitat.ceiling - 6 : low + 16);
    controls.update();
    const floor = habitat.surface(camera.position.x, camera.position.z) + 1.4;
    const roof = habitat.liquid ? habitat.ceiling - 0.5 : Infinity;
    camera.position.y = clamp(camera.position.y, floor, Math.max(floor, roof));
    environment.sky.position.copy(camera.position);
  }

  function frame(): void {
    const now = performance.now();
    const elapsed = Math.min((now - last) / 1000, 0.25);
    last = now;
    frames++;
    if (now - countedSince >= 1000) {
      fps = (frames * 1000) / (now - countedSince);
      frames = 0;
      countedSince = now;
    }
    if (!stage || !fitCanvas()) return;
    uniforms.clock.value += elapsed;
    owed = Math.min(owed + elapsed, MAX_STEPS_PER_FRAME * STEP_SECONDS);
    while (owed >= STEP_SECONDS) {
      stage.swarm.step();
      owed -= STEP_SECONDS;
    }
    const alpha = owed / STEP_SECONDS;
    stage.herds.forEach(({ mesh, pose, target }, g) => {
      if (!stage!.swarm.write(g, target, alpha)) return;
      mesh.instanceMatrix.needsUpdate = true;
      pose.needsUpdate = true;
    });
    moveCamera(stage);
    renderer.render(stage.scene, camera);
    checkExit();
  }

  function checkExit(): void {
    const out = camera.position.distanceTo(controls.target) > EXIT_DISTANCE;
    if (out && !leaving) exitListeners.forEach((listener) => listener());
    leaving = out;
  }

  /** Matches the drawing buffer to the element; false while the element is hidden. */
  function fitCanvas(): boolean {
    const { clientWidth, clientHeight } = canvas;
    if (clientWidth === 0 || clientHeight === 0) return false;
    const ratio = Math.min(devicePixelRatio, 2);
    renderer.getSize(size);
    if (size.x !== clientWidth || size.y !== clientHeight || renderer.getPixelRatio() !== ratio) {
      renderer.setPixelRatio(ratio);
      renderer.setSize(clientWidth, clientHeight, false);
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
    }
    return true;
  }
  const size = new Vector2();

  let pressX = 0;
  let pressY = 0;
  const onPointerDown = (event: PointerEvent): void => {
    pressX = event.clientX;
    pressY = event.clientY;
  };
  const onPointerUp = (event: PointerEvent): void => {
    if (event.button !== 0 || Math.hypot(event.clientX - pressX, event.clientY - pressY) > CLICK_PIXELS) return;
    const box = canvas.getBoundingClientRect();
    pick(event.clientX - box.left, event.clientY - box.top);
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointerup", onPointerUp);

  /** Highlights the species under the cursor; a click on nothing clears the highlight. */
  function pick(x: number, y: number): void {
    if (!stage) return;
    const g = nearestGroup(stage, x, y);
    stage.herds.forEach(({ mesh }, other) => ((mesh.userData as CreatureLook).highlight = other === g ? 1 : 0));
    if (g !== null) pickListeners.forEach((listener) => listener(stage!.herds[g].species));
  }

  function nearestGroup({ swarm, sample: { groups } }: Stage, x: number, y: number): number | null {
    const point = new Vector3();
    const { clientWidth, clientHeight } = canvas;
    const pixelsPerUnit = clientHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
    let best: number | null = null;
    let bestScore = Infinity;
    for (let i = 0; i < swarm.count; i++) {
      const g = swarm.group[i];
      const { form, motion } = groups[g];
      const middle = form === Form.Animal && motion !== Motion.Walk ? 0 : form === Form.Microbe ? 0 : 0.4;
      point.set(swarm.x[i], swarm.y[i] + swarm.scale[i] * middle, swarm.z[i]);
      const depth = point.distanceTo(camera.position);
      point.project(camera);
      if (point.z > 1) continue;
      const away = Math.hypot((point.x * 0.5 + 0.5) * clientWidth - x, (0.5 - point.y * 0.5) * clientHeight - y);
      const radius = (swarm.scale[i] * 0.42 * pixelsPerUnit) / depth;
      if (away > radius + 10) continue;
      // Prefer the creature whose middle is closest, and the nearer one when they overlap.
      const score = (away / (radius + 10)) * 40 + depth;
      if (score < bestScore) {
        bestScore = score;
        best = g;
      }
    }
    return best;
  }

  await renderer.setAnimationLoop(frame);

  const view: EcosystemView = {
    setScene,
    onExit: (callback) => void exitListeners.push(callback),
    onPick: (callback) => void pickListeners.push(callback),
    stats: () => ({ fps, backend, creatures: stage?.swarm.count ?? 0 }),
    dispose() {
      void renderer.setAnimationLoop(null);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointerup", onPointerUp);
      controls.dispose();
      clearStage();
      creatureMaterial.dispose();
      renderer.dispose();
    },
  };
  return view;
};

/** Chimneys stand next to the big chemical users, or alone where only microbes use them. */
function ventPlaces({ groups, microbes, liquid, magnified }: Sample, swarm: Swarm, habitat: Habitat): Float32Array {
  if (magnified) return new Float32Array();
  const places: number[] = [];
  const add = (x: number, z: number) => places.push(x, habitat.ground(x, z) - 0.3, z);
  groups.forEach((group, g) => {
    if (group.form !== Form.Vent || group.motion !== Motion.Rooted || places.length >= 12) return;
    for (let k = 0; k < Math.min(3, group.count); k++) {
      const i = swarm.start[g] + k;
      add(swarm.x[i] + group.size * 0.6, swarm.z[i]);
    }
  });
  if (places.length === 0 && liquid && microbes.some((p) => p.energy === Energy.Chemical)) {
    add(-26, 14);
    add(38, -30);
  }
  return new Float32Array(places);
}

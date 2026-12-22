import { Color, PerspectiveCamera, SRGBColorSpace, Scene, Vector3, WebGPURenderer } from "three/webgpu";
import type { Frame, WorldInfo } from "../../sim/protocol";
import type { CreatePlanetView, Overlay, PlanetView, ZoomLevel } from "../types";
import { createArrows, type Arrows } from "./arrows";
import { createPalette, paint, paintSurface, starColour, type Palette } from "./colours";
import { createGlobe, type Globe } from "./globe";
import { createImpact } from "./impact";
import { surfaceHeight } from "./mesh";
import { createNoise } from "./noise";
import { FIELD_OF_VIEW, createOrbit, hitSphere } from "./orbit";
import { createSky } from "./sky";
import { createUniforms } from "./uniforms";

export { legend, type Legend } from "./colours";

/** Seconds the star takes around the sky; a pretty pace, not the planet's real day. */
const DAY_SECONDS = 300;
/** How quickly colours follow the simulation, per second. */
const COLOUR_RATE = 10;
const NONE = -1;

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);

/** Everything that is rebuilt when another world is loaded. */
interface Planet {
  world: WorldInfo;
  globe: Globe;
  arrows: Arrows;
  palette: Palette;
  /** Colour bytes to move to, and the exact values on the way there. */
  target: Uint8Array;
  shown: Float32Array;
}

export const createPlanetView: CreatePlanetView = async (canvas) => {
  const renderer = new WebGPURenderer({ canvas, antialias: true });
  await renderer.init();
  const webgpu = "isWebGPUBackend" in renderer.backend;

  const u = createUniforms();
  const scene = new Scene();
  scene.background = new Color(0x04060b);
  const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 0.02, 200);
  const noise = createNoise();
  const sky = createSky(u);
  const impact = createImpact(u);
  scene.add(sky.group, impact.mesh);

  let planet: Planet | null = null;
  let frame: Frame | null = null;
  let overlay: Overlay = "biomes";
  let dispersal: number | null = null;
  let hovered = NONE;
  let centre = 0;
  let sunAngle = -0.15;
  /** The next frame replaces the colours at once instead of fading to them. */
  let snap = true;
  let settling = false;
  let arrowsStale = false;
  let resized = true;

  const picks: ((cell: number) => void)[] = [];
  const hovers: ((cell: number | null) => void)[] = [];
  const levels: ((level: ZoomLevel) => void)[] = [];
  const enters: ((cell: number) => void)[] = [];

  const ray = new Vector3();
  const airTarget = new Color(0.3, 0.55, 1);
  const right = new Vector3();
  const scratchColour = new Color();

  const orbit = createOrbit(canvas, camera, {
    click(x, y) {
      const cell = cellAt(x, y);
      if (cell !== NONE) for (const callback of picks) callback(cell);
    },
    doubleClick(x, y) {
      enter(cellAt(x, y));
    },
    pushThrough() {
      const { pointer } = orbit;
      const under = pointer ? cellAt(pointer.x, pointer.y) : NONE;
      enter(under === NONE ? centre : under);
    },
    level(level) {
      for (const callback of levels) callback(level);
    },
  });

  function enter(cell: number) {
    if (planet && cell !== NONE) for (const callback of enters) callback(cell);
  }

  /** Walks from cell to cell towards a direction. */
  function nearest(world: WorldInfo, to: Vector3, start: number): number {
    const { positions, neighbours } = world;
    let best = start;
    let closest = NONE;
    for (let next = start; ; ) {
      for (let k = NONE; k < 6; k++) {
        const cell = k === NONE ? next : neighbours[next * 6 + k];
        const near = to.x * positions[cell * 3] + to.y * positions[cell * 3 + 1] + to.z * positions[cell * 3 + 2];
        if (near > closest) {
          closest = near;
          best = cell;
        }
      }
      if (best === next) return best;
      next = best;
    }
  }

  function cellAt(x: number, y: number): number {
    if (!planet || !hitSphere(camera, canvas, x, y, 1, ray)) return NONE;
    const { world } = planet;
    let cell = nearest(world, ray, centre);
    // High ground is met before sea level when seen at an angle.
    for (let i = 0; i < 2; i++) {
      if (!hitSphere(camera, canvas, x, y, 1 + surfaceHeight(world.elevation[cell]), ray)) break;
      cell = nearest(world, ray, cell);
    }
    return cell;
  }

  function repaint() {
    if (!planet || !frame) return;
    paint(overlay, frame, planet.world, planet.palette, planet.target);
    paintSurface(frame, planet.globe.surface);
    settling = true;
  }

  function setAir({ preset }: WorldInfo, { metrics }: Frame) {
    const { freezeK } = preset.solvent;
    if (freezeK < 150) airTarget.set("#d8893f");
    else if (freezeK < 250) airTarget.set("#93a9dc");
    else {
      // Haze turns to blue sky as the oxidant builds up.
      const clear = clamp01((Math.log10(metrics.gases[0].bar + 1e-12) + 5) / 4);
      airTarget.set("#b99a8c").lerp(scratchColour.set("#6aa6ff"), clear);
    }
  }

  function settle(seconds: number) {
    const { target, shown, globe } = planet!;
    const share = snap ? 1 : 1 - Math.exp(-COLOUR_RATE * seconds);
    let furthest = 0;
    for (let i = 0; i < shown.length; i++) {
      const change = target[i] - shown[i];
      furthest = Math.max(furthest, Math.abs(change));
      shown[i] += change * share;
      globe.colours[i] = shown[i] + 0.5;
    }
    globe.upload();
    settling = furthest > 0.5 && !snap;
    snap = false;
  }

  const approach = (from: number, to: number, seconds: number, rate: number) => {
    const next = from + (to - from) * (1 - Math.exp(-rate * seconds));
    return Math.abs(to - next) < 1e-3 ? to : next;
  };

  function draw(seconds: number) {
    if (resized) {
      resized = false;
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
      camera.aspect = canvas.clientWidth / canvas.clientHeight;
      camera.updateProjectionMatrix();
    }
    orbit.update(seconds);
    u.time.value += seconds;
    u.near.value = orbit.closeness;
    u.data.value = approach(u.data.value, overlay === "biomes" ? 0 : 1, seconds, 8);
    u.airColour.value.lerp(airTarget, 1 - Math.exp(-2 * seconds));
    if (planet && !planet.world.preset.tidallyLocked) {
      sunAngle += (seconds * 2 * Math.PI) / DAY_SECONDS;
      u.sun.value.set(Math.cos(sunAngle), 0.3, Math.sin(sunAngle)).normalize();
    }
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    u.keyLight.value.copy(camera.up).sub(right).normalize();
    sky.face(camera.quaternion);
    impact.update(seconds, camera);
    if (planet) {
      if (settling) settle(seconds);
      follow(planet);
    }
    renderer.render(scene, camera);
  }

  /** Updates what depends on where the camera and the pointer are. */
  function follow({ world, arrows }: Planet) {
    const middle = nearest(world, orbit.focus, centre);
    if (middle !== centre) {
      centre = middle;
      arrowsStale = true;
    }
    // Without instances instead of invisible, so that the shader is compiled before it is first needed.
    if (dispersal === null || frame === null || orbit.closeness < 0.35) {
      arrows.clear();
      arrowsStale = true;
    } else if (arrowsStale) {
      arrows.update(frame, dispersal, centre);
      arrowsStale = false;
    }
    const { pointer } = orbit;
    const under = pointer ? cellAt(pointer.x, pointer.y) : NONE;
    if (under === hovered) return;
    hovered = u.hovered.value = under;
    for (const callback of hovers) callback(under === NONE ? null : under);
  }

  function clearPlanet() {
    if (!planet) return;
    scene.remove(planet.globe.mesh, planet.arrows.mesh);
    planet.globe.dispose();
    planet.arrows.dispose();
    planet = null;
  }

  let last = 0;
  let fps = 0;
  let counted = 0;
  let countingSince = 0;
  renderer.setAnimationLoop((now: number) => {
    const visible =
      canvas.clientWidth > 0 &&
      canvas.clientHeight > 0 &&
      canvas.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    if (!visible) {
      last = countingSince = counted = 0;
      return;
    }
    if (last === 0) last = countingSince = now;
    draw(Math.min((now - last) / 1000, 0.1));
    last = now;
    counted++;
    if (now - countingSince < 500) return;
    fps = (counted * 1000) / (now - countingSince);
    counted = 0;
    countingSince = now;
  });

  const resizes = new ResizeObserver(() => (resized = true));
  resizes.observe(canvas);

  const view: PlanetView = {
    setWorld(world) {
      clearPlanet();
      const globe = createGlobe(world, noise, u);
      const arrows = createArrows(world, u);
      const bytes = globe.colours.length;
      planet = {
        world,
        globe,
        arrows,
        palette: createPalette(world),
        target: new Uint8Array(bytes).fill(60),
        shown: new Float32Array(bytes),
      };
      scene.add(globe.mesh, arrows.mesh);
      frame = null;
      centre = 0;
      hovered = u.hovered.value = u.selected.value = NONE;
      snap = settling = true;
      const { starTemperature } = world.preset;
      const [r, g, b] = starColour(starTemperature);
      // Half way to white: enough to feel the star without losing the colours of the ground.
      u.sunColour.value.setRGB(r / 255, g / 255, b / 255, SRGBColorSpace).lerp(scratchColour.set(1, 1, 1), 0.45);
      sky.setSunSize(starTemperature);
      if (world.preset.tidallyLocked) u.sun.value.set(1, 0, 0);
      u.impact.age.value = 1e3;
    },
    setFrame(next) {
      if (!planet) return;
      snap ||= frame === null;
      frame = next;
      setAir(planet.world, next);
      repaint();
      arrowsStale = true;
    },
    setOverlay(next) {
      overlay = next;
      repaint();
    },
    setSelected(cell) {
      u.selected.value = cell ?? NONE;
    },
    setWatchedDispersal(next) {
      dispersal = next;
      arrowsStale = true;
    },
    flyTo(cell, level) {
      if (planet) orbit.flyTo(ray.fromArray(planet.world.positions, cell * 3), level);
    },
    impact(cell, diameterKm) {
      if (planet) impact.start(ray.fromArray(planet.world.positions, cell * 3), diameterKm);
    },
    onPick: (callback) => void picks.push(callback),
    onHover: (callback) => void hovers.push(callback),
    onZoomLevel: (callback) => void levels.push(callback),
    onEnter: (callback) => void enters.push(callback),
    stats: () => ({ fps, backend: webgpu ? "webgpu" : "webgl2" }),
    dispose() {
      renderer.setAnimationLoop(null);
      resizes.disconnect();
      orbit.dispose();
      clearPlanet();
      sky.dispose();
      impact.dispose();
      noise.dispose();
      renderer.dispose();
    },
  };
  return view;
};

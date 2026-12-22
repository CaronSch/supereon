import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  Vector3,
} from "three/webgpu";
import {
  Fn,
  attribute,
  cameraPosition,
  dot,
  exp,
  length,
  max,
  mix,
  normalize,
  positionWorld,
  pow,
  smoothstep,
  uv,
  varying,
  vec3,
} from "three/tsl";
import type { Node } from "three/webgpu";
import { starColour } from "./colours";
import { fade, type Uniforms } from "./uniforms";

const SHELL = 1.12;
const STARS = 4500;
const STAR_DISTANCE = 120;
const SUN_DISTANCE = 60;

export interface Sky {
  group: Group;
  /** Turns the star's disc towards the camera. */
  face(camera: Quaternion): void;
  /** Cool stars look larger: their habitable planets orbit closer. */
  setSunSize(kelvin: number): void;
  dispose(): void;
}

function glowing(colour: Node<"vec3">): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  material.colorNode = colour;
  material.blending = AdditiveBlending;
  material.transparent = true;
  material.depthWrite = false;
  return material;
}

export function createSky(u: Uniforms): Sky {
  const air = new Mesh(new SphereGeometry(SHELL, 96, 64), glowing(airGlow(u)));
  (air.material as MeshBasicNodeMaterial).side = BackSide;
  air.renderOrder = 2;

  const stars = new Mesh(starField(), glowing(starLight()));
  stars.frustumCulled = false;

  const sun = new Mesh(new PlaneGeometry(1, 1), glowing(sunDisc(u)));
  sun.renderOrder = 1;

  const group = new Group();
  group.add(air, stars, sun);
  return {
    group,
    face(camera) {
      sun.position.copy(u.sun.value).multiplyScalar(SUN_DISTANCE);
      sun.quaternion.copy(camera);
    },
    setSunSize(kelvin) {
      sun.scale.setScalar(22 * Math.min(Math.max(5772 / kelvin, 0.7), 2.2));
    },
    dispose() {
      for (const mesh of [air, stars, sun]) {
        mesh.geometry.dispose();
        (mesh.material as MeshBasicNodeMaterial).dispose();
      }
    },
  };
}

/** Glow of the air beside the globe, from how close the line of sight passes to the ground. */
function airGlow(u: Uniforms): Node<"vec3"> {
  return Fn(() => {
    const ray = normalize(positionWorld.sub(cameraPosition)).toVar();
    const closest = cameraPosition.sub(ray.mul(dot(cameraPosition, ray))).toVar();
    const distance = length(closest).toVar();
    const altitude = max(distance.sub(1), 0);
    const density = exp(altitude.div(-0.012)).mul(0.8).add(exp(altitude.div(-0.032)).mul(0.12));
    const thin = fade(1.03, SHELL, distance);
    const height = dot(closest.div(distance), u.sun).toVar();
    const light = smoothstep(-0.28, 0.4, height);
    const dusk = exp(height.add(0.02).div(0.16).pow2().negate());
    const towards = pow(max(dot(ray, u.sun), 0), 6).mul(1.4).add(1);
    const tint = mix(vec3(1), vec3(1.8, 0.85, 0.45), dusk.mul(0.65));
    return tint.mul(u.airColour).mul(u.sunColour.mul(0.5).add(0.5)).mul(density.mul(thin).mul(light.add(0.02)).mul(mix(1, 0.45, u.data)).mul(towards));
  })();
}

function sunDisc(u: Uniforms): Node<"vec3"> {
  return Fn(() => {
    const r = length(uv().sub(0.5)).mul(2).toVar();
    const disc = fade(0.058, 0.066, r).mul(3);
    const glow = exp(r.mul(-16)).mul(1.1).add(exp(r.mul(-5)).mul(0.14)).mul(fade(0.6, 1, r));
    return mix(u.sunColour, vec3(1), 0.25).mul(disc.add(glow));
  })();
}

function starLight(): Node<"vec3"> {
  const corner = varying(attribute("corner", "vec2"));
  const r = length(corner);
  return varying(attribute("light", "vec3")).mul(exp(r.mul(r).mul(-4.5)).mul(fade(0.8, 1, r)));
}

/** Small quads around the viewer, denser along a band like the Milky Way. */
function starField(): BufferGeometry {
  let seed = 7;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const position = new Float32Array(STARS * 12);
  const corner = new Float32Array(STARS * 8);
  const light = new Float32Array(STARS * 12);
  const index = new Uint32Array(STARS * 6);
  const pole = new Vector3(0.45, 0.8, 0.4).normalize();
  const [centre, side, top, point] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  for (let i = 0; i < STARS; i++) {
    centre.set(random() * 2 - 1, random() * 2 - 1, random() * 2 - 1).normalize();
    if (i % 2) centre.addScaledVector(pole, -centre.dot(pole) * (0.75 + 0.25 * random())).normalize();
    side.set(centre.z, 0.01, -centre.x).normalize();
    top.crossVectors(centre, side);
    const brightness = 0.18 + 0.82 * random() ** 6;
    const size = STAR_DISTANCE * (0.0011 + 0.0016 * brightness);
    const [r, g, b] = starColour(3500 + 8000 * random() ** 1.5);
    for (let c = 0; c < 4; c++) {
      const [x, y] = [c === 1 || c === 2 ? 1 : -1, c > 1 ? 1 : -1];
      point.copy(centre).multiplyScalar(STAR_DISTANCE).addScaledVector(side, x * size).addScaledVector(top, y * size);
      position.set([point.x, point.y, point.z], (i * 4 + c) * 3);
      corner.set([x, y], (i * 4 + c) * 2);
      light.set([(r / 255) * brightness, (g / 255) * brightness, (b / 255) * brightness], (i * 4 + c) * 3);
    }
    // Wound so that the front faces the middle.
    index.set([i * 4, i * 4 + 2, i * 4 + 1, i * 4, i * 4 + 3, i * 4 + 2], i * 6);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(position, 3));
  geometry.setAttribute("corner", new BufferAttribute(corner, 2));
  geometry.setAttribute("light", new BufferAttribute(light, 3));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

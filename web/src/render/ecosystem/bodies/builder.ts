import { BufferGeometry, Color, Float32BufferAttribute, IcosahedronGeometry } from "three/webgpu";
import type { Random } from "../random";

/** Linear RGB plus how strongly it glows in the dark. */
export type Tint = [r: number, g: number, b: number, glow: number];

/** How the vertex shader moves a vertex. Weights are in body lengths. */
export interface Rig {
  /** Leg swing: 0 at the hip, 1 at the foot. */
  swing?: number;
  /** Wing or fin beat: distance from the hinge. */
  flap?: number;
  /** Radians behind the body's gait phase. */
  phase?: number;
  /** How far it sinks when the head goes down to feed. */
  nod?: number;
}

export interface Ring {
  x: number;
  y: number;
  z: number;
  /** Half width and half height of the cross-section. */
  rx: number;
  ry?: number;
}

export type Paint = Tint | ((along: number, around: number) => Tint);
type Motioning = Rig | ((along: number) => Rig);

export function hsl(hue: number, saturation: number, lightness: number, glow = 0): Tint {
  const { r, g, b } = new Color().setHSL(((hue % 1) + 1) % 1, saturation, lightness);
  return [r, g, b, glow];
}

export function blend(a: Tint, b: Tint, t: number): Tint {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
}

export function shade(tint: Tint, factor: number, glow = tint[3]): Tint {
  return [tint[0] * factor, tint[1] * factor, tint[2] * factor, glow];
}

const NO_RIG: Rig = {};
const sphere = new Map<number, { points: Float32Array; faces: number[] }>();

/** Collects primitives into one indexed geometry. Normals come from the flat-shaded material. */
export class BodyBuilder {
  private readonly positions: number[] = [];
  private readonly tints: number[] = [];
  private readonly rigs: number[] = [];
  private readonly indices: number[] = [];

  constructor(private readonly random: Random) {}

  vertex(x: number, y: number, z: number, tint: Tint, rig: Rig = NO_RIG): number {
    this.positions.push(x, y, z);
    this.tints.push(...tint);
    this.rigs.push(rig.swing ?? 0, rig.flap ?? 0, rig.phase ?? 0, rig.nod ?? 0);
    return this.positions.length / 3 - 1;
  }

  triangle(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  /** A closed tube through the rings, with rounded ends. */
  tube(rings: Ring[], sides: number, paint: Paint, rig: Motioning = NO_RIG): void {
    const last = rings.length - 1;
    let previous = -1;
    for (let k = 0; k <= last; k++) {
      const ring = rings[k];
      const before = rings[Math.max(0, k - 1)];
      const after = rings[Math.min(last, k + 1)];
      const along = k / last;
      const rigged = typeof rig === "function" ? rig(along) : rig;
      // Tangent, then a cross-section frame whose first axis stays as close to x as it can.
      const [tx, ty, tz] = normalize(after.x - before.x, after.y - before.y, after.z - before.z);
      const [ax, ay, az] = Math.abs(tx) < 0.9 ? [1, 0, 0] : [0, 0, 1];
      const dot = ax * tx + ay * ty + az * tz;
      const [sx, sy, sz] = normalize(ax - dot * tx, ay - dot * ty, az - dot * tz);
      const ux = ty * sz - tz * sy;
      const uy = tz * sx - tx * sz;
      const uz = tx * sy - ty * sx;
      const ry = ring.ry ?? ring.rx;
      const first = this.positions.length / 3;
      for (let s = 0; s < sides; s++) {
        const around = (s / sides) * Math.PI * 2;
        const c = Math.cos(around) * ring.rx;
        const v = Math.sin(around) * ry;
        this.vertex(
          ring.x + sx * c + ux * v,
          ring.y + sy * c + uy * v,
          ring.z + sz * c + uz * v,
          typeof paint === "function" ? paint(along, around) : paint,
          rigged,
        );
      }
      if (previous >= 0) {
        for (let s = 0; s < sides; s++) {
          const n = (s + 1) % sides;
          this.triangle(previous + s, first + n, first + s);
          this.triangle(previous + s, previous + n, first + n);
        }
      }
      if (k === 0 || k === last) {
        const out = (k === 0 ? -0.45 : 0.45) * Math.min(ring.rx, ry);
        const tip = this.vertex(
          ring.x + tx * out,
          ring.y + ty * out,
          ring.z + tz * out,
          typeof paint === "function" ? paint(along, Math.PI / 2) : paint,
          rigged,
        );
        for (let s = 0; s < sides; s++) {
          const n = (s + 1) % sides;
          if (k === 0) this.triangle(tip, first + n, first + s);
          else this.triangle(tip, first + s, first + n);
        }
      }
      previous = first;
    }
  }

  /** A low-poly ellipsoid; `wobble` roughens it. */
  blob(
    [x, y, z]: [number, number, number],
    [rx, ry, rz]: [number, number, number],
    paint: Tint | ((height: number) => Tint),
    options: { detail?: number; rig?: Rig; wobble?: number } = {},
  ): void {
    const { detail = 1, rig = NO_RIG, wobble = 0 } = options;
    const { points, faces } = unitSphere(detail);
    const first = this.positions.length / 3;
    for (let k = 0; k < points.length; k += 3) {
      const r = 1 + (wobble > 0 ? (this.random() - 0.5) * wobble : 0);
      const height = points[k + 1];
      this.vertex(
        x + points[k] * rx * r,
        y + height * ry * r,
        z + points[k + 2] * rz * r,
        typeof paint === "function" ? paint(height * 0.5 + 0.5) : paint,
        rig,
      );
    }
    for (const face of faces) this.indices.push(first + face);
  }

  /** A thin strip between two edges, for leaves, fins and wings. Has a face on either side. */
  strip(
    left: [number, number, number][],
    right: [number, number, number][],
    paint: Tint | ((along: number) => Tint),
    rig: Motioning = NO_RIG,
  ): void {
    const last = left.length - 1;
    let previous = -1;
    for (let k = 0; k <= last; k++) {
      const along = k / last;
      const tint = typeof paint === "function" ? paint(along) : paint;
      const rigged = typeof rig === "function" ? rig(along) : rig;
      const first = this.vertex(...left[k], tint, rigged);
      this.vertex(...right[k], tint, rigged);
      if (previous >= 0) {
        this.triangle(previous, previous + 1, first + 1);
        this.triangle(previous, first + 1, first);
        this.triangle(previous, first + 1, previous + 1);
        this.triangle(previous, first, first + 1);
      }
      previous = first;
    }
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute("tint", new Float32BufferAttribute(this.tints, 4));
    geometry.setAttribute("rig", new Float32BufferAttribute(this.rigs, 4));
    geometry.setIndex(this.indices);
    return geometry;
  }
}

function normalize(x: number, y: number, z: number): [number, number, number] {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

/** An icosphere with shared vertices, so wobbling it leaves no cracks. */
function unitSphere(detail: number): { points: Float32Array; faces: number[] } {
  let shape = sphere.get(detail);
  if (shape) return shape;
  const source = new IcosahedronGeometry(1, detail).getAttribute("position");
  const seen = new Map<string, number>();
  const points: number[] = [];
  const faces: number[] = [];
  for (let k = 0; k < source.count; k++) {
    const key = [source.getX(k), source.getY(k), source.getZ(k)].map((v) => Math.round(v * 1e4)).join();
    let index = seen.get(key);
    if (index === undefined) {
      index = points.length / 3;
      seen.set(key, index);
      points.push(source.getX(k), source.getY(k), source.getZ(k));
    }
    faces.push(index);
  }
  shape = { points: new Float32Array(points), faces };
  sphere.set(detail, shape);
  return shape;
}

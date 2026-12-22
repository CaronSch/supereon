import { Energy, type Population } from "../../../sim/protocol";
import { clamp, mix, type Random } from "../random";
import { Motion, type Group } from "../sample";
import type { Body, Surroundings } from "./body";
import { blend, BodyBuilder, hsl, shade, type Ring, type Tint } from "./builder";

type Point = [number, number, number];

/** Foliage colour: greens for oxygen makers, purples for the rest, darker under a red star. */
export function foliage({ energy, traits }: Population, starTemperature: number): Tint {
  const spread = clamp(traits.hue, 0, 1) - 0.5;
  const red = clamp((5200 - starTemperature) / 2400, 0, 1);
  if (energy === Energy.OxygenicLight) return hsl(0.27 + spread * 0.26, mix(0.55, 0.42, red), mix(0.33, 0.24, red));
  if (energy === Energy.AnoxygenicLight) return hsl(0.88 + spread * 0.22, 0.45, mix(0.4, 0.32, red));
  return hsl(0.09 + spread * 0.14, 0.62, 0.45);
}

export function buildPlant(group: Group, random: Random, { liquid, starTemperature }: Surroundings): Body {
  const { traits } = group.population;
  const builder = new BodyBuilder(random);
  const leaf = foliage(group.population, starTemperature);
  const bloom = hsl(traits.hue * 3.7 + 0.1, 0.72, 0.6, 0.9);
  const limbs = clamp(traits.limbs, 0, 1);
  const segments = clamp(traits.segments, 0, 1);

  if (group.motion === Motion.Drift) {
    floatingRaft(builder, leaf, bloom, limbs, segments);
    return { geometry: builder.build(), flex: { sway: 0.14, pulse: 0.03 } };
  }
  if (liquid) {
    if (traits.logMass > -2) kelp(builder, random, leaf, 2 + Math.round(limbs * 4));
    else if (traits.symmetry < 0.5) seaLettuce(builder, random, leaf, bloom, 5 + Math.round(limbs * 5));
    else seaFan(builder, random, leaf, bloom, 2 + Math.round(segments * 2));
    return { geometry: builder.build(), flex: { sway: 0.13 } };
  }
  if (traits.logMass > 0.3) {
    const bark = hsl(0.06 + traits.hue * 0.05, 0.3, 0.24);
    if (traits.symmetry < 0.35) parasol(builder, random, leaf, bark, 1 + Math.round(segments * 3));
    else if (limbs < 0.22) palm(builder, random, leaf, bark, 7 + Math.round(segments * 5));
    else if (traits.symmetry < 0.65) conifer(builder, random, leaf, bark, 3 + Math.round(segments * 3));
    else broadleaf(builder, random, leaf, bark, 3 + Math.round(limbs * 4));
    return { geometry: builder.build(), flex: { sway: 0.022 } };
  }
  if (traits.logMass > -3.5) {
    if (traits.symmetry < 0.5) fern(builder, random, leaf, 7 + Math.round(limbs * 6));
    else shrub(builder, random, leaf, bloom, 7 + Math.round(limbs * 4));
    return { geometry: builder.build(), flex: { sway: 0.05 } };
  }
  sprout(builder, random, leaf, bloom, 4 + Math.round(limbs * 6));
  return { geometry: builder.build(), flex: { sway: 0.09 } };
}

/** An arching, folded leaf from the origin of its stem. */
function frond(
  builder: BodyBuilder,
  root: Point,
  angle: number,
  reach: number,
  rise: number,
  droop: number,
  width: number,
  tint: Tint,
): void {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const steps = 5;
  const left: Point[] = [];
  const middle: Point[] = [];
  const right: Point[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const out = reach * t;
    const y = root[1] + rise * Math.sin((Math.PI / 2) * Math.min(1, t * 1.25)) - droop * t * t;
    const half = width * Math.sin(Math.PI * mix(0.12, 0.99, t)) * 0.5;
    const x = root[0] + c * out;
    const z = root[2] + s * out;
    left.push([x - s * half, y + half * 0.45, z + c * half]);
    middle.push([x, y, z]);
    right.push([x + s * half, y + half * 0.45, z - c * half]);
  }
  const tip = blend(tint, [0.9, 0.9, 0.5, 0], 0.25);
  const paint = (t: number) => blend(shade(tint, 0.72), tip, t);
  builder.strip(left, middle, paint);
  builder.strip(middle, right, paint);
}

function stem(builder: BodyBuilder, from: Point, to: Point, thick: number, thin: number, tint: Tint, sides = 6): void {
  const rings: Ring[] = [];
  for (let k = 0; k <= 3; k++) {
    const t = k / 3;
    rings.push({
      x: mix(from[0], to[0], t),
      y: mix(from[1], to[1], t),
      z: mix(from[2], to[2], t),
      rx: mix(thick, thin, t ** 0.7),
    });
  }
  builder.tube(rings, sides, (along) => shade(tint, 0.8 + along * 0.4));
}

/** Darker below, sunlit on top. */
function canopy(tint: Tint, random: Random): (height: number) => Tint {
  const own = 0.88 + random() * 0.28;
  return (height) => shade(tint, own * mix(0.5, 1.3, height));
}

function broadleaf(builder: BodyBuilder, random: Random, leaf: Tint, bark: Tint, branches: number): void {
  const crown = 0.52;
  stem(builder, [0, -0.02, 0], [0.02, crown, 0.01], 0.055, 0.03, bark, 7);
  builder.blob([0.01, 0.8, 0], [0.24, 0.2, 0.24], canopy(leaf, random), { wobble: 0.22 });
  for (let b = 0; b < branches; b++) {
    const angle = (b / branches) * Math.PI * 2 + random() * 0.7;
    const reach = 0.2 + random() * 0.1;
    const x = Math.cos(angle) * reach;
    const z = Math.sin(angle) * reach;
    const y = 0.56 + random() * 0.16;
    stem(builder, [0, 0.34 + random() * 0.12, 0], [x, y, z], 0.025, 0.012, bark, 5);
    const r = 0.14 + random() * 0.07;
    builder.blob([x * 1.1, y + 0.05, z * 1.1], [r, r * 0.8, r], canopy(leaf, random), { wobble: 0.25 });
  }
}

function conifer(builder: BodyBuilder, random: Random, leaf: Tint, bark: Tint, tiers: number): void {
  stem(builder, [0, -0.02, 0], [0, 0.4, 0], 0.045, 0.03, bark, 6);
  for (let t = 0; t < tiers; t++) {
    const low = mix(0.2, 0.72, t / (tiers - 1));
    const tall = 0.72 / tiers + 0.14;
    const wide = mix(0.27, 0.11, t / (tiers - 1));
    const turn = random() * 0.05;
    builder.tube(
      [
        { x: 0, y: low + 0.03, z: 0, rx: wide * 0.45 },
        { x: turn, y: low, z: 0, rx: wide },
        { x: 0, y: low + tall * 0.5, z: 0, rx: wide * 0.5 },
        { x: 0, y: low + tall, z: 0, rx: 0.012 },
      ],
      8,
      (along, around) => shade(leaf, mix(0.55, 1.25, along) * (Math.sin(around * 3 + t) > 0 ? 1.08 : 0.92)),
    );
  }
}

function parasol(builder: BodyBuilder, random: Random, leaf: Tint, bark: Tint, tiers: number): void {
  stem(builder, [0, -0.02, 0], [0.03, 0.9, 0], 0.05, 0.022, bark, 7);
  for (let t = 0; t < tiers; t++) {
    const y = 0.9 - t * 0.2;
    const wide = 0.34 - t * 0.055;
    const side = t === 0 ? 0 : 0.07;
    const angle = random() * Math.PI * 2;
    builder.tube(
      [
        { x: Math.cos(angle) * side, y: y - 0.02, z: Math.sin(angle) * side, rx: wide * 0.5 },
        { x: Math.cos(angle) * side, y: y - 0.045, z: Math.sin(angle) * side, rx: wide },
        { x: Math.cos(angle) * side, y: y + 0.03, z: Math.sin(angle) * side, rx: wide * 0.78 },
        { x: Math.cos(angle) * side, y: y + 0.085, z: Math.sin(angle) * side, rx: wide * 0.25 },
      ],
      9,
      (along, around) => shade(leaf, mix(0.5, 1.3, along) * (Math.sin(around * 4.5) > 0 ? 1.06 : 0.94)),
    );
  }
}

function palm(builder: BodyBuilder, random: Random, leaf: Tint, bark: Tint, fronds: number): void {
  const lean = 0.08 + random() * 0.08;
  const rings: Ring[] = [];
  for (let k = 0; k <= 8; k++) {
    const t = k / 8;
    rings.push({ x: lean * t * t, y: t * 0.74 - 0.02, z: 0, rx: 0.045 * (1 - t * 0.45) * (k % 2 ? 1.12 : 0.92) });
  }
  builder.tube(rings, 7, (along) => shade(bark, 0.9 + along * 0.7));
  for (let f = 0; f < fronds; f++) {
    const angle = (f / fronds) * Math.PI * 2 + random() * 0.3;
    frond(builder, [lean, 0.72, 0], angle, 0.36 + random() * 0.08, 0.2 + random() * 0.1, 0.3, 0.11, leaf);
  }
}

function fern(builder: BodyBuilder, random: Random, leaf: Tint, fronds: number): void {
  for (let f = 0; f < fronds; f++) {
    const inner = f % 3 === 0;
    const angle = (f / fronds) * Math.PI * 2 + random() * 0.5;
    const rise = inner ? 0.95 : 0.6 + random() * 0.2;
    frond(builder, [0, 0, 0], angle, inner ? 0.28 : 0.55, rise, inner ? 0.1 : 0.34, 0.17, shade(leaf, 0.85 + random() * 0.4));
  }
}

function shrub(builder: BodyBuilder, random: Random, leaf: Tint, bloom: Tint, lumps: number): void {
  for (let l = 0; l < lumps; l++) {
    const angle = (l / lumps) * Math.PI * 2 + random();
    const out = l === 0 ? 0 : 0.2 + random() * 0.14;
    const r = 0.19 + random() * 0.08;
    const x = Math.cos(angle) * out;
    const z = Math.sin(angle) * out;
    const y = l === 0 ? 0.68 : 0.2 + random() * 0.32;
    builder.blob([x, y, z], [r, r * 0.95, r], canopy(leaf, random), { wobble: 0.24 });
    for (let b = 0; b < 3; b++) {
      const turn = random() * Math.PI * 2;
      const lift = 0.35 + random() * 0.5;
      const flat = Math.sqrt(1 - lift * lift);
      builder.blob([x + Math.cos(turn) * flat * r, y + lift * r, z + Math.sin(turn) * flat * r], [0.045, 0.045, 0.045], bloom, {
        detail: 0,
      });
    }
  }
}

function sprout(builder: BodyBuilder, random: Random, leaf: Tint, bloom: Tint, blades: number): void {
  for (let b = 0; b < blades; b++) {
    const angle = (b / blades) * Math.PI * 2 + random() * 0.8;
    frond(builder, [0, 0, 0], angle, 0.2 + random() * 0.25, 0.45 + random() * 0.35, 0.12, 0.13, shade(leaf, 0.9 + random() * 0.35));
  }
  for (let f = 0; f < 2; f++) {
    const x = (random() - 0.5) * 0.3;
    const z = (random() - 0.5) * 0.3;
    const y = 0.75 + random() * 0.2;
    stem(builder, [0, 0, 0], [x, y, z], 0.018, 0.012, leaf, 4);
    builder.blob([x, y + 0.04, z], [0.085, 0.06, 0.085], (h) => (h > 0.7 ? shade(bloom, 1.3) : bloom), { detail: 0 });
  }
}

function kelp(builder: BodyBuilder, random: Random, leaf: Tint, strands: number): void {
  for (let s = 0; s < strands; s++) {
    const angle = (s / strands) * Math.PI * 2 + random();
    const tall = s === 0 ? 1 : 0.6 + random() * 0.38;
    const rootX = Math.cos(angle) * 0.045;
    const rootZ = Math.sin(angle) * 0.045;
    const drift = 0.05 + random() * 0.05;
    const rings: Ring[] = [];
    const nodes = 9;
    for (let k = 0; k <= nodes; k++) {
      const t = k / nodes;
      rings.push({
        x: rootX + Math.cos(angle) * drift * t + Math.sin(t * 7 + s) * 0.012,
        y: t * tall,
        z: rootZ + Math.sin(angle) * drift * t + Math.cos(t * 6 + s) * 0.012,
        rx: 0.008 * (1 - t * 0.5),
      });
    }
    builder.tube(rings, 4, shade(leaf, 0.7));
    for (let k = 1; k <= nodes; k++) {
      const { x, y, z } = rings[k];
      const side = angle + k * 2.4;
      const long = 0.15 * (1 - (k / nodes) * 0.4);
      builder.blob([x, y, z], [0.013, 0.018, 0.013], shade(leaf, 1.6), { detail: 0 });
      frond(builder, [x, y, z], side, long, 0.07, 0.03, 0.035, leaf);
      frond(builder, [x, y, z], side + Math.PI, long * 0.85, 0.05, 0.03, 0.035, shade(leaf, 1.15));
    }
  }
}

function seaLettuce(builder: BodyBuilder, random: Random, leaf: Tint, bloom: Tint, blades: number): void {
  for (let b = 0; b < blades; b++) {
    const angle = (b / blades) * Math.PI * 2 + random() * 0.6;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const tall = 0.6 + random() * 0.4;
    const left: Point[] = [];
    const right: Point[] = [];
    for (let k = 0; k <= 5; k++) {
      const t = k / 5;
      const out = 0.05 + 0.3 * t * t + (k % 2) * 0.03;
      const half = 0.03 + 0.13 * Math.sin(Math.PI * Math.min(1, t * 0.8 + 0.1));
      const y = tall * t;
      left.push([c * out - s * half, y, s * out + c * half]);
      right.push([c * out + s * half, y + (k % 2) * 0.05, s * out - c * half]);
    }
    const own = shade(leaf, 0.85 + random() * 0.4);
    builder.strip(left, right, (t) => (t > 0.95 ? blend(own, bloom, 0.6) : shade(own, 0.6 + t * 0.7)));
  }
}

/** A flat, branching fan like a gorgonian. */
function seaFan(builder: BodyBuilder, random: Random, leaf: Tint, bloom: Tint, depth: number): void {
  const branch = (x: number, y: number, angle: number, length: number, level: number): void => {
    const ex = x + Math.sin(angle) * length;
    const ey = y + Math.cos(angle) * length;
    const thick = 0.012 + 0.012 * level;
    stem(builder, [x, y, 0], [ex, ey, (random() - 0.5) * 0.06], thick, thick * 0.7, blend(bloom, leaf, 0.35 + level * 0.15), 4);
    if (level === 0) {
      builder.blob([ex, ey, 0], [0.026, 0.026, 0.026], bloom, { detail: 0 });
      return;
    }
    for (const turn of [-0.55, 0.05, 0.55]) {
      branch(ex, ey, angle + turn + (random() - 0.5) * 0.25, length * 0.72, level - 1);
    }
  };
  branch(0, 0, 0, depth > 3 ? 0.3 : 0.36, Math.min(depth, 3));
}

/** Drifting light users: fronds around a gas bladder. */
function floatingRaft(builder: BodyBuilder, leaf: Tint, bloom: Tint, limbs: number, segments: number): void {
  builder.blob([0, 0.12, 0], [0.13, 0.15, 0.13], (h) => blend(leaf, shade(leaf, 2.2), h));
  const arms = 5 + Math.round(limbs * 5);
  for (let a = 0; a < arms; a++) {
    const angle = (a / arms) * Math.PI * 2;
    frond(builder, [0, 0.05, 0], angle, 0.42, 0.16, 0.18, 0.13, leaf);
    const x = Math.cos(angle + 0.3) * 0.1;
    const z = Math.sin(angle + 0.3) * 0.1;
    const long = 0.3 + segments * 0.4;
    const rings: Ring[] = [];
    for (let k = 0; k <= 4; k++) rings.push({ x: x * (1 + k * 0.12), y: -(k / 4) * long, z: z * (1 + k * 0.12), rx: 0.013 - k * 0.002 });
    builder.tube(rings, 4, (along) => (along > 0.9 ? bloom : shade(leaf, 0.9)));
  }
}

/** Big chemical users: tube worms on the sea floor, crusts of knobbly pipes on land. */
export function buildVentLife(group: Group, random: Random, liquid: boolean): Body {
  const { traits } = group.population;
  const builder = new BodyBuilder(random);
  const plume = hsl(liquid ? traits.hue * 0.16 - 0.06 : 0.08 + traits.hue * 0.1, 0.75, 0.48, 0.9);
  const shell = hsl(0.1, 0.22, liquid ? 0.68 : 0.5);
  if (group.motion === Motion.Drift) {
    floatingRaft(builder, foliage(group.population, 5800), plume, clamp(traits.limbs, 0, 1), clamp(traits.segments, 0, 1));
    return { geometry: builder.build(), flex: { sway: 0.14, pulse: 0.03 } };
  }
  const tubes = 5 + Math.round(clamp(traits.limbs, 0, 1) * 6);
  const rings = 4 + Math.round(clamp(traits.segments, 0, 1) * 5);
  for (let t = 0; t < tubes; t++) {
    const angle = t * 2.4;
    const out = 0.05 + 0.055 * Math.sqrt(t);
    const tall = (t === 0 ? 0.82 : 0.4 + random() * 0.4) * (liquid ? 1 : 0.8);
    const lean = 0.05 + random() * 0.12;
    const x = Math.cos(angle) * out;
    const z = Math.sin(angle) * out;
    const wide = 0.026 + random() * 0.012;
    const path: Ring[] = [];
    for (let k = 0; k <= rings * 2; k++) {
      const d = k / (rings * 2);
      path.push({
        x: x + Math.cos(angle) * lean * d * d,
        y: d * tall,
        z: z + Math.sin(angle) * lean * d * d,
        rx: wide * (k % 2 ? 1.18 : 0.9) * (liquid ? 1 : 1.7 - d * 0.7),
      });
    }
    builder.tube(path, 6, (along) => shade(shell, 0.55 + along * 0.55));
    const top = path[path.length - 1];
    if (liquid) {
      builder.blob([top.x, tall + 0.07, top.z], [wide * 1.5, 0.09, wide * 1.5], (h) => shade(plume, 0.7 + h * 0.6), { wobble: 0.2 });
    } else {
      builder.blob([top.x, tall, top.z], [wide * 1.4, wide * 0.8, wide * 1.4], plume, { detail: 0 });
    }
  }
  return { geometry: builder.build(), flex: { sway: liquid ? 0.05 : 0 } };
}

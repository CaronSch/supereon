import { clamp, mix, type Random } from "../random";
import { isRadial, Motion, type Group } from "../sample";
import { blend, BodyBuilder, hsl, shade, type Ring, type Tint } from "./builder";
import type { Body } from "./body";

/** What the genes say about a body, in body lengths, before any vertices exist. */
interface Plan {
  segments: number;
  pairs: number;
  /** 0 for a gnat, 1 for an elephant. */
  bulk: number;
  /** Jaw and head strength, 0..1. */
  jaw: number;
  carnivore: boolean;
  gravity: number;
  hue: number;
  back: Tint;
  belly: Tint;
  accent: Tint;
  dark: Tint;
  pattern: "bands" | "saddle" | "plain";
}

const EYE_WHITE = hsl(0.12, 0.25, 0.9, 0.5);
const PUPIL = hsl(0.6, 0.3, 0.03);
const TOOTH = hsl(0.12, 0.35, 0.86);

export function buildAnimal(group: Group, random: Random, gravity: number): Body {
  const { traits } = group.population;
  const { hue } = traits;
  const back = hsl(hue, 0.3 + random() * 0.4, 0.28 + random() * 0.28);
  const plan: Plan = {
    segments: 1 + Math.round(clamp(traits.segments, 0, 1) * 7),
    pairs: Math.round(clamp(traits.limbs, 0, 1) * 8),
    bulk: clamp((traits.logMass + 9) / 13, 0, 1),
    jaw: clamp(traits.preyRatio / 4, 0, 1),
    carnivore: group.carnivore,
    gravity,
    hue,
    back,
    belly: hsl(hue + 0.04, 0.4, 0.74),
    accent: hsl(hue + (random() < 0.5 ? 0.42 : 0.1), 0.68, 0.52, 0.9),
    dark: shade(back, 0.35),
    pattern: random() < 0.45 ? "bands" : random() < 0.5 ? "saddle" : "plain",
  };
  const builder = new BodyBuilder(random);
  if (isRadial(traits.symmetry)) {
    if (group.motion === Motion.Walk) return radialWalker(builder, plan);
    return jelly(builder, plan, group.motion === Motion.Drift);
  }
  if (group.motion === Motion.Fly) return flier(builder, plan, random);
  if (group.motion === Motion.Swim) return swimmer(builder, plan, random);
  return walker(builder, plan, random);
}

/** Back colour above, belly below, with the species' pattern. */
function coat(plan: Plan, along: number, around: number): Tint {
  const up = Math.sin(around);
  if (up < -0.25) return plan.belly;
  const band = plan.segments > 1 ? Math.cos(along * plan.segments * Math.PI * 2) : Math.cos(along * 6 * Math.PI);
  if (plan.pattern === "bands" && band > 0.45) return plan.accent;
  if (plan.pattern === "saddle" && up > 0.6) return plan.accent;
  return up < 0.3 ? blend(plan.belly, plan.back, 0.75) : plan.back;
}

/** Thickness along a segmented trunk: a smooth outline pinched between segments. */
function trunk(plan: Plan, along: number): number {
  const outline = 0.5 + 0.5 * Math.sin(Math.PI * mix(0.1, 0.9, along));
  if (plan.segments === 1) return outline;
  const pinch = plan.segments > 3 ? 0.36 : 0.16;
  return outline * (1 - pinch * (0.5 + 0.5 * Math.cos(along * plan.segments * Math.PI * 2)));
}

function trunkRings(plan: Plan): number {
  return Math.max(9, plan.segments * 3 + 1);
}

function eyes(builder: BodyBuilder, x: number, y: number, z: number, r: number, nod = 0): void {
  for (const side of [-1, 1]) {
    const rig = { nod };
    builder.blob([side * x, y, z], [r, r, r], EYE_WHITE, { rig });
    builder.blob([side * (x + r * 0.55), y + r * 0.1, z + r * 0.5], [r * 0.62, r * 0.66, r * 0.62], PUPIL, {
      detail: 0,
      rig,
    });
  }
}

/** Skull, snout, lower jaw and teeth; the neck ends at (0, y, z). */
function head(builder: BodyBuilder, plan: Plan, y: number, z: number, size: number, nod: number): void {
  const wide = size * mix(0.4, 0.58, plan.jaw);
  const blunt = plan.carnivore ? mix(0.5, 0.75, plan.jaw) : 0.42;
  const length = size * (plan.carnivore ? 1.15 : 1.3);
  const rig = { nod };
  const skull: Ring[] = [
    { x: 0, y, z: z - size * 0.3, rx: wide * 0.75 },
    { x: 0, y: y + size * 0.08, z: z + size * 0.05, rx: wide, ry: wide * 0.95 },
    { x: 0, y: y + size * 0.02, z: z + length * 0.42, rx: wide * mix(0.6, 0.85, blunt), ry: wide * 0.62 },
    { x: 0, y: y - size * 0.03, z: z + length * 0.8, rx: wide * blunt, ry: wide * 0.36 },
  ];
  builder.tube(skull, 7, (along, around) => (along > 0.9 ? plan.dark : coat({ ...plan, pattern: "plain" }, 0, around)), rig);
  const jawDrop = size * mix(0.24, 0.42, plan.jaw);
  const jawWide = wide * mix(0.55, 0.95, plan.jaw);
  builder.tube(
    [
      { x: 0, y: y - jawDrop * 0.7, z: z + size * 0.02, rx: jawWide * 0.8, ry: size * mix(0.1, 0.2, plan.jaw) },
      { x: 0, y: y - jawDrop, z: z + length * 0.45, rx: jawWide * 0.85, ry: size * mix(0.08, 0.17, plan.jaw) },
      { x: 0, y: y - jawDrop * 0.85, z: z + length * 0.78, rx: jawWide * 0.5, ry: size * 0.07 },
    ],
    6,
    plan.carnivore ? shade(plan.back, 0.7) : plan.belly,
    rig,
  );
  if (plan.carnivore) {
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const tz = z + length * (0.42 + k * 0.15);
        const ty = y - size * 0.12;
        const long = size * mix(0.12, 0.24, plan.jaw) * (k === 1 ? 0.7 : 1);
        builder.tube(
          [
            { x: side * wide * (0.62 - k * 0.08), y: ty, z: tz, rx: size * 0.04 },
            { x: side * wide * (0.6 - k * 0.08), y: ty - long, z: tz, rx: size * 0.008 },
          ],
          4,
          TOOTH,
          rig,
        );
      }
    }
  }
  const eye = size * mix(0.24, 0.14, plan.bulk);
  if (plan.carnivore) eyes(builder, wide * 0.62, y + size * 0.36, z + size * 0.25, eye, nod);
  else eyes(builder, wide * 0.86, y + size * 0.2, z + size * 0.12, eye, nod);
}

function antennae(builder: BodyBuilder, plan: Plan, y: number, z: number, length: number, nod = 0): void {
  for (const side of [-1, 1]) {
    builder.tube(
      [
        { x: side * 0.03, y, z, rx: 0.008 },
        { x: side * 0.08, y: y + length * 0.6, z: z + length * 0.45, rx: 0.006 },
        { x: side * 0.13, y: y + length * 0.65, z: z + length, rx: 0.005 },
      ],
      4,
      plan.dark,
      { nod },
    );
    builder.blob([side * 0.13, y + length * 0.65, z + length], [0.016, 0.016, 0.016], plan.accent, { detail: 0, rig: { nod } });
  }
}

function headgear(builder: BodyBuilder, plan: Plan, random: Random, y: number, z: number, size: number, nod: number): void {
  const rig = { nod };
  const horned = !plan.carnivore && plan.bulk > 0.55 && random() < 0.6;
  for (const side of [-1, 1]) {
    if (horned) {
      builder.tube(
        [
          { x: side * size * 0.28, y: y + size * 0.36, z, rx: size * 0.1 },
          { x: side * size * 0.55, y: y + size * 0.75, z: z + size * 0.05, rx: size * 0.065 },
          { x: side * size * 0.5, y: y + size * 1.15, z: z + size * 0.3, rx: size * 0.015 },
        ],
        5,
        TOOTH,
        rig,
      );
    }
    const ear = size * (plan.carnivore ? 0.42 : horned ? 0.45 : 0.75);
    const base = y + size * 0.3;
    builder.strip(
      [
        [side * size * 0.2, base, z - size * 0.1],
        [side * size * 0.32, base + ear * 0.6, z - size * 0.12],
        [side * size * 0.42, base + ear, z - size * 0.15],
      ],
      [
        [side * size * 0.45, base - size * 0.08, z - size * 0.1],
        [side * size * 0.62, base + ear * 0.5, z - size * 0.05],
        [side * size * 0.44, base + ear, z - size * 0.15],
      ],
      (along) => blend(plan.back, plan.accent, along * 0.7),
      rig,
    );
  }
}

function walker(builder: BodyBuilder, plan: Plan, random: Random): Body {
  const { pairs, bulk } = plan;
  // Small bodies sprawl like insects; heavy ones need pillars under them, however many.
  const many = pairs >= 3 && bulk < 0.5;
  const stout = plan.gravity ** 0.25;
  const thick = mix(0.13, 0.2, bulk) * (many ? 0.8 : 1) * (plan.segments > 4 ? 0.8 : 1);
  const stand = pairs === 0 ? thick * 0.85 : many ? 0.2 : (pairs === 1 ? 0.5 : mix(0.36, 0.46, random())) / stout;
  const rise = pairs === 1 ? 0.12 : 0;
  const tail = -0.42;
  const front = 0.24;
  const spineY = (z: number) => stand + thick * 0.35 + rise * ((z - tail) / (front - tail) - 0.4);

  // Trunk.
  const count = trunkRings(plan);
  const rings: Ring[] = [];
  for (let k = 0; k < count; k++) {
    const along = k / (count - 1);
    const z = mix(tail, front, along);
    const r = thick * trunk(plan, along);
    rings.push({ x: 0, y: spineY(z), z, rx: r * (many ? 1.1 : 0.9), ry: r });
  }
  builder.tube(rings, 8, (along, around) => coat(plan, along, around));

  // Tail.
  const tailLength = pairs === 1 ? 0.5 : many ? 0.12 : mix(0.18, 0.5, random());
  const tailY = spineY(tail);
  const tailThick = thick * (pairs === 1 || pairs === 0 ? 0.52 : many ? 0.4 : mix(0.4, 0.2, bulk));
  builder.tube(
    [
      { x: 0, y: tailY, z: tail + 0.03, rx: tailThick },
      { x: 0, y: tailY - (pairs === 0 ? thick * 0.3 : 0.02), z: tail - tailLength * 0.5, rx: tailThick * 0.6 },
      { x: 0, y: pairs === 0 ? thick * 0.2 : tailY - tailLength * 0.25, z: tail - tailLength, rx: tailThick * 0.15 },
    ],
    6,
    (along) => (along > 0.8 ? plan.accent : shade(plan.back, 0.9)),
  );

  // Legs.
  const legThick = mix(0.026, 0.07, bulk) * (many ? 0.55 : pairs > 2 ? 1.7 / Math.sqrt(pairs) : 1) * stout;
  for (let p = 0; p < pairs; p++) {
    const at = pairs === 1 ? -0.06 : mix(0.16, -0.32, p / (pairs - 1));
    const splay = many ? mix(0.16, -0.16, p / (pairs - 1)) : 0;
    const hipY = spineY(at);
    const width = thick * (many ? 0.8 : 0.62);
    for (const side of [-1, 1]) {
      const phase = (side > 0 ? 0 : Math.PI) + p * (pairs > 2 ? 0.95 : Math.PI);
      const path: Ring[] = many
        ? [
            { x: side * width * 0.7, y: hipY, z: at, rx: legThick * 1.2 },
            { x: side * (width + 0.13), y: hipY + 0.11, z: at + splay * 0.5, rx: legThick },
            { x: side * (width + 0.21), y: stand * 0.4, z: at + splay * 0.85, rx: legThick * 0.8 },
            { x: side * (width + 0.25), y: 0, z: at + splay, rx: legThick * 0.35 },
          ]
        : [
            { x: side * width, y: hipY, z: at, rx: legThick * 1.6 },
            { x: side * width * 1.12, y: stand * 0.52, z: at + (p === 0 && pairs > 1 ? -0.02 : 0.05), rx: legThick },
            { x: side * width * 1.12, y: stand * 0.16, z: at - 0.03, rx: legThick * 0.72 },
            { x: side * width * 1.12, y: legThick * 0.4, z: at + 0.015, rx: legThick * 0.95, ry: legThick * 1.2 },
          ];
      const rigged = (along: number) => ({ swing: along ** 1.2, phase });
      builder.tube(path, many ? 4 : 6, (along) => (along > 0.6 ? plan.dark : shade(plan.back, 0.82)), rigged);
      if (!many) {
        const toe = legThick * 1.1;
        builder.blob([side * width * 1.12, toe * 0.5, at + toe * 0.9], [toe, toe * 0.55, toe * 1.4], plan.dark, {
          detail: 0,
          rig: { swing: 1, phase },
        });
      }
    }
  }

  // Neck and head.
  const neckY = spineY(front);
  const reach = many || pairs === 0 ? 0.04 : plan.carnivore ? mix(0.08, 0.18, random()) : mix(0.1, 0.42, random() ** 1.5);
  const size = mix(0.23, 0.17, bulk) * mix(0.9, 1.35, plan.jaw) * (many ? 0.8 : 1) * (reach > 0.3 ? 0.8 : 1);
  const headY = neckY + reach * 0.9 + (many ? 0 : 0.03);
  const headZ = front + 0.08 + reach * 0.4;
  const drop = Math.max(0, headY - size * 0.55);
  builder.tube(
    [
      { x: 0, y: neckY, z: front - 0.05, rx: thick * 0.62 },
      { x: 0, y: mix(neckY, headY, 0.5), z: mix(front, headZ, 0.55), rx: mix(thick * 0.5, size * 0.4, 0.6) },
      { x: 0, y: headY, z: headZ, rx: size * 0.36 },
    ],
    7,
    (_, around) => coat({ ...plan, pattern: "plain" }, 0, around),
    (along) => ({ nod: drop * along }),
  );
  head(builder, plan, headY, headZ, size, drop);
  if (many || pairs === 0) antennae(builder, plan, headY + size * 0.3, headZ + size * 0.3, 0.2, drop);
  else headgear(builder, plan, random, headY, headZ, size, drop);

  // Plates or spines along the back.
  if (random() < 0.45) {
    const plates = Math.max(4, plan.segments + 1);
    const tall = mix(0.06, 0.15, random());
    for (let k = 0; k < plates; k++) {
      const along = mix(0.12, 0.92, k / (plates - 1));
      const z = mix(tail, front, along);
      const y = spineY(z) + thick * trunk(plan, along) * 0.9;
      const h = tall * (0.6 + 0.8 * Math.sin(Math.PI * along));
      const lean = [0, y + h, z - h * 0.4] as [number, number, number];
      builder.strip([[0, y, z - h * 0.45], lean], [[0, y, z + h * 0.45], lean], (t) => blend(plan.back, plan.accent, 0.4 + 0.6 * t));
    }
  }
  return { geometry: builder.build(), flex: { bend: pairs === 0 ? 0.13 : many ? 0.012 : 0.02 } };
}

function swimmer(builder: BodyBuilder, plan: Plan, random: Random): Body {
  const eel = plan.segments > 5;
  const deep = eel ? 0.075 : mix(0.13, 0.21, random());
  const narrow = plan.pairs > 4 ? 1.15 : 0.6;
  const height = plan.pairs > 4 ? deep * 0.62 : deep;
  const tail = -0.34;
  const front = 0.42;
  const count = trunkRings(plan) + 2;
  const outline = (along: number) => {
    const body = Math.sin(Math.PI * along ** 0.62) ** 0.75;
    const pinch = plan.segments > 2 ? 0.16 * (0.5 + 0.5 * Math.cos(along * plan.segments * Math.PI * 2)) : 0;
    return Math.max(0.12, body) * (1 - pinch);
  };
  const rings: Ring[] = [];
  for (let k = 0; k < count; k++) {
    const along = k / (count - 1);
    // `outline` peaks near the head end because the path runs from tail to snout.
    const r = outline(mix(0.03, 0.93, 1 - along));
    const slim = Math.min(1, 0.25 + along * 1.6);
    rings.push({ x: 0, y: 0, z: mix(tail, front, along), rx: deep * narrow * r * slim, ry: height * r * slim });
  }
  builder.tube(rings, 8, (along, around) => coat(plan, along, around));

  const fin = (along: number) => blend(shade(plan.accent, 1.25), plan.accent, along);
  // Tail fin: two lobes, wider for faster hunters.
  const span = mix(0.12, 0.24, plan.jaw) * (eel ? 0.5 : 1);
  for (const side of [-1, 1]) {
    builder.strip(
      [
        [0, side * 0.01, tail + 0.05],
        [0, side * span * 0.6, tail - 0.12],
        [0, side * span * 1.15, tail - 0.24],
      ],
      [
        [0, 0, tail - 0.03],
        [0, side * span * 0.15, tail - 0.13],
        [0, side * span * 1.1, tail - 0.25],
      ],
      fin,
    );
  }
  // Dorsal fin or a ridge of small ones on long bodies.
  const ridges = eel ? plan.segments : 1;
  for (let k = 0; k < ridges; k++) {
    const z = eel ? mix(-0.25, 0.25, k / (ridges - 1)) : 0.02;
    const wide = eel ? 0.05 : 0.15;
    const top = height * (eel ? 0.6 : 0.85);
    const tall = eel ? 0.05 : mix(0.07, 0.15, random());
    builder.strip(
      [
        [0, top, z + wide],
        [0, top + tall * 0.75, z + wide * 0.15],
        [0, top + tall, z - wide * 0.7],
      ],
      [
        [0, top * 0.7, z - wide * 0.2],
        [0, top * 0.8, z - wide * 0.7],
        [0, top + tall * 0.9, z - wide],
      ],
      fin,
    );
  }
  // Paired fins; bodies with many limbs row with a fringe of them.
  const pairs = plan.pairs;
  for (let p = 0; p < pairs; p++) {
    const z = pairs === 1 ? 0.14 : mix(0.2, -0.22, p / (pairs - 1));
    const along = (z - tail) / (front - tail);
    const x = deep * narrow * outline(1 - along) * 0.8;
    const long = mix(0.2, 0.13, clamp(pairs / 8, 0, 1)) * (p === 0 || pairs > 4 ? 1 : 0.7);
    const chord = long * (pairs > 4 ? 0.42 : 0.6);
    for (const side of [-1, 1]) {
      builder.strip(
        [
          [side * x, -height * 0.25, z + chord * 0.4],
          [side * (x + long * 0.6), -height * 0.35, z],
          [side * (x + long), -height * 0.45, z - chord * 0.9],
        ],
        [
          [side * x, -height * 0.25, z - chord * 0.4],
          [side * (x + long * 0.5), -height * 0.35, z - chord * 0.8],
          [side * (x + long * 0.9), -height * 0.45, z - chord * 1.1],
        ],
        fin,
        (t) => ({ flap: long * t * 0.7, phase: -p * 0.8 }),
      );
    }
  }
  // Face.
  const eye = mix(0.045, 0.026, plan.bulk);
  const faceZ = front - 0.1;
  eyes(builder, deep * narrow * 0.72, height * 0.28, faceZ, eye);
  if (plan.carnivore) {
    const jaw = mix(0.05, 0.1, plan.jaw);
    builder.tube(
      [
        { x: 0, y: -height * 0.45, z: front - 0.18, rx: deep * narrow * 0.6, ry: jaw * 0.5 },
        { x: 0, y: -height * 0.5, z: front + 0.02, rx: deep * narrow * 0.35, ry: jaw * 0.35 },
      ],
      6,
      plan.belly,
    );
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const z = front - 0.07 + k * 0.035;
        const x = side * deep * narrow * (0.42 - k * 0.09);
        builder.tube(
          [
            { x, y: -height * 0.36, z, rx: 0.008 },
            { x, y: -height * 0.36 + jaw * 0.6, z, rx: 0.002 },
          ],
          4,
          TOOTH,
        );
      }
    }
  }
  if (plan.pairs > 4) antennae(builder, plan, height * 0.2, front - 0.04, 0.17);
  return { geometry: builder.build(), flex: { bend: eel ? 0.13 : 0.075, beat: 0.6 } };
}

function flier(builder: BodyBuilder, plan: Plan, random: Random): Body {
  const insect = plan.segments > 3;
  const thick = insect ? 0.075 : mix(0.1, 0.13, plan.bulk);
  const tail = insect ? -0.45 : -0.26;
  const front = 0.2;
  const count = trunkRings(plan);
  const rings: Ring[] = [];
  for (let k = 0; k < count; k++) {
    const along = k / (count - 1);
    const r = thick * trunk(plan, along) * (insect ? mix(0.55, 1.2, along) : 1);
    rings.push({ x: 0, y: 0, z: mix(tail, front, along), rx: r, ry: r });
  }
  builder.tube(rings, 7, (along, around) => coat(plan, along, around));

  const wings = clamp(plan.pairs, 1, insect ? 3 : 2);
  const membrane = insect ? hsl(plan.hue + 0.08, 0.35, 0.8, 0.5) : plan.back;
  const reach = (insect ? 0.62 : mix(0.75, 0.95, random())) * (plan.gravity > 1.5 ? 0.85 : 1);
  for (let w = 0; w < wings; w++) {
    const root = insect ? 0.13 - w * 0.13 : 0.12 - w * 0.24;
    const span = reach * (1 - w * 0.22);
    const chord = insect ? 0.13 : 0.24 * (1 - w * 0.2);
    const sweep = insect ? -0.05 + w * 0.1 : 0.2;
    const steps = 5;
    for (const side of [-1, 1]) {
      const lead: [number, number, number][] = [];
      const trail: [number, number, number][] = [];
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const x = side * (thick * 0.5 + t * span);
        const arch = insect ? 0 : Math.sin(Math.PI * t) * 0.05;
        const front = root + (insect ? 0.03 : 0.07 * Math.sin(Math.PI * t)) - sweep * t * t;
        const scallop = !insect && k % 2 === 1 ? 0.05 : 0;
        const width = insect ? chord * (0.35 + 0.9 * Math.sin(Math.PI * (0.12 + 0.8 * t))) : chord * (1 - t * t * 0.85) - scallop;
        lead.push([x, thick * 0.4 + arch, front]);
        trail.push([x, thick * 0.4 + arch * 0.6, front - width]);
      }
      builder.strip(
        lead,
        trail,
        (t) => (insect ? membrane : t > 0.75 ? plan.dark : t > 0.5 ? plan.accent : blend(membrane, plan.belly, 0.15)),
        (t) => ({ flap: t * span, phase: w * 0.9 }),
      );
    }
  }
  if (!insect) {
    // Tail fan.
    for (const side of [-1, 1]) {
      builder.strip(
        [
          [0, 0.01, tail + 0.06],
          [side * 0.05, 0.01, tail - 0.1],
          [side * 0.1, 0, tail - 0.2],
        ],
        [
          [0, 0.01, tail - 0.02],
          [0, 0.01, tail - 0.12],
          [0, 0, tail - 0.17],
        ],
        (t) => blend(plan.back, plan.accent, t),
      );
    }
  }
  // Tucked legs.
  for (let p = 0; p < clamp(plan.pairs - wings, insect ? 2 : 1, 3); p++) {
    for (const side of [-1, 1]) {
      const z = 0.08 - p * 0.09;
      builder.tube(
        [
          { x: side * thick * 0.4, y: -thick * 0.6, z, rx: 0.012 },
          { x: side * thick * 0.9, y: -thick * 1.1, z: z - 0.05, rx: 0.01 },
          { x: side * thick * 0.8, y: -thick * 1.4, z: z - 0.14, rx: 0.005 },
        ],
        4,
        plan.dark,
      );
    }
  }
  // Head with a beak that grows with the jaw gene.
  const size = mix(0.15, 0.11, plan.bulk) * mix(0.95, 1.2, plan.jaw);
  const headY = insect ? 0.01 : 0.06;
  const headZ = front + 0.09;
  builder.tube(
    [
      { x: 0, y: 0, z: front - 0.04, rx: thick * 0.6 },
      { x: 0, y: headY, z: headZ, rx: size * 0.5 },
    ],
    7,
    (_, around) => coat({ ...plan, pattern: "plain" }, 0, around),
  );
  builder.blob([0, headY + 0.01, headZ + size * 0.2], [size * 0.55, size * 0.55, size * 0.62], (h) => (h < 0.35 ? plan.belly : plan.back));
  const beak = size * mix(0.7, 1.4, plan.carnivore ? plan.jaw : random());
  builder.tube(
    [
      { x: 0, y: headY, z: headZ + size * 0.62, rx: size * mix(0.2, 0.34, plan.jaw) },
      { x: 0, y: headY - (plan.carnivore ? size * 0.12 : 0), z: headZ + size * 0.62 + beak, rx: size * 0.03 },
    ],
    5,
    insect ? plan.dark : hsl(0.09, 0.8, 0.5),
  );
  eyes(builder, size * 0.42, headY + size * 0.18, headZ + size * 0.42, size * (insect ? 0.32 : 0.2));
  if (insect) antennae(builder, plan, headY + size * 0.4, headZ + size * 0.4, 0.13);
  return { geometry: builder.build(), flex: { bend: insect ? 0.015 : 0, beat: insect ? 0.75 : 0.62 } };
}

/** A domed body on a ring of legs, with eyes all round. */
function radialWalker(builder: BodyBuilder, plan: Plan): Body {
  const arms = 3 + Math.round(plan.pairs * 0.7);
  const stand = 0.2;
  const tiers = Math.min(plan.segments, 4);
  for (let t = 0; t < tiers; t++) {
    const r = 0.27 * (1 - t * 0.2);
    builder.blob([0, stand + t * 0.13, 0], [r, 0.15, r], (h) => (h < 0.4 ? plan.belly : h > 0.8 ? plan.accent : t % 2 ? plan.accent : plan.back));
  }
  const top = stand + (tiers - 1) * 0.13 + 0.13;
  for (let a = 0; a < arms; a++) {
    const angle = (a / arms) * Math.PI * 2;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const at = (r: number, y: number, rx: number): Ring => ({ x: c * r, y, z: s * r, rx });
    const leg = mix(0.03, 0.06, plan.bulk);
    builder.tube(
      [at(0.18, stand, leg * 1.4), at(0.36, stand + 0.1, leg), at(0.48, 0.09, leg * 0.7), at(0.52, 0, leg * 0.35)],
      5,
      (along) => (along > 0.6 ? plan.dark : along > 0.3 ? plan.accent : plan.back),
      (along) => ({ swing: along, phase: a * Math.PI * (arms % 2 ? 0.8 : 1) }),
    );
    const between = angle + Math.PI / arms;
    const ex = Math.cos(between) * 0.24;
    const ez = Math.sin(between) * 0.24;
    builder.blob([ex, stand + 0.07, ez], [0.045, 0.045, 0.045], EYE_WHITE, { detail: 0 });
    builder.blob([ex * 1.12, stand + 0.075, ez * 1.12], [0.03, 0.03, 0.03], PUPIL, { detail: 0 });
  }
  builder.tube([{ x: 0, y: top - 0.03, z: 0, rx: 0.03 }, { x: 0, y: top + 0.12, z: 0, rx: 0.012 }], 5, plan.dark);
  builder.blob([0, top + 0.14, 0], [0.04, 0.04, 0.04], plan.accent, { detail: 0 });
  return { geometry: builder.build(), flex: {} };
}

/** A pulsing bell with trailing tentacles; in the air it is a gas bag. */
function jelly(builder: BodyBuilder, plan: Plan, floats: boolean): Body {
  const bell = floats ? 0.34 : 0.3;
  const ribs = 10;
  const skirt = [
    { x: 0, y: 0, z: 0, rx: bell * 0.72 },
    { x: 0, y: 0.03, z: 0, rx: bell },
    { x: 0, y: 0.15, z: 0, rx: bell * 0.95 },
    { x: 0, y: 0.27, z: 0, rx: bell * 0.7 },
    { x: 0, y: 0.35, z: 0, rx: bell * 0.25 },
  ];
  const pale = hsl(plan.hue, 0.6, 0.72, 0.35);
  builder.tube(skirt, ribs, (along, around) => {
    const rib = Math.round((around / (Math.PI * 2)) * ribs) % 2 === 0;
    if (along < 0.3) return plan.accent;
    return rib ? pale : blend(pale, plan.back, 0.7);
  });
  const tentacles = 4 + plan.pairs;
  const long = mix(0.35, 0.75, plan.segments / 8);
  for (let t = 0; t < tentacles; t++) {
    const angle = (t / tentacles) * Math.PI * 2;
    const x = Math.cos(angle) * bell * 0.78;
    const z = Math.sin(angle) * bell * 0.78;
    const rings: Ring[] = [];
    for (let k = 0; k <= 5; k++) {
      const d = k / 5;
      rings.push({ x: x * (1 - d * 0.25), y: 0.03 - d * long, z: z * (1 - d * 0.25), rx: 0.017 * (1 - d * 0.75) });
    }
    builder.tube(rings, 4, (along) => blend(plan.back, plan.accent, along));
  }
  // Frilly mouth arms.
  for (let t = 0; t < 4; t++) {
    const angle = (t / 4) * Math.PI * 2 + 0.4;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const inner: [number, number, number][] = [];
    const outer: [number, number, number][] = [];
    for (let k = 0; k <= 4; k++) {
      const y = 0.05 - k * long * 0.16;
      const wide = 0.07 + (k % 2) * 0.05 - k * 0.012;
      inner.push([c * 0.03, y, s * 0.03]);
      outer.push([c * (0.03 + wide), y, s * (0.03 + wide)]);
    }
    builder.strip(inner, outer, pale);
  }
  return { geometry: builder.build(), flex: { pulse: 0.16, sway: 0.16 } };
}

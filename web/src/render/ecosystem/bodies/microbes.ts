import { Energy } from "../../../sim/protocol";
import { clamp, mix, type Random } from "../random";
import type { Group } from "../sample";
import type { Body } from "./body";
import { blend, BodyBuilder, hsl, shade, type Ring, type Tint } from "./builder";

/** A microbe under magnification. Bodies are one unit long along z, like the animals. */
export function buildMicrobe(group: Group, random: Random): Body {
  const { energy, traits } = group.population;
  const builder = new BodyBuilder(random);
  const hue = clamp(traits.hue, 0, 1);
  const links = 1 + Math.round(clamp(traits.segments, 0, 1) * 7);
  const limbs = Math.round(clamp(traits.limbs, 0, 1) * 8);
  const radial = traits.symmetry < 0.45;
  if (energy === Energy.Prey) {
    const body = hsl(hue, 0.42, 0.6, 0.35);
    const core = hsl(hue + 0.45, 0.6, 0.45, 0.9);
    if (radial) amoeba(builder, random, body, core, 4 + limbs);
    else ciliate(builder, body, core, 6 + limbs * 2);
    return { geometry: builder.build(), flex: radial ? { pulse: 0.13 } : { bend: 0.03 } };
  }
  if (energy === Energy.Chemical) {
    const body = hsl(0.05 + hue * 0.14, 0.62, 0.54, 0.45);
    if (radial) cocci(builder, random, body, 3 + links);
    else rod(builder, body, hsl(hue + 0.5, 0.5, 0.6, 0.6), limbs, links);
    return { geometry: builder.build(), flex: { bend: radial ? 0 : 0.035 } };
  }
  const body =
    energy === Energy.OxygenicLight
      ? hsl(0.3 + (hue - 0.5) * 0.3, 0.58, 0.4, 0.4)
      : hsl(0.86 + (hue - 0.5) * 0.2, 0.52, 0.48, 0.45);
  if (radial) starDiatom(builder, body, 5 + limbs);
  else filament(builder, body, links + 3);
  return { geometry: builder.build(), flex: { bend: radial ? 0 : 0.09 } };
}

function rod(builder: BodyBuilder, body: Tint, band: Tint, flagella: number, bands: number): void {
  const rings: Ring[] = [];
  const count = 12;
  for (let k = 0; k <= count; k++) {
    const t = k / count;
    const cap = Math.sqrt(Math.max(0.05, 1 - (2 * t - 1) ** 6));
    rings.push({ x: 0, y: 0, z: mix(-0.3, 0.42, t), rx: 0.15 * cap });
  }
  builder.tube(rings, 9, (along) => (Math.cos(along * bands * Math.PI * 2) > 0.7 ? band : body));
  whips(builder, shade(body, 0.8), clamp(flagella, 1, 5), -0.3, 0.75);
}

/** Flagella trailing from the back end. */
function whips(builder: BodyBuilder, tint: Tint, count: number, z: number, long: number): void {
  for (let f = 0; f < count; f++) {
    const angle = (f / count) * Math.PI * 2;
    const spread = count === 1 ? 0 : 0.07;
    const rings: Ring[] = [];
    for (let k = 0; k <= 9; k++) {
      const t = k / 9;
      const out = spread * (1 + t * 1.4);
      const wave = 0.05 * Math.min(1, t * 3);
      rings.push({
        x: Math.cos(angle) * out + Math.cos(t * 12 + f) * wave,
        y: Math.sin(angle) * out + Math.sin(t * 12 + f) * wave,
        z: z - t * long,
        rx: 0.014 * (1 - t * 0.6),
      });
    }
    builder.tube(rings, 4, tint);
  }
}

function cocci(builder: BodyBuilder, random: Random, body: Tint, cells: number): void {
  for (let c = 0; c < cells; c++) {
    // Points on a sphere, evenly spread along a spiral.
    const y = 1 - (2 * (c + 0.5)) / cells;
    const ring = Math.sqrt(1 - y * y);
    const angle = c * 2.4;
    const r = 0.17 + random() * 0.05;
    const own = shade(body, 0.85 + random() * 0.35);
    builder.blob([Math.cos(angle) * ring * 0.21, y * 0.21, Math.sin(angle) * ring * 0.21], [r, r, r], (h) => shade(own, 0.7 + h * 0.5));
  }
}

function filament(builder: BodyBuilder, body: Tint, cells: number): void {
  const long = Math.min(1.5, 0.18 * cells);
  const r = long / cells / 1.7;
  for (let c = 0; c < cells; c++) {
    // One in five is a fat storage cell, as in real cyanobacteria.
    const special = c % 5 === 2;
    const z = mix(-long / 2, long / 2, cells === 1 ? 0.5 : c / (cells - 1));
    const wide = special ? r * 1.35 : r;
    builder.blob([Math.sin(c * 0.6) * 0.04, 0, z], [wide, wide, r * 1.05], special ? shade(body, 1.7) : body);
  }
}

function starDiatom(builder: BodyBuilder, body: Tint, arms: number): void {
  const glass = blend(body, [0.9, 0.95, 0.8, body[3]], 0.45);
  builder.tube(
    [
      { x: 0, y: -0.06, z: 0, rx: 0.2 },
      { x: 0, y: 0, z: 0, rx: 0.25 },
      { x: 0, y: 0.06, z: 0, rx: 0.2 },
    ],
    arms * 2,
    (along, around) => (Math.sin(around * arms) > 0.2 || along === 0.5 ? glass : body),
  );
  for (let a = 0; a < arms; a++) {
    const angle = (a / arms) * Math.PI * 2;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    builder.tube(
      [
        { x: c * 0.2, y: 0, z: s * 0.2, rx: 0.05 },
        { x: c * 0.38, y: 0, z: s * 0.38, rx: 0.03 },
        { x: c * 0.56, y: 0, z: s * 0.56, rx: 0.012 },
      ],
      5,
      (along) => blend(body, glass, along),
    );
  }
}

function ciliate(builder: BodyBuilder, body: Tint, core: Tint, cilia: number): void {
  const rings: Ring[] = [];
  const count = 9;
  const radius = (t: number) => 0.2 * Math.sin(Math.PI * mix(0.12, 0.9, t)) ** 0.7;
  for (let k = 0; k <= count; k++) {
    const t = k / count;
    rings.push({ x: Math.sin(t * 3) * 0.02, y: 0, z: mix(-0.45, 0.45, t), rx: radius(t), ry: radius(t) * 0.72 });
  }
  builder.tube(rings, 9, (along, around) => {
    // The mouth groove.
    if (Math.cos(around) > 0.6 && along > 0.45 && along < 0.85) return shade(core, 0.6);
    return Math.sin(around) < -0.3 ? shade(body, 0.75) : body;
  });
  builder.blob([0, 0.1, -0.05], [0.08, 0.07, 0.11], core);
  builder.blob([-0.05, 0.1, 0.2], [0.05, 0.05, 0.05], shade(core, 1.4), { detail: 0 });
  const hair = blend(body, [1, 1, 1, body[3]], 0.35);
  for (let c = 0; c < cilia; c++) {
    const t = (c + 0.5) / cilia;
    const z = mix(-0.42, 0.42, t);
    const r = radius(t);
    for (const side of [-1, 1]) {
      builder.strip(
        [
          [side * r * 0.9, 0, z + 0.014],
          [side * (r + 0.12), 0, z - 0.02],
        ],
        [
          [side * r * 0.9, 0, z - 0.014],
          [side * (r + 0.12), 0, z - 0.03],
        ],
        hair,
        (along) => ({ flap: along * 0.12, phase: -c * 0.9 }),
      );
    }
  }
}

function amoeba(builder: BodyBuilder, random: Random, body: Tint, core: Tint, lobes: number): void {
  builder.blob([0, 0, 0], [0.24, 0.15, 0.24], (h) => shade(body, 0.7 + h * 0.5), { wobble: 0.2 });
  for (let l = 0; l < lobes; l++) {
    const angle = (l / lobes) * Math.PI * 2 + random() * 0.5;
    const reach = 0.32 + random() * 0.22;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const y = (random() - 0.5) * 0.12;
    builder.tube(
      [
        { x: c * 0.12, y: 0, z: s * 0.12, rx: 0.11 },
        { x: c * reach * 0.65, y: y * 0.6, z: s * reach * 0.65, rx: 0.075 },
        { x: c * reach, y, z: s * reach, rx: 0.045 },
      ],
      6,
      (along) => blend(body, shade(body, 1.35), along),
    );
  }
  builder.blob([0.04, 0.11, 0.02], [0.09, 0.07, 0.09], core);
}

import { Color, Vector3 } from "three/webgpu";
import { Biome, type CellDetail, type Metrics, type WorldInfo } from "../../sim/protocol";
import { clamp, mix, seedFrom, smoothstep } from "./random";
import type { Sample } from "./sample";

/** Light, sky and water of one cell. Colours are linear. */
export interface Ambience {
  /** Unit vector towards the star, never below the horizon so there is always some shape to see. */
  sun: Vector3;
  sunColour: Color;
  sunIntensity: number;
  skyLight: Color;
  bounceLight: Color;
  fillIntensity: number;
  zenith: Color;
  horizon: Color;
  /** Colour of the glow around the star, or along the horizon where it never rises. */
  glowColour: Color;
  fogDensity: number;
  /** 0 in full daylight, 1 on a permanently dark side or in the deep. */
  darkness: number;
  clouds: number;
  /** Apparent size of the star, 1 for the Sun. */
  starSize: number;
  caustics: number;
}

export function createAmbience(cell: CellDetail, sample: Sample, world: WorldInfo, metrics: Metrics): Ambience {
  const { preset } = world;
  const white = new Color(1, 1, 1);
  const star = starColour(preset.starTemperature).lerp(white, 0.35);
  const red = clamp((5200 - preset.starTemperature) / 2400, 0, 1);
  // Eyes adapt: Titan gets a hundredth of our sunlight and still has a day.
  const day = cell.light > 0 ? clamp(1 + 0.3 * Math.log10(cell.light / 0.8), 0, 1) : 0;
  const sun = sunDirection(cell, world);

  // Methane-rich air is hazy and orange, as on the early Earth and Titan.
  const methane = smoothstep(-3.6, -1.6, Math.log10(Math.max(metrics.gases[2].bar, 1e-9)));
  const haze = hasHydrocarbonSeas(world) ? 0.9 : methane;
  const night = new Color(0.012, 0.022, 0.055);
  const zenith = new Color().setHSL(0.6, 0.62, 0.42).lerp(new Color().setHSL(0.03, 0.35, 0.34), red * 0.55);
  zenith.lerp(new Color().setHSL(0.075, 0.62, 0.36), haze * 0.75);
  const horizon = zenith.clone().lerp(new Color(0.76, 0.86, 0.95).lerp(new Color().setHSL(0.09, 0.6, 0.55), haze).multiply(star), 0.55);
  zenith.multiply(star).multiplyScalar(day).add(night);
  horizon.multiplyScalar(day).add(night.clone().multiplyScalar(2.1));

  const wet = clamp(cell.precipitation / 2, 0, 1);
  const ambience: Ambience = {
    sun,
    sunColour: star.clone(),
    sunIntensity: 3 * day,
    skyLight: horizon.clone().lerp(zenith, 0.4),
    bounceLight: new Color(0.3, 0.25, 0.19).multiplyScalar(day),
    fillIntensity: mix(2.1, 1.35, day),
    zenith,
    horizon,
    glowColour: star.clone().lerp(new Color(1, 0.55, 0.25), 0.25 + red * 0.4),
    fogDensity: mix(0.0026, 0.0052, wet) + haze * 0.0018,
    darkness: 1 - smoothstep(0.05, 0.6, day),
    clouds: smoothstep(0.1, 1.8, cell.precipitation),
    starSize: preset.tidallyLocked ? 3.2 : 1,
    caustics: 0,
  };
  if (day < 0.35) {
    // Starlight and airglow: dim, but the scene stays readable.
    const dim = 1 - day / 0.35;
    ambience.sunColour.lerp(new Color(0.55, 0.7, 1), dim);
    ambience.sunIntensity += 0.75 * dim;
    ambience.skyLight.add(new Color(0.07, 0.11, 0.2).multiplyScalar(dim));
    ambience.bounceLight.add(new Color(0.03, 0.045, 0.07).multiplyScalar(dim));
  }
  if (sample.liquid || sample.magnified) submerge(ambience, cell, sample, world, day);
  return ambience;
}

/** Nothing but light hydrocarbons is liquid this far below the freezing point of water. */
export function hasHydrocarbonSeas(world: WorldInfo): boolean {
  return world.preset.solvent.freezeK < 150;
}

function submerge(ambience: Ambience, cell: CellDetail, sample: Sample, world: WorldInfo, day: number): void {
  const deep = !sample.magnified && cell.biome === Biome.DeepLiquid;
  // Hydrocarbon seas are amber; water and ammonia-water are blue-green.
  const amber = hasHydrocarbonSeas(world);
  const hue = amber ? 0.085 : sample.magnified ? 0.47 : deep ? 0.585 : 0.53;
  const lit = mix(0.12, 1, day);
  const water = new Color().setHSL(hue, sample.magnified ? 0.42 : 0.68, sample.magnified ? 0.42 : deep ? 0.27 : 0.4);
  ambience.horizon.copy(water).multiplyScalar(lit);
  ambience.zenith.copy(water).lerp(new Color(0.75, 0.95, 0.95), 0.5).multiplyScalar(lit * (deep ? 0.75 : 1.1));
  ambience.sunColour.lerp(new Color(0.6, 0.92, 1), amber ? 0 : 0.5);
  ambience.sunIntensity *= deep ? 0.45 : 0.9;
  ambience.skyLight.copy(ambience.zenith).lerp(new Color(1, 1, 1).multiplyScalar(lit), 0.25);
  ambience.bounceLight.copy(water).multiplyScalar(lit * 0.8);
  ambience.fillIntensity = deep ? 1.6 : 1.9;
  ambience.fogDensity = sample.magnified ? 0.0068 : deep ? 0.0078 : 0.0066;
  ambience.darkness = Math.max(ambience.darkness, deep ? 0.6 : 0, sample.magnified ? 0.12 : 0);
  ambience.caustics = day * (cell.biome === Biome.FrozenLiquid ? 0.2 : deep ? 0.12 : sample.magnified ? 0.35 : 0.6);
  ambience.clouds = 0;
}

/** A locked world's star stands still in the sky; elsewhere show mid-morning. */
function sunDirection(cell: CellDetail, world: WorldInfo): Vector3 {
  const azimuth = (seedFrom(cell.cell, 3) % 360) * (Math.PI / 180);
  const elevation = world.preset.tidallyLocked
    ? Math.asin(clamp(world.positions[cell.cell * 3], -1, 1))
    : mix(0.35, 0.95, Math.cos((cell.latitude * Math.PI) / 180));
  // Behind the dark side's horizon the brightest light is the sky itself, from above.
  const height = elevation > 0.12 ? elevation : 0.9;
  return new Vector3(Math.cos(azimuth) * Math.cos(height), Math.sin(height), Math.sin(azimuth) * Math.cos(height));
}

/** Blackbody colour, after Tanner Helland's fit. */
function starColour(kelvin: number): Color {
  const t = clamp(kelvin, 1500, 15000) / 100;
  const r = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332;
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  return new Color().setRGB(clamp(r, 0, 255) / 255, clamp(g, 0, 255) / 255, clamp(b, 0, 255) / 255, "srgb");
}

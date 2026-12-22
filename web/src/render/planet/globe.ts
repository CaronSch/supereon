import { DataTexture, Mesh, MeshBasicNodeMaterial, NoColorSpace, SRGBColorSpace, type Data3DTexture } from "three/webgpu";
import {
  Fn,
  abs,
  acos,
  attribute,
  cameraPosition,
  clamp,
  dot,
  exp,
  float,
  fract,
  fwidth,
  int,
  ivec2,
  length,
  max,
  min,
  mix,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  reflect,
  select,
  smoothstep,
  texture3D,
  textureLoad,
  varying,
  vec3,
} from "three/tsl";
import type { Node } from "three/webgpu";
import type { WorldInfo } from "../../sim/protocol";
import { buildCells } from "./mesh";
import { fade, type Uniforms } from "./uniforms";

/** Cells per row of the data textures. */
const ROW = 128;

type Float = Node<"float">;
type Vec3 = Node<"vec3">;

export interface Globe {
  mesh: Mesh;
  /** Four bytes per cell; call the matching upload after changing them. */
  colours: Uint8Array;
  surface: Uint8Array;
  uploadColours(): void;
  uploadSurface(): void;
  dispose(): void;
}

function cellTexture(cellCount: number, colorSpace: typeof SRGBColorSpace | typeof NoColorSpace) {
  const rows = Math.ceil(cellCount / ROW);
  const data = new Uint8Array(ROW * rows * 4).fill(255);
  const texture = new DataTexture(data, ROW, rows);
  texture.colorSpace = colorSpace;
  texture.needsUpdate = true;
  return { data, texture };
}

export function createGlobe(world: WorldInfo, noise: Data3DTexture, u: Uniforms): Globe {
  const colours = cellTexture(world.cellCount, SRGBColorSpace);
  const surface = cellTexture(world.cellCount, NoColorSpace);
  const material = new MeshBasicNodeMaterial();
  material.colorNode = globeColour(colours.texture, surface.texture, noise, u);
  const mesh = new Mesh(buildCells(world), material);
  mesh.frustumCulled = false;
  return {
    mesh,
    colours: colours.data,
    surface: surface.data,
    uploadColours() {
      colours.texture.needsUpdate = true;
    },
    uploadSurface() {
      surface.texture.needsUpdate = true;
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
      colours.texture.dispose();
      surface.texture.dispose();
    },
  };
}

function globeColour(colours: DataTexture, surface: DataTexture, noise: Data3DTexture, u: Uniforms): Vec3 {
  return Fn(() => {
    const trio = varying(attribute("cells", "vec3"));
    const w = varying(attribute("weights", "vec3")).toVar();
    const slope = normalize(varying(attribute("normal", "vec3")));
    const ground = varying(positionLocal);
    const up = normalize(ground).toVar();
    const view = normalize(cameraPosition.sub(positionWorld)).toVar();

    const lookUp = (map: DataTexture, cell: Float) => {
      const i = int(cell.add(0.5));
      return textureLoad(map, ivec2(i.mod(ROW), i.div(ROW)));
    };

    // Which cell this is, and the distance to its border in pixels.
    const nearest = max(w.x, max(w.y, w.z)).toVar();
    const farthest = min(w.x, min(w.y, w.z)).toVar();
    const second = float(1).sub(nearest).sub(farthest);
    const pick = (weight: Float, of: Vec3) =>
      select(w.x.equal(weight), of.x, select(w.y.equal(weight), of.y, of.z));
    const cell = pick(nearest, trio).toVar();
    const edge = nearest.sub(second).toVar();
    const pixel = max(fwidth(w.x), max(fwidth(w.y), fwidth(w.z))).mul(1.6).toVar();
    const edgePixels = edge.div(pixel).toVar();

    // Colours of neighbouring cells meet along a ragged line. The raggedness of a cell depends only on
    // its index and the place, so it is the same on both sides of every triangle.
    const natural = float(1).sub(u.data).toVar();
    const coarse = texture3D(noise, up.mul(2.3), 0).toVar();
    const fine = texture3D(noise, up.mul(9.7), 0).toVar();
    const finest = texture3D(noise, up.mul(41), 0).toVar();
    const ragged = coarse.xyz.sub(0.5).mul(1.2).add(fine.xyz.sub(0.5).mul(3)).add(finest.xyz.sub(0.5).mul(u.near.mul(1.6)));
    const wobble = (id: Float) => dot(ragged, fract(vec3(0.7549, 0.5698, 0.4301).mul(id.add(1))).sub(0.5));
    const shifted = w.mul(vec3(wobble(trio.x), wobble(trio.y), wobble(trio.z)).mul(natural).add(1)).toVar();
    const share = pow(
      max(shifted, 0.0001).div(max(shifted.x, max(shifted.y, shifted.z))),
      vec3(mix(5, 24, u.data)),
    ).toVar();
    share.divAssign(share.x.add(share.y).add(share.z));

    const surfaces = [lookUp(surface, trio.x), lookUp(surface, trio.y), lookUp(surface, trio.z)] as const;
    const paints = [
      lookUp(colours, trio.x).rgb.toVar(),
      lookUp(colours, trio.y).rgb.toVar(),
      lookUp(colours, trio.z).rgb.toVar(),
    ] as const;
    const wetCells = vec3(surfaces[0].r, surfaces[1].r, surfaces[2].r).toVar();
    const wet = wetCells.mul(share).toVar();
    const dry = share.sub(wet).toVar();
    const blend = (by: Vec3) => paints[0].mul(by.x).add(paints[1].mul(by.y)).add(paints[2].mul(by.z));
    const wetness = wet.x.add(wet.y).add(wet.z).toVar();
    const dryness = float(1).sub(wetness);
    const shore = fwidth(wetness).mul(0.75).add(0.02).toVar();
    // Sea and land never mix into mud: each side keeps its own average and the coast is a sharp line.
    const sea = blend(wet).div(max(wetness, 0.001));
    const land = blend(dry).div(max(dryness, 0.001));
    const water = smoothstep(float(0.5).sub(shore), float(0.5).add(shore), wetness).toVar();
    const ice = dot(vec3(surfaces[0].g, surfaces[1].g, surfaces[2].g), share).toVar();
    const coastal = smoothstep(0.1, 0.5, wetness).mul(float(1).sub(water));

    // Texture that follows no cell: rock and vegetation mottling, currents and shelves in the sea.
    const mottle = coarse.a.mul(0.5).add(fine.a.mul(0.7)).add(mix(0.27, finest.a.mul(0.6), u.near)).sub(0.83).toVar();
    const landTone = land.mul(mottle.mul(mix(0.75, 0.25, ice)).add(1)).mul(coastal.mul(0.12).add(1));
    const seaTone = sea.mul(mottle.mul(0.7).add(1)).mul(fade(0.5, 0.98, wetness).mul(0.55).add(1));
    const albedo = mix(landTone, seaTone, water).toVar();

    // Natural light.
    const bump = coarse.xyz.sub(0.5).mul(0.35).add(fine.xyz.sub(0.5).mul(0.7)).add(finest.xyz.sub(0.5).mul(u.near.mul(0.8)));
    // Lowlands are smooth, mountains rugged.
    const rugged = mix(0.45, 1.15, smoothstep(0.001, 0.016, length(ground).sub(1)));
    const rough = bump.mul(rugged).mul(mix(1, 0.5, ice));
    const landNormal = normalize(slope.sub(rough));
    const drift = u.time.mul(0.004);
    const waves = texture3D(noise, up.mul(17).add(drift), 0).xyz.add(texture3D(noise, up.mul(23).sub(drift), 0).yzx).sub(1);
    const seaNormal = normalize(up.add(waves.mul(0.045)));
    const normal = normalize(mix(landNormal, seaNormal, water)).toVar();

    const height = dot(up, u.sun).toVar();
    const day = smoothstep(-0.1, 0.22, height).toVar();
    const dusk = exp(height.sub(0.03).div(0.11).pow2().negate());
    const sunlight = mix(vec3(1), vec3(1.25, 0.72, 0.42), dusk.mul(0.75)).mul(u.sunColour);
    const direct = max(dot(normal, u.sun).mul(0.92).add(0.08), 0).mul(day).mul(1.35);
    const ambient = mix(vec3(0.085, 0.1, 0.15).mul(u.near.mul(0.9).add(1)), u.airColour.mul(0.1).add(0.1), day);
    const lit = albedo.mul(sunlight.mul(direct).add(ambient)).toVar();
    const facing = max(dot(up, view), 0).toVar();
    const bounce = reflect(view.negate(), seaNormal);
    const toSun = max(dot(bounce, u.sun), 0);
    const glint = pow(toSun, 220).mul(mix(0.8, 0.3, u.near)).add(pow(toSun, 28).mul(0.12)).mul(day).mul(water);
    const sheen = pow(float(1).sub(facing), 4).mul(0.35).mul(day).mul(water);
    lit.addAssign(sunlight.mul(glint).add(u.airColour.mul(sheen)));

    // Air thickens towards the limb.
    const haze = pow(float(1).sub(facing), 2.6).toVar();
    const airlight = mix(vec3(1), vec3(1.7, 0.85, 0.5), dusk.mul(0.6)).mul(u.airColour).mul(smoothstep(-0.2, 0.35, height));
    lit.assign(mix(lit, airlight, haze.mul(smoothstep(-0.25, 0.2, height)).mul(0.85)));

    // Even light for data: the colour as it is, with a hint of relief, limb and terminator.
    const relief = dot(slope.sub(up), u.keyLight).mul(float(1).sub(water)).mul(1.1);
    const even = blend(share)
      .mul(relief.add(1))
      .mul(mix(0.8, 1, smoothstep(-0.15, 0.15, height)))
      .mul(mix(0.72, 1, smoothstep(0, 0.45, facing)))
      .toVar();
    const wetNearest = pick(nearest, wetCells);
    const wetSecond = dot(wetCells, vec3(1)).sub(wetNearest).sub(pick(farthest, wetCells));
    const coastline = abs(wetNearest.sub(wetSecond)).mul(fade(0.4, 1.5, edgePixels));
    even.mulAssign(coastline.mul(0.6).oneMinus());

    const colour = mix(lit, even, u.data).toVar();

    // Impact: glowing site, shock ring, then a veil of dust that spreads and thins out.
    const { at, age, reach, dust, site } = u.impact;
    const angle = acos(clamp(dot(up, at), -1, 1)).toVar();
    const spread = float(1).sub(exp(age.mul(-0.9)));
    const front = angle.sub(reach.mul(spread)).toVar();
    const ringWidth = site.mul(0.12).add(0.006).add(reach.mul(0.008)).toVar();
    // Sharp at the front, fading behind it.
    const ring = select(
      front.greaterThan(0),
      exp(front.div(ringWidth).pow2().negate()),
      exp(front.div(ringWidth)).mul(0.65).add(exp(front.div(ringWidth.mul(6))).mul(0.35)),
    ).mul(exp(age.mul(-0.9)));
    const scorch = exp(angle.div(site).pow2().negate()).mul(exp(age.mul(-0.45)));
    const cloudEdge = reach.mul(1.1).mul(float(1).sub(exp(age.mul(-0.55)))).add(0.001);
    const swirl = coarse.a.mul(0.8).add(fine.a.mul(0.6)).sub(0.65);
    const veil = fade(0.35, 1.05, angle.div(cloudEdge).add(swirl.mul(0.9)))
      .mul(dust)
      .mul(smoothstep(0.1, 1.2, age))
      .mul(exp(age.mul(-0.22)))
      .toVar();
    const dustColour = vec3(0.3, 0.235, 0.18).mul(mix(day.mul(0.85).add(0.15), 0.9, u.data)).mul(swirl.mul(0.8).add(1));
    colour.assign(mix(colour, dustColour, clamp(veil, 0, 0.95)));
    colour.addAssign(vec3(1, 0.6, 0.28).mul(ring.mul(1.4)));
    colour.addAssign(vec3(1.6, 0.5, 0.12).mul(scorch));

    // Cell borders in the region view, then the hovered and the selected cell.
    const border = fade(0.5, 1.5, edgePixels).mul(u.near).mul(0.32);
    colour.mulAssign(border.oneMinus());
    const hover = abs(cell.sub(u.hovered)).lessThan(0.5);
    const chosen = abs(cell.sub(u.selected)).lessThan(0.5);
    const hoverLine = fade(1.6, 2.6, edgePixels).mul(0.75);
    colour.assign(select(hover, mix(colour.mul(1.08), vec3(1), hoverLine), colour));
    const chosenGlow = mix(colour, vec3(1, 0.78, 0.3), fade(0, 0.5, edge).mul(0.3));
    const chosenRim = mix(chosenGlow, vec3(0.02), fade(4.5, 6, edgePixels).mul(0.7));
    colour.assign(select(chosen, mix(chosenRim, vec3(1, 0.93, 0.7), fade(2.6, 3.6, edgePixels)), colour));
    return colour;
  })();
}

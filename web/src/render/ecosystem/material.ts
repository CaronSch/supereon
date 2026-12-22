import {
  Color,
  InterpolationSamplingMode,
  InterpolationSamplingType,
  MeshLambertNodeMaterial,
  Vector4,
  type Node,
  type Object3D,
} from "three/webgpu";
import {
  attribute,
  cos,
  float,
  Fn,
  mx_noise_float,
  normalView,
  positionGeometry,
  positionLocal,
  positionViewDirection,
  positionWorld,
  referenceAttribute,
  sin,
  uniform,
  varying,
  vec3,
  vec4,
} from "three/tsl";
import { STRIDE } from "./swarm";
import type { Flex } from "./bodies/body";

/** Values the whole scene shares; the shaders read them every frame. */
export function createSceneUniforms() {
  return {
    /** Seconds since the view opened. */
    clock: uniform(0),
    /** How visible glowing body parts are: 0 in daylight, 1 in the dark. */
    glow: uniform(0),
    /** Strength of the rippling light under a sunlit surface. */
    caustics: uniform(0),
    starlight: uniform(new Color(1, 1, 1)),
    /** Soft light edge that makes magnified cells look translucent. */
    rim: uniform(0),
  };
}

export type SceneUniforms = ReturnType<typeof createSceneUniforms>;

/** Per-mesh values the shared creature material reads from `userData`. */
export interface CreatureLook {
  flex: Vector4;
  /** 1 while the species is picked. */
  highlight: number;
}

export function lookOf(flex: Flex): CreatureLook {
  return { flex: new Vector4(flex.bend ?? 0, flex.pulse ?? 0, flex.sway ?? 0, flex.beat ?? 0), highlight: 0 };
}

function look(object: Object3D | null): CreatureLook {
  return object!.userData as CreatureLook;
}

/** Light bent by the waves above, 0..1. */
export const causticLight = Fn(([clock]: [SceneUniforms["clock"]]) => {
  const p = positionWorld.xz.mul(0.16);
  const wave = mx_noise_float(vec3(p.x, p.y, clock.mul(0.35)));
  const other = mx_noise_float(vec3(p.y.mul(1.7), p.x.mul(1.7), clock.mul(0.45).add(7)));
  return wave.add(other.mul(0.6)).abs().oneMinus().max(0).pow(7);
});

/**
 * One material for every creature, plant and rock. The vertex shader poses the body: legs swing,
 * wings beat, bodies bend, stems sway, all from the per-instance pose and the per-vertex rig.
 */
export function createCreatureMaterial(scene: SceneUniforms): MeshLambertNodeMaterial {
  const material = new MeshLambertNodeMaterial({ flatShading: true });
  const tint = attribute<"vec4">("tint", "vec4");
  const flex = uniform(new Vector4()).onObjectUpdate(({ object }) => look(object).flex);
  const highlight = uniform(0).onObjectUpdate(({ object }) => look(object).highlight);

  material.positionNode = Fn(() => {
    const rig = attribute<"vec4">("rig", "vec4");
    const pose = attribute<"vec4">("pose", "vec4");
    const p = positionGeometry.toVar();
    const beat = pose.x.add(rig.z).toVar();
    const strength = pose.y;

    // Legs: the foot moves back on the ground and forward through the air.
    p.z.addAssign(rig.x.mul(STRIDE).mul(strength).mul(cos(beat)));
    p.y.addAssign(rig.x.mul(0.11).mul(strength).mul(sin(beat).negate().max(0)));

    // Wings and fins turn about their hinge; the tip lags behind.
    const angle = flex.w.mul(strength).mul(sin(beat.sub(rig.y.mul(1.6)))).toVar();
    p.y.addAssign(rig.y.mul(sin(angle)));
    p.x.subAssign(p.x.sign().mul(rig.y).mul(cos(angle).oneMinus()));

    // Head down to feed.
    p.y.subAssign(rig.w.mul(pose.z));
    p.z.addAssign(rig.w.mul(pose.z).mul(0.3));

    // A wave from head to tail, stronger towards the tail.
    const reach = float(0.45).sub(p.z).mul(0.9).add(0.15);
    p.x.addAssign(flex.x.mul(strength).mul(reach).mul(sin(pose.x.add(p.z.mul(5.5)))));

    // Bell pulse.
    p.xz.mulAssign(flex.y.mul(sin(pose.x.add(p.y.mul(4)))).add(1));

    // Stems and tentacles sway more the further they are from the origin.
    const wind = scene.clock.mul(1.3).add(pose.x);
    const lean = flex.z.mul(p.y.abs().min(1.2).pow(1.5));
    p.x.addAssign(lean.mul(sin(wind.add(p.y.mul(2.6)))));
    p.z.addAssign(lean.mul(cos(wind.mul(0.77).add(p.y.mul(2.1)))));

    // The instance transform must come after the pose, so it is applied here and not by three.js.
    const instance = referenceAttribute("instanceMatrix", "mat4") as unknown as Node<"mat4">;
    return instance.mul(vec4(p, 1)).xyz;
  })();

  // Creatures are placed in world space. Without centroid sampling, faces seen edge-on look up the
  // shadow map far off the body and leave dark dots along its outline.
  material.receivedShadowPositionNode = varying(positionLocal).setInterpolation(
    InterpolationSamplingType.PERSPECTIVE,
    InterpolationSamplingMode.CENTROID,
  );

  const shade = attribute<"vec4">("pose", "vec4").w;
  const facing = normalView.dot(positionViewDirection).abs();
  const edge = facing.oneMinus().pow(2);
  const base = tint.rgb.mul(shade.mul(0.3).add(0.85));
  material.colorNode = base.mul(causticLight(scene.clock).mul(scene.caustics).mul(1.3).add(1));
  const pulse = sin(scene.clock.mul(3)).mul(0.2).add(0.8);
  material.emissiveNode = tint.rgb
    .mul(tint.a)
    .mul(scene.glow)
    .add(tint.rgb.mul(edge).mul(scene.rim))
    .add(vec3(1, 0.86, 0.45).mul(edge.mul(0.75).add(0.07)).mul(highlight).mul(pulse));
  return material;
}

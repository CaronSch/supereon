import { Color, Vector3 } from "three/webgpu";
import type { Node } from "three/webgpu";
import { smoothstep, uniform } from "three/tsl";

/** Values shared by the shaders of the globe, its atmosphere and the overlays on top. */
export function createUniforms() {
  return {
    time: uniform(0),
    /** Unit vector towards the star. */
    sun: uniform(new Vector3(1, 0, 0)),
    sunColour: uniform(new Color(1, 1, 1)),
    airColour: uniform(new Color(0.3, 0.55, 1)),
    /** Unit vector from which relief is lit on data overlays: over the viewer's left shoulder. */
    keyLight: uniform(new Vector3(0, 1, 0)),
    /** 0: natural light and coastlines. 1: flat, even colours for reading data. */
    data: uniform(0),
    /** 0 from far away, 1 in the region view. */
    near: uniform(0),
    hovered: uniform(-1),
    selected: uniform(-1),
    impact: {
      /** Unit vector to the impact point. */
      at: uniform(new Vector3(0, 1, 0)),
      /** Seconds since the impact. */
      age: uniform(1e3),
      /** Angle in radians the shock ring travels. */
      reach: uniform(0),
      /** Peak opacity of the dust veil. */
      dust: uniform(0),
      /** Radius in radians of the glowing impact site. */
      site: uniform(0.01),
    },
  };
}

export type Uniforms = ReturnType<typeof createUniforms>;

/** 1 below `from`, 0 above `to`. WGSL does not allow smoothstep with its edges swapped. */
export const fade = (from: number, to: number, x: Node<"float">): Node<"float"> => smoothstep(from, to, x).oneMinus();

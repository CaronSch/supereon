import { AdditiveBlending, Mesh, MeshBasicNodeMaterial, PlaneGeometry, type PerspectiveCamera, type Vector3 } from "three/webgpu";
import { exp, length, max, uniform, uv, vec3 } from "three/tsl";
import { fade, type Uniforms } from "./uniforms";

export interface Impact {
  mesh: Mesh;
  start(at: Vector3, diameterKm: number): void;
  update(seconds: number, camera: PerspectiveCamera): void;
  dispose(): void;
}

/** The flash of an asteroid. The globe's own shader draws the shock ring and the dust. */
export function createImpact(u: Uniforms): Impact {
  const brightness = uniform(0);
  const material = new MeshBasicNodeMaterial();
  const r = length(uv().sub(0.5)).mul(2);
  const core = exp(r.mul(r).mul(-90)).mul(4);
  const halo = exp(r.mul(-7)).mul(fade(0.6, 1, r));
  material.colorNode = max(vec3(1, 0.93, 0.8).mul(core).add(vec3(1, 0.62, 0.3).mul(halo)), 0).mul(brightness);
  material.blending = AdditiveBlending;
  material.transparent = true;
  material.depthTest = false;
  material.depthWrite = false;
  const mesh = new Mesh(new PlaneGeometry(1, 1), material);
  mesh.renderOrder = 4;
  mesh.scale.setScalar(0);
  const { at, age, reach, dust, site } = u.impact;

  return {
    mesh,
    start(point, diameterKm) {
      at.value.copy(point);
      age.value = 0;
      site.value = 0.01 + 0.004 * diameterKm ** 0.8;
      reach.value = Math.min(0.12 * diameterKm ** 0.9, Math.PI);
      dust.value = Math.min(0.3 * diameterKm ** 0.35, 0.93);
    },
    update(seconds, camera) {
      age.value += seconds;
      if (age.value > 3) {
        mesh.scale.setScalar(0);
        return;
      }
      mesh.position.copy(at.value).multiplyScalar(1.01);
      mesh.quaternion.copy(camera.quaternion);
      mesh.scale.setScalar(site.value * (9 + 9 * Math.min(age.value * 4, 1)));
      // Below the horizon the globe hides the flash.
      const above = (at.value.dot(camera.position) - 1) * 6 + 1;
      brightness.value = Math.exp(-2.2 * age.value) * Math.min(Math.max(above, 0), 1);
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}

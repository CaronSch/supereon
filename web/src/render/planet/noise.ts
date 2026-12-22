import { Data3DTexture, LinearFilter, RepeatWrapping } from "three/webgpu";

const SIZE = 64;

/** Tileable 3D fractal noise: value in alpha, its gradient in rgb (0.5 is flat). */
export function createNoise(): Data3DTexture {
  const value = new Float32Array(SIZE ** 3);
  let amplitude = 0.5;
  for (const lattice of [8, 16, 32]) {
    addValueNoise(value, lattice, amplitude);
    amplitude *= 0.5;
  }
  const data = new Uint8ClampedArray(SIZE ** 3 * 4);
  const at = (x: number, y: number, z: number) =>
    value[(((z + SIZE) % SIZE) * SIZE + ((y + SIZE) % SIZE)) * SIZE + ((x + SIZE) % SIZE)];
  let out = 0;
  for (let z = 0; z < SIZE; z++) {
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        data[out++] = 127.5 + 480 * (at(x + 1, y, z) - at(x - 1, y, z));
        data[out++] = 127.5 + 480 * (at(x, y + 1, z) - at(x, y - 1, z));
        data[out++] = 127.5 + 480 * (at(x, y, z + 1) - at(x, y, z - 1));
        data[out++] = 255 * at(x, y, z);
      }
    }
  }
  const texture = new Data3DTexture(data, SIZE, SIZE, SIZE);
  texture.wrapS = texture.wrapT = texture.wrapR = RepeatWrapping;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function addValueNoise(out: Float32Array, lattice: number, amplitude: number) {
  const cell = SIZE / lattice;
  const random = (x: number, y: number, z: number) => {
    let h = Math.imul(x % lattice, 374761393) ^ Math.imul(y % lattice, 668265263) ^ Math.imul(z % lattice, 2147483647 - lattice);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = Math.imul(h ^ (h >>> 16), 0x5bd1e995);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  };
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const ease = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  let i = 0;
  for (let z = 0; z < SIZE; z++) {
    const [lz, tz] = [Math.floor(z / cell), ease((z % cell) / cell)];
    for (let y = 0; y < SIZE; y++) {
      const [ly, ty] = [Math.floor(y / cell), ease((y % cell) / cell)];
      for (let x = 0; x < SIZE; x++) {
        const [lx, tx] = [Math.floor(x / cell), ease((x % cell) / cell)];
        const near = lerp(
          lerp(random(lx, ly, lz), random(lx + 1, ly, lz), tx),
          lerp(random(lx, ly + 1, lz), random(lx + 1, ly + 1, lz), tx),
          ty,
        );
        const far = lerp(
          lerp(random(lx, ly, lz + 1), random(lx + 1, ly, lz + 1), tx),
          lerp(random(lx, ly + 1, lz + 1), random(lx + 1, ly + 1, lz + 1), tx),
          ty,
        );
        out[i++] += amplitude * lerp(near, far, tz);
      }
    }
  }
}

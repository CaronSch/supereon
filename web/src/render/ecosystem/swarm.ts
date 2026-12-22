import { PATCH_RADIUS, PLANT_RADIUS, type Habitat } from "./habitat";
import { clamp, createRandom, mix, type Random } from "./random";
import { Form, Motion, type Group } from "./sample";

export const STEP_SECONDS = 1 / 60;
/** Half a stride in body lengths; the leg swing in the creature shader uses the same number. */
export const STRIDE = 0.17;

enum State {
  Roam,
  Feed,
  Hunt,
  Flee,
}

/** Each creature looks around once every this many steps; it moves on all of them. */
const THINK_EVERY = 6;
const HASH_CELL = 12;
const HASH_HALF = 20;
const HASH_SIDE = HASH_HALF * 2;
const NOBODY = -1;

/** Where the drawing code wants the creatures of one group. */
export interface InstanceTarget {
  /** Column-major 4x4 matrices. */
  matrices: Float32Array;
  /** Per creature: gait phase, gait strength, head-down amount, shade. */
  poses: Float32Array;
}

/**
 * Moves the creatures: herds, grazing, hunting and fleeing. State lives in flat arrays and a step
 * allocates nothing. Purely visual; nothing here feeds back into the simulation.
 */
export class Swarm {
  readonly count: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly z: Float32Array;
  /** Body length or height, including how far it has grown back. */
  readonly scale: Float32Array;
  readonly group: Uint8Array;
  readonly start: number[] = [];
  /** Called where a hunter caught its prey. */
  onCatch: (x: number, y: number, z: number, group: number) => void = () => {};

  private readonly lastX: Float32Array;
  private readonly lastY: Float32Array;
  private readonly lastZ: Float32Array;
  private readonly fullScale: Float32Array;
  private readonly grown: Float32Array;
  private readonly headingX: Float32Array;
  private readonly headingZ: Float32Array;
  private readonly pitch: Float32Array;
  private readonly roll: Float32Array;
  private readonly speed: Float32Array;
  private readonly climb: Float32Array;
  private readonly wantX: Float32Array;
  private readonly wantZ: Float32Array;
  private readonly wantY: Float32Array;
  private readonly wantSpeed: Float32Array;
  private readonly wanderX: Float32Array;
  private readonly wanderZ: Float32Array;
  /** Preferred place in the water column or height above the ground, 0..1. */
  private readonly level: Float32Array;
  private readonly phase: Float32Array;
  private readonly gait: Float32Array;
  private readonly nod: Float32Array;
  private readonly shade: Float32Array;
  private readonly state: Uint8Array;
  private readonly timer: Float32Array;
  private readonly hunger: Float32Array;
  private readonly target: Int32Array;

  private readonly cruise: Float32Array;
  private readonly sight: Float32Array;
  private readonly motion: Uint8Array;
  private readonly eats: Uint8Array;
  /** Where each group lives: the whole patch, or the pond. */
  private readonly homes: { x: number; z: number; radius: number; ceiling: number; wet: boolean }[];
  /** Set when a group's instances changed since they were last written. */
  private readonly moved: Uint8Array;

  private readonly hashHead = new Int32Array(HASH_SIDE * HASH_SIDE);
  private readonly hashNext: Int32Array;
  private readonly random: Random;
  private ticks = 0;

  constructor(
    private readonly groups: Group[],
    private readonly habitat: Habitat,
    seed: number,
  ) {
    this.random = createRandom(seed);
    let count = 0;
    for (const group of groups) {
      this.start.push(count);
      count += group.count;
    }
    this.count = count;
    const floats = () => new Float32Array(count);
    this.x = floats();
    this.y = floats();
    this.z = floats();
    this.scale = floats();
    this.lastX = floats();
    this.lastY = floats();
    this.lastZ = floats();
    this.fullScale = floats();
    this.grown = floats().fill(1);
    this.headingX = floats();
    this.headingZ = floats();
    this.pitch = floats();
    this.roll = floats();
    this.speed = floats();
    this.climb = floats();
    this.wantX = floats();
    this.wantZ = floats();
    this.wantY = floats();
    this.wantSpeed = floats();
    this.wanderX = floats();
    this.wanderZ = floats();
    this.level = floats();
    this.phase = floats();
    this.gait = floats();
    this.nod = floats();
    this.shade = floats();
    this.timer = floats();
    this.hunger = floats();
    this.group = new Uint8Array(count);
    this.state = new Uint8Array(count);
    this.target = new Int32Array(count).fill(NOBODY);
    this.hashNext = new Int32Array(count);

    this.cruise = new Float32Array(groups.length);
    this.sight = new Float32Array(groups.length);
    this.motion = new Uint8Array(groups.length);
    this.moved = new Uint8Array(groups.length).fill(1);
    this.eats = new Uint8Array(groups.length * groups.length);
    const { pond, ceiling, liquid } = habitat;
    this.homes = groups.map((group) =>
      group.inPond && pond
        ? { x: pond.x, z: pond.z, radius: pond.radius * 0.74, ceiling: pond.level, wet: true }
        : { x: 0, z: 0, radius: PATCH_RADIUS, ceiling, wet: liquid },
    );
    groups.forEach((group, g) => {
      this.motion[g] = group.motion;
      this.cruise[g] = cruiseSpeed(group);
      this.sight[g] = clamp(7 + group.size * 2.2, 9, 24);
      for (const food of group.eats) this.eats[g * groups.length + food] = 1;
      if (group.motion === Motion.Rooted) this.plant(group, g);
      else this.release(group, g);
    });
    this.rebuildHash();
  }

  step(): void {
    this.rebuildHash();
    const turn = this.ticks % THINK_EVERY;
    for (let i = 0; i < this.count; i++) {
      const g = this.group[i];
      if (this.grown[i] < 1) {
        const rooted = this.motion[g] === Motion.Rooted;
        this.grown[i] = Math.min(1, this.grown[i] + STEP_SECONDS * (rooted ? 0.04 : 0.8));
        this.scale[i] = this.fullScale[i] * this.grown[i];
        this.moved[g] = 1;
      }
      if (this.motion[g] === Motion.Rooted) continue;
      if (i % THINK_EVERY === turn) this.think(i, g);
      this.move(i, g);
    }
    this.ticks++;
  }

  /** Writes one group's instances, `alpha` of the way from the last step to this one. */
  write(g: number, out: InstanceTarget, alpha: number): boolean {
    const rooted = this.motion[g] === Motion.Rooted;
    if (rooted && !this.moved[g]) return false;
    this.moved[g] = 0;
    const { matrices, poses } = out;
    const first = this.start[g];
    const end = first + this.groups[g].count;
    for (let i = first, m = 0, p = 0; i < end; i++, m += 16, p += 4) {
      const s = this.scale[i];
      const hx = this.headingX[i];
      const hz = this.headingZ[i];
      const sinPitch = this.pitch[i];
      const cosPitch = Math.sqrt(1 - sinPitch * sinPitch);
      const sinRoll = this.roll[i];
      const cosRoll = Math.sqrt(1 - sinRoll * sinRoll);
      // Right-hand and up vectors before the roll.
      const ux = -sinPitch * hx;
      const uz = -sinPitch * hz;
      matrices[m] = (hz * cosRoll + ux * sinRoll) * s;
      matrices[m + 1] = cosPitch * sinRoll * s;
      matrices[m + 2] = (-hx * cosRoll + uz * sinRoll) * s;
      matrices[m + 4] = (ux * cosRoll - hz * sinRoll) * s;
      matrices[m + 5] = cosPitch * cosRoll * s;
      matrices[m + 6] = (uz * cosRoll + hx * sinRoll) * s;
      matrices[m + 8] = hx * cosPitch * s;
      matrices[m + 9] = sinPitch * s;
      matrices[m + 10] = hz * cosPitch * s;
      matrices[m + 12] = mix(this.lastX[i], this.x[i], alpha);
      matrices[m + 13] = mix(this.lastY[i], this.y[i], alpha);
      matrices[m + 14] = mix(this.lastZ[i], this.z[i], alpha);
      matrices[m + 15] = 1;
      poses[p] = this.phase[i];
      poses[p + 1] = this.gait[i];
      poses[p + 2] = this.nod[i];
      poses[p + 3] = this.shade[i];
    }
    return true;
  }

  /** Decides where a creature wants to go. */
  private think(i: number, g: number): void {
    const motion = this.motion[g];
    const state = this.state[i];
    const px = this.x[i];
    const py = this.y[i];
    const pz = this.z[i];
    const size = this.scale[i];
    const sight = this.sight[g];
    const groupCount = this.groups.length;
    const hungry = this.hunger[i] <= 0 && state === State.Roam && motion !== Motion.Drift;
    const apart = size * 1.45;

    let friends = 0;
    let alignX = 0;
    let alignZ = 0;
    let middleX = 0;
    let middleY = 0;
    let middleZ = 0;
    let pushX = 0;
    let pushZ = 0;
    let food = NOBODY;
    let foodDistance = sight * sight * (hungry ? 4 : 1);
    let threat = NOBODY;
    let threatDistance = sight * sight * 0.5;

    const reach = Math.ceil((hungry ? sight * 1.5 : sight) / HASH_CELL);
    const column = hashCoordinate(px);
    const row = hashCoordinate(pz);
    const firstColumn = Math.max(0, column - reach);
    const lastColumn = Math.min(HASH_SIDE - 1, column + reach);
    const lastRow = Math.min(HASH_SIDE - 1, row + reach);
    for (let r = Math.max(0, row - reach); r <= lastRow; r++) {
      for (let c = firstColumn; c <= lastColumn; c++) {
        for (let j = this.hashHead[r * HASH_SIDE + c]; j !== NOBODY; j = this.hashNext[j]) {
          if (j === i) continue;
          const dx = this.x[j] - px;
          const dy = this.y[j] - py;
          const dz = this.z[j] - pz;
          const flat = dx * dx + dz * dz;
          const distance = flat + dy * dy * 0.4;
          const other = this.group[j];
          let elbow: number;
          if (other === g) {
            if (distance > sight * sight) continue;
            friends++;
            alignX += this.headingX[j];
            alignZ += this.headingZ[j];
            middleX += dx;
            middleY += dy;
            middleZ += dz;
            elbow = apart;
          } else {
            if (hungry && distance < foodDistance && this.eats[g * groupCount + other] && this.grown[j] > 0.8) {
              food = j;
              foodDistance = distance;
            }
            if (distance < threatDistance && this.state[j] === State.Hunt && this.eats[other * groupCount + g]) {
              threat = j;
              threatDistance = distance;
            }
            elbow = size * 0.5 + this.scale[j] * (this.motion[other] === Motion.Rooted ? 0.1 : 0.5);
          }
          if (distance < elbow * elbow) {
            const push = 1 - Math.sqrt(distance) / elbow;
            const length = Math.sqrt(flat) + 0.01;
            pushX -= (dx / length) * push;
            pushZ -= (dz / length) * push;
          }
        }
      }
    }

    // Beyond the edge of the patch a growing pull leads back in.
    const home = this.homes[g];
    const fromX = (px - home.x) / home.radius;
    const fromZ = (pz - home.z) / home.radius;
    const outside = Math.max(0, Math.hypot(fromX, fromZ) - 0.82);
    let homeX = -fromX * outside * 14;
    let homeZ = -fromZ * outside * 14;
    const { pond } = this.habitat;
    if (pond && motion === Motion.Walk && !home.wet && this.habitat.onPond(px, pz, 5)) {
      homeX += ((px - pond.x) / pond.radius) * 6;
      homeZ += ((pz - pond.z) / pond.radius) * 6;
    }
    const cruise = this.cruise[g];
    if (threat !== NOBODY && motion !== Motion.Drift) {
      this.state[i] = State.Flee;
      this.timer[i] = 1.3;
      const gap = Math.sqrt(threatDistance) + 0.01;
      const awayX = (px - this.x[threat]) / gap;
      const awayZ = (pz - this.z[threat]) / gap;
      this.steer(i, awayX + pushX * 0.4 + homeX, awayZ + pushZ * 0.4 + homeZ, cruise * 2.3);
      return;
    }
    if (food !== NOBODY) {
      this.state[i] = State.Hunt;
      this.target[i] = food;
      this.timer[i] = 9;
      return;
    }
    if (state !== State.Roam) return;

    // Now and then a grazer that found no plant feeds on the mats under its feet.
    if (this.hunger[i] <= -4) {
      this.hunger[i] = 6 + 16 * this.random();
      if (motion === Motion.Walk) {
        this.feed(i, 1.5 + 3 * this.random());
        return;
      }
    }

    let wx = this.wanderX[i] + (this.random() - 0.5) * 0.7;
    let wz = this.wanderZ[i] + (this.random() - 0.5) * 0.7;
    const wander = Math.hypot(wx, wz) + 1e-3;
    wx /= wander;
    wz /= wander;
    this.wanderX[i] = wx;
    this.wanderZ[i] = wz;
    const flocking = motion === Motion.Drift ? 0.2 : 1;
    if (friends > 0) {
      wx += (alignX / friends) * 1.1 * flocking + (middleX / friends / sight) * 1.4 * flocking;
      wz += (alignZ / friends) * 1.1 * flocking + (middleZ / friends / sight) * 1.4 * flocking;
    }
    wx += pushX * 2.4 + homeX;
    wz += pushZ * 2.4 + homeZ;
    this.steer(i, wx, wz, cruise * (0.75 + 0.5 * this.shade[i]));

    if (motion === Motion.Walk) return;
    this.level[i] = clamp(this.level[i] + (this.random() - 0.5) * 0.05, 0, 1);
    const own = this.heightAt(px, pz, size, g, this.level[i]);
    this.wantY[i] = friends > 0 ? mix(own, py + middleY / friends, 0.5) : own;
  }

  /** A height between floor and ceiling where the group lives; `level` runs from 0 to 1. */
  private heightAt(x: number, z: number, size: number, g: number, level: number): number {
    const { ceiling, wet } = this.homes[g];
    const floor = wet ? this.habitat.ground(x, z) + size * 0.8 : this.habitat.surface(x, z) + size * 0.8 + 5;
    const top = ceiling - size * (this.motion[g] === Motion.Drift ? 0.6 : 0.3);
    return top > floor ? mix(floor, top, level) : (floor + top) / 2;
  }

  private steer(i: number, dx: number, dz: number, speed: number): void {
    const length = Math.hypot(dx, dz) + 1e-3;
    this.wantX[i] = dx / length;
    this.wantZ[i] = dz / length;
    this.wantSpeed[i] = speed;
  }

  private feed(i: number, seconds: number): void {
    this.state[i] = State.Feed;
    this.timer[i] = seconds;
    this.wantSpeed[i] = 0;
  }

  private move(i: number, g: number): void {
    const dt = STEP_SECONDS;
    const motion = this.motion[g];
    const cruise = this.cruise[g];
    const size = this.scale[i];
    this.hunger[i] -= dt;
    this.timer[i] -= dt;
    if (this.state[i] === State.Hunt) this.chase(i, g);
    else if (this.state[i] !== State.Roam && this.timer[i] <= 0) this.state[i] = State.Roam;
    const state = this.state[i];

    const urgent = state === State.Hunt || state === State.Flee;
    this.speed[i] += (this.wantSpeed[i] - this.speed[i]) * (urgent ? 5 : 2) * dt;
    const speed = this.speed[i];

    // Turn towards the wanted heading; bank into the turn.
    const agility = (urgent ? 7 : 2.6) * dt;
    const side = this.headingZ[i] * this.wantX[i] - this.headingX[i] * this.wantZ[i];
    let hx = this.headingX[i] + this.wantX[i] * agility;
    let hz = this.headingZ[i] + this.wantZ[i] * agility;
    const length = Math.hypot(hx, hz) + 1e-6;
    hx /= length;
    hz /= length;
    this.headingX[i] = hx;
    this.headingZ[i] = hz;

    this.lastX[i] = this.x[i];
    this.lastY[i] = this.y[i];
    this.lastZ[i] = this.z[i];
    // Jellies push themselves along with every pulse.
    const push = motion === Motion.Drift ? 0.5 + 0.7 * Math.max(0, Math.sin(this.phase[i])) : 1;
    const x = this.x[i] + hx * speed * push * dt;
    const z = this.z[i] + hz * speed * push * dt;
    this.x[i] = x;
    this.z[i] = z;
    const { ceiling, wet } = this.homes[g];
    const ground = this.footing(x, z, size, wet);

    let nod = 0;
    if (motion === Motion.Walk) {
      const ahead = size * 0.35;
      const slope =
        (this.footing(x + hx * ahead, z + hz * ahead, size, wet) - this.footing(x - hx * ahead, z - hz * ahead, size, wet)) /
        (2 * ahead);
      this.y[i] = ground;
      this.pitch[i] += (clamp(slope, -0.6, 0.6) - this.pitch[i]) * 8 * dt;
      if (state === State.Feed) nod = 0.85 + 0.15 * Math.sin(this.phase[i] * 2);
    } else {
      const wanted = state === State.Feed ? ground + size * 0.4 : this.wantY[i];
      const climb = clamp((wanted - this.y[i]) * 0.9, -0.55 * speed - 0.4, 0.45 * speed + 0.4);
      this.climb[i] += (climb - this.climb[i]) * 3 * dt;
      const lowest = ground + size * (motion === Motion.Drift ? 0.7 : 0.35);
      this.y[i] = Math.min(Math.max(this.y[i] + this.climb[i] * push * dt, lowest), Math.max(ceiling - size * 0.15, ground));
      if (motion !== Motion.Drift) {
        const pitch = clamp(this.climb[i] / (speed + 1), -0.6, 0.6);
        this.pitch[i] += (pitch - this.pitch[i]) * 4 * dt;
        this.roll[i] += (clamp(-side * 0.7, -0.6, 0.6) * (motion === Motion.Fly ? 1 : 0.5) - this.roll[i]) * 4 * dt;
      }
    }
    this.nod[i] += (nod - this.nod[i]) * 5 * dt;

    const pace = speed / cruise;
    switch (motion) {
      case Motion.Walk:
        this.gait[i] = Math.min(pace, 1.6);
        this.phase[i] += (cruise / (STRIDE * size)) * Math.max(1, pace / 1.6) * (state === State.Feed ? 0.5 : 1) * dt;
        break;
      case Motion.Fly:
        // Beats while climbing or hurrying, glides in between.
        this.gait[i] = clamp(0.5 + this.climb[i] * 0.3 + (pace - 1) * 0.4 + 0.3 * Math.sin(this.phase[i] * 0.07), 0.15, 1.1);
        this.phase[i] += 13 * size ** -0.45 * (0.7 + 0.4 * this.gait[i]) * dt;
        break;
      case Motion.Swim:
        this.gait[i] = clamp(0.35 + 0.5 * pace, 0.3, 1.5);
        this.phase[i] += 7 * size ** -0.4 * (0.45 + 0.6 * pace) * dt;
        break;
      default:
        this.gait[i] = 1;
        this.phase[i] += 2.6 * size ** -0.35 * dt;
    }
  }

  /** The ground, except that land animals that wander into the pond swim across it. */
  private footing(x: number, z: number, size: number, wet: boolean): number {
    const ground = this.habitat.ground(x, z);
    return wet ? ground : Math.max(ground, this.habitat.surface(x, z) - size * 0.25);
  }

  /** Follows the meal in sight and eats it on contact. */
  private chase(i: number, g: number): void {
    const j = this.target[i];
    if (this.timer[i] <= 0 || this.grown[j] < 0.5) {
      this.state[i] = State.Roam;
      this.hunger[i] = 3 + 5 * this.random();
      return;
    }
    const other = this.group[j];
    const rooted = this.motion[other] === Motion.Rooted;
    const dx = this.x[j] - this.x[i];
    const dy = this.y[j] - this.y[i];
    const dz = this.z[j] - this.z[i];
    // Ground hunters cannot reach a flier that keeps its height, so height counts for them too.
    const distance = Math.sqrt(dx * dx + dz * dz + (rooted ? 0 : dy * dy));
    this.wantY[i] = this.y[j] + (rooted ? this.scale[j] * 0.3 : 0);
    const contact = this.scale[i] * 0.55 + this.scale[j] * (rooted ? 0.12 : 0.3);
    if (distance > contact) {
      const lead = rooted ? 0 : Math.min(distance / 14, 0.8) * this.speed[j];
      this.steer(
        i,
        dx + this.headingX[j] * lead,
        dz + this.headingZ[j] * lead,
        this.cruise[g] * (rooted ? 1.2 : 2.7),
      );
      return;
    }
    // Meat keeps a hunter full for longer than leaves keep a grazer.
    this.hunger[i] = (rooted ? 8 : 35) + (rooted ? 22 : 50) * this.random();
    if (rooted) {
      this.feed(i, 2.5 + 4 * this.random());
      // Small plants are visibly cropped and grow back.
      if (this.fullScale[j] < this.scale[i] * 1.2) {
        this.grown[j] *= 0.6;
        this.scale[j] = this.fullScale[j] * this.grown[j];
        this.moved[other] = 1;
      }
      return;
    }
    this.feed(i, 2 + 2 * this.random());
    this.onCatch(this.x[j], this.y[j] + this.scale[j] * 0.3, this.z[j], other);
    this.arriveAtEdge(j, other);
  }

  /** A caught creature is replaced by a newcomer, so the mix never changes. */
  private arriveAtEdge(i: number, g: number): void {
    const angle = this.random() * Math.PI * 2;
    const home = this.homes[g];
    this.x[i] = home.x + Math.cos(angle) * home.radius;
    this.z[i] = home.z + Math.sin(angle) * home.radius;
    this.settle(i, g);
    this.headingX[i] = this.wantX[i] = this.wanderX[i] = -Math.cos(angle);
    this.headingZ[i] = this.wantZ[i] = this.wanderZ[i] = -Math.sin(angle);
    this.grown[i] = 0.05;
    this.scale[i] = this.fullScale[i] * 0.05;
    this.state[i] = State.Roam;
    this.hunger[i] = 5 + 20 * this.random();
  }

  /** Puts a creature at a fitting height for its place, with no movement carried over. */
  private settle(i: number, g: number): void {
    const ground = this.habitat.ground(this.x[i], this.z[i]);
    const size = this.fullScale[i];
    const motion = this.motion[g];
    if (motion === Motion.Rooted) this.y[i] = ground - size * 0.02;
    else if (motion === Motion.Walk) this.y[i] = ground;
    else this.y[i] = this.heightAt(this.x[i], this.z[i], size, g, this.level[i]);
    this.wantY[i] = this.y[i];
    this.lastX[i] = this.x[i];
    this.lastY[i] = this.y[i];
    this.lastZ[i] = this.z[i];
  }

  private birth(i: number, g: number, size: number): void {
    const random = this.random;
    const angle = random() * Math.PI * 2;
    this.group[i] = g;
    this.shade[i] = random();
    const young = random() < 0.12 ? 0.55 : 1;
    this.fullScale[i] = this.scale[i] = size * young * (0.82 + 0.36 * random());
    this.headingX[i] = this.wanderX[i] = this.wantX[i] = Math.sin(angle);
    this.headingZ[i] = this.wanderZ[i] = this.wantZ[i] = Math.cos(angle);
    this.phase[i] = random() * Math.PI * 2;
    this.hunger[i] = random() * 40;
    this.speed[i] = this.wantSpeed[i] = this.cruise[g];
  }

  /** Moving creatures start in herds. */
  private release(group: Group, g: number): void {
    const random = this.random;
    const herds = Math.max(1, Math.ceil(group.count / 22));
    const level = random();
    const home = this.homes[g];
    for (let k = 0; k < group.count; k++) {
      const i = this.start[g] + k;
      this.birth(i, g, group.size);
      this.level[i] = clamp(level + (random() - 0.5) * 0.6, 0.02, 1);
    }
    for (let herd = 0; herd < herds; herd++) {
      const spread = 8 + group.size * 2.5;
      let angle = 0;
      let radius = 0;
      for (let attempt = 0; attempt < 8; attempt++) {
        angle = random() * Math.PI * 2;
        radius = home.radius * Math.sqrt(random()) * (herd === 0 ? 0.35 : 0.85);
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        if (group.motion !== Motion.Walk || group.inPond || !this.habitat.onPond(x, z, spread)) break;
      }
      const headX = Math.sin(angle * 7);
      const headZ = Math.cos(angle * 7);
      for (let k = herd; k < group.count; k += herds) {
        const i = this.start[g] + k;
        this.x[i] = home.x + Math.cos(angle) * radius + (random() + random() - 1) * spread;
        this.z[i] = home.z + Math.sin(angle) * radius + (random() + random() - 1) * spread;
        this.headingX[i] = this.wanderX[i] = headX;
        this.headingZ[i] = this.wanderZ[i] = headZ;
        this.settle(i, g);
      }
    }
  }

  /** Plants grow in clumps; big ones keep their distance from each other and from the middle. */
  private plant(group: Group, g: number): void {
    const random = this.random;
    const clumps = Math.max(2, Math.ceil(group.count / 14));
    const home = this.homes[g];
    const field = group.inPond ? home.radius * 1.1 : PLANT_RADIUS;
    const anywhere = (): [number, number] => {
      const angle = random() * Math.PI * 2;
      // Denser towards the middle, thinning out towards the rim.
      const radius = field * random() ** 0.62;
      return [home.x + Math.cos(angle) * radius, home.z + Math.sin(angle) * radius];
    };
    const centres = Array.from({ length: clumps }, anywhere);
    const first = this.start[g];
    const clumped = group.size > 6 ? 0.35 : 0.7;
    const spacing = group.size * 0.42;
    const clearing = group.size > 5 && !group.inPond ? 14 + group.size : 0;
    for (let k = 0; k < group.count; k++) {
      const i = first + k;
      this.birth(i, g, group.size);
      this.gait[i] = 1;
      this.speed[i] = 0;
      for (let attempt = 0; attempt < 12; attempt++) {
        if (random() < clumped) {
          const [cx, cz] = centres[k % clumps];
          const spread = 6 + group.size * 1.6;
          this.x[i] = cx + (random() + random() - 1) * spread;
          this.z[i] = cz + (random() + random() - 1) * spread;
        } else {
          [this.x[i], this.z[i]] = anywhere();
        }
        if (this.habitat.onPond(this.x[i], this.z[i]) !== group.inPond) continue;
        if (Math.hypot(this.x[i], this.z[i]) > clearing && !this.crowded(first, i, spacing)) break;
      }
      this.settle(i, g);
    }
  }

  private crowded(first: number, i: number, spacing: number): boolean {
    for (let j = first; j < i; j++) {
      if (Math.hypot(this.x[j] - this.x[i], this.z[j] - this.z[i]) < spacing) return true;
    }
    return false;
  }

  private rebuildHash(): void {
    this.hashHead.fill(NOBODY);
    for (let i = 0; i < this.count; i++) {
      const cell = hashCoordinate(this.z[i]) * HASH_SIDE + hashCoordinate(this.x[i]);
      this.hashNext[i] = this.hashHead[cell];
      this.hashHead[cell] = i;
    }
  }
}

function hashCoordinate(value: number): number {
  return clamp(Math.floor(value / HASH_CELL) + HASH_HALF, 0, HASH_SIDE - 1);
}

function cruiseSpeed(group: Group): number {
  switch (group.motion) {
    case Motion.Walk:
      return 1.35 * Math.sqrt(group.size);
    case Motion.Fly:
      return 4 + 1.6 * Math.sqrt(group.size);
    case Motion.Swim:
      return group.form === Form.Microbe ? 1.1 * Math.sqrt(group.size) : 1.2 + 1.5 * Math.sqrt(group.size);
    default:
      return 0.8;
  }
}

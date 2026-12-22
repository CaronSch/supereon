import { Vector3, type PerspectiveCamera } from "three/webgpu";
import type { ZoomLevel } from "../types";

export const FIELD_OF_VIEW = 35;
const HALF_VIEW = Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
/** Distances from the ground in planet radii. At `CLOSEST` the view is about 1,000 km high. */
const CLOSEST = 0.25;
const HOME = 2.75;
const FARTHEST = 5;
const REGION = 0.32;
const ENTER_REGION = 0.55;
const LEAVE_REGION = 0.65;
const TILT = 0.62;
const MAX_LATITUDE = 1.5;
/** Scrolling needed past the closest view to enter a cell, in log units of zoom. */
const PUSH = 0.7;
/** A pause this long makes the next scroll a deliberate one. Momentum of a trackpad has no pauses. */
const PAUSE_MS = 180;

export interface OrbitEvents {
  click(x: number, y: number): void;
  doubleClick(x: number, y: number): void;
  /** Keeps zooming in past the closest view. */
  pushThrough(): void;
  level(level: ZoomLevel): void;
}

export interface Orbit {
  /** Pointer position in pixels from the canvas corner, or null when it is away or dragging. */
  readonly pointer: { x: number; y: number } | null;
  readonly level: ZoomLevel;
  /** Unit vector to the ground in the middle of the view. */
  readonly focus: Vector3;
  /** Distance to the ground in planet radii. */
  readonly distance: number;
  /** 0 seen from afar, 1 in the region view. */
  readonly closeness: number;
  update(seconds: number): void;
  flyTo(direction: Vector3, level: ZoomLevel): void;
  dispose(): void;
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp = (v: number, low: number, high: number) => Math.min(Math.max(v, low), high);

/** Where the line of sight through a pixel meets a sphere around the origin. */
export function hitSphere(
  camera: PerspectiveCamera,
  canvas: HTMLCanvasElement,
  x: number,
  y: number,
  radius: number,
  out: Vector3,
): boolean {
  const { clientWidth: width, clientHeight: height } = canvas;
  const m = camera.matrixWorld.elements;
  const right = ((x / width) * 2 - 1) * HALF_VIEW * (width / height);
  const up = (1 - (y / height) * 2) * HALF_VIEW;
  out
    .set(
      m[0] * right + m[4] * up - m[8],
      m[1] * right + m[5] * up - m[9],
      m[2] * right + m[6] * up - m[10],
    )
    .normalize();
  const along = out.dot(camera.position);
  const root = along * along - camera.position.lengthSq() + radius * radius;
  if (root < 0) return false;
  out.multiplyScalar(-along - Math.sqrt(root)).add(camera.position).normalize();
  return true;
}

export function createOrbit(canvas: HTMLCanvasElement, camera: PerspectiveCamera, events: OrbitEvents): Orbit {
  let latitude = 0.32;
  let longitude = -0.75;
  let turnLatitude = 0;
  let turnLongitude = 0;
  /** Natural log of the distance: equal steps look equally big. */
  let zoom = Math.log(HOME);
  let zoomTarget = zoom;
  let push = 0;
  let lastPush = 0;
  let lastWheel = 0;
  let deliberate = false;
  let level: ZoomLevel = "planet";
  let closeness = 0;

  const focus = new Vector3();
  const north = new Vector3();
  const before = new Vector3();
  const after = new Vector3();
  const target = new Vector3();

  const flight = {
    active: false,
    progress: 0,
    seconds: 1,
    from: new Vector3(),
    to: new Vector3(),
    angle: 0,
    zoomFrom: 0,
    zoomTo: 0,
  };

  /** Pointers held down, at most two of interest. */
  const held = new Map<number, { x: number; y: number }>();
  const pointer = { x: 0, y: 0 };
  let inside = false;
  let moved = 0;
  let lastMove = 0;
  let pinch = 0;

  const homeZoom = () => Math.log(HOME / Math.min(1, canvas.clientWidth / Math.max(canvas.clientHeight, 1)));

  function direction(out: Vector3) {
    const flat = Math.cos(latitude);
    out.set(flat * Math.cos(longitude), Math.sin(latitude), -flat * Math.sin(longitude));
  }

  function pose() {
    direction(focus);
    const lift = Math.sin(latitude);
    north.set(-lift * Math.cos(longitude), Math.cos(latitude), lift * Math.sin(longitude));
    // Leaning in from the south shows relief and the horizon.
    closeness = smooth(clamp((Math.log(1.1) - zoom) / (Math.log(1.1) - Math.log(REGION)), 0, 1));
    const tilt = TILT * closeness;
    const distance = Math.exp(zoom) * (1 - 0.3 * smooth(push / PUSH));
    camera.position
      .copy(focus)
      .multiplyScalar(1 + Math.cos(tilt) * distance)
      .addScaledVector(north, -Math.sin(tilt) * distance);
    camera.up.copy(north);
    camera.lookAt(focus);
    camera.updateMatrixWorld();
  }

  /** Positive amounts zoom in. */
  function zoomBy(amount: number) {
    flight.active = false;
    const now = performance.now();
    if (now - lastWheel > PAUSE_MS) deliberate = zoomTarget <= Math.log(CLOSEST) + 0.01;
    lastWheel = now;
    const wanted = zoomTarget - amount;
    zoomTarget = clamp(wanted, Math.log(CLOSEST), Math.log(FARTHEST));
    if (amount <= 0) {
      push = 0;
      return;
    }
    if (!deliberate || wanted >= zoomTarget) return;
    push += Math.min(amount, 0.2);
    lastPush = now;
    if (push < PUSH) return;
    push = 0;
    deliberate = false;
    events.pushThrough();
  }

  function flyTo(to: Vector3, next: ZoomLevel) {
    direction(flight.from);
    flight.to.copy(to);
    flight.angle = Math.acos(clamp(flight.from.dot(to), -1, 1));
    flight.zoomFrom = zoom;
    flight.zoomTo = next === "region" ? Math.log(REGION) : homeZoom();
    flight.seconds = 0.7 + 0.45 * flight.angle + 0.2 * Math.abs(flight.zoomTo - zoom);
    flight.progress = 0;
    flight.active = true;
    turnLatitude = turnLongitude = push = 0;
  }

  function fly(seconds: number) {
    flight.progress = Math.min(flight.progress + seconds / flight.seconds, 1);
    const t = smooth(flight.progress);
    const sine = Math.sin(flight.angle);
    if (sine > 1e-4) {
      target
        .copy(flight.from)
        .multiplyScalar(Math.sin((1 - t) * flight.angle) / sine)
        .addScaledVector(flight.to, Math.sin(t * flight.angle) / sine);
    } else {
      target.copy(flight.to);
    }
    latitude = clamp(Math.asin(clamp(target.y, -1, 1)), -MAX_LATITUDE, MAX_LATITUDE);
    longitude = Math.atan2(-target.z, target.x);
    // Long flights rise so that the ground does not rush past.
    const arc = Math.min(flight.angle, 1.5) * 0.9 * Math.sin(Math.PI * t);
    const base = flight.zoomFrom + (flight.zoomTo - flight.zoomFrom) * t;
    zoom = Math.max(base, Math.min(base + arc, Math.log(HOME)));
    zoomTarget = zoom;
    if (flight.progress === 1) flight.active = false;
  }

  function coast(seconds: number) {
    if (held.size === 0) {
      const slow = Math.exp(-3.2 * seconds);
      latitude += turnLatitude * seconds;
      longitude += turnLongitude * seconds;
      turnLatitude *= slow;
      turnLongitude *= slow;
    }
    latitude = clamp(latitude, -MAX_LATITUDE, MAX_LATITUDE);
    if (push > 0 && performance.now() - lastPush > 350) push = Math.max(push - 1.6 * seconds, 0);
    const change = (zoomTarget - zoom) * (1 - Math.exp(-11 * seconds));
    if (Math.abs(change) < 1e-6) return;
    // Zooming in keeps the ground under the pointer where it is.
    const { x, y } = pointer;
    const anchored =
      change < 0 && inside && Math.abs(latitude) < 1.2 && hitSphere(camera, canvas, x, y, 1, before);
    zoom += change;
    if (!anchored) return;
    pose();
    if (!hitSphere(camera, canvas, x, y, 1, after)) return;
    latitude += clamp(Math.asin(before.y) - Math.asin(after.y), -0.1, 0.1);
    const turn = Math.atan2(-before.z, before.x) - Math.atan2(-after.z, after.x);
    longitude += clamp(Math.atan2(Math.sin(turn), Math.cos(turn)), -0.1, 0.1);
  }

  function update(seconds: number) {
    if (flight.active) fly(seconds);
    else coast(seconds);
    pose();
    const distance = Math.exp(zoom);
    const next = distance < ENTER_REGION ? "region" : distance > LEAVE_REGION ? "planet" : level;
    if (next !== level) {
      level = next;
      events.level(level);
    }
  }

  function place(event: PointerEvent | MouseEvent) {
    const box = canvas.getBoundingClientRect();
    pointer.x = event.clientX - box.left;
    pointer.y = event.clientY - box.top;
  }

  function spread(): number {
    const [a, b] = [...held.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  function onDown(event: PointerEvent) {
    if (event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    place(event);
    held.set(event.pointerId, { x: pointer.x, y: pointer.y });
    flight.active = false;
    zoomTarget = clamp(zoomTarget, Math.log(CLOSEST), Math.log(FARTHEST));
    turnLatitude = turnLongitude = 0;
    if (held.size === 1) moved = 0;
    pinch = spread();
  }

  function onMove(event: PointerEvent) {
    place(event);
    inside = true;
    const last = held.get(event.pointerId);
    if (!last) return;
    const [dx, dy] = [pointer.x - last.x, pointer.y - last.y];
    last.x = pointer.x;
    last.y = pointer.y;
    moved += Math.abs(dx) + Math.abs(dy);
    if (held.size === 2) {
      const now = spread();
      if (pinch > 0 && now > 0) zoomBy(Math.log(now / pinch) * 1.3);
      pinch = now;
    }
    // The ground in the middle of the view follows the pointer at any height.
    const perPixel = (2 * HALF_VIEW * Math.exp(zoom)) / canvas.clientHeight / held.size;
    const north = dy * perPixel;
    const east = (-dx * perPixel) / Math.max(Math.cos(latitude), 0.2);
    latitude = clamp(latitude + north, -MAX_LATITUDE, MAX_LATITUDE);
    longitude += east;
    const seconds = clamp((event.timeStamp - lastMove) / 1000, 0.004, 0.1);
    lastMove = event.timeStamp;
    const blend = Math.min(seconds * 25, 1);
    turnLatitude += (north / seconds - turnLatitude) * blend;
    turnLongitude += (east / seconds - turnLongitude) * blend;
  }

  function onUp(event: PointerEvent) {
    if (!held.delete(event.pointerId)) return;
    pinch = 0;
    if (event.timeStamp - lastMove > 70) turnLatitude = turnLongitude = 0;
    if (event.type === "pointerup" && held.size === 0 && moved < 6) {
      turnLatitude = turnLongitude = 0;
      place(event);
      events.click(pointer.x, pointer.y);
    }
    if (event.pointerType === "touch") inside = false;
  }

  function onLeave() {
    inside = false;
  }

  function onWheel(event: WheelEvent) {
    event.preventDefault();
    place(event);
    inside = true;
    const pixels = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1);
    // Browsers report a trackpad pinch as a wheel with the control key, in much smaller steps.
    zoomBy(clamp(-pixels * (event.ctrlKey ? 0.01 : 0.0016), -0.4, 0.4));
  }

  function onDoubleClick(event: MouseEvent) {
    place(event);
    events.doubleClick(pointer.x, pointer.y);
  }

  const listeners = new AbortController();
  const { signal } = listeners;
  canvas.style.touchAction = "none";
  canvas.addEventListener("pointerdown", onDown, { signal });
  canvas.addEventListener("pointermove", onMove, { signal });
  canvas.addEventListener("pointerup", onUp, { signal });
  canvas.addEventListener("pointercancel", onUp, { signal });
  canvas.addEventListener("pointerleave", onLeave, { signal });
  canvas.addEventListener("wheel", onWheel, { signal, passive: false });
  canvas.addEventListener("dblclick", onDoubleClick, { signal });

  zoom = zoomTarget = homeZoom();
  pose();

  return {
    get pointer() {
      return inside && held.size === 0 ? pointer : null;
    },
    get level() {
      return level;
    },
    focus,
    get distance() {
      return Math.exp(zoom);
    },
    get closeness() {
      return closeness;
    },
    update,
    flyTo,
    dispose: () => listeners.abort(),
  };
}

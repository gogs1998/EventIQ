/**
 * Where the phone is, from where the four corners of a QR code landed in the
 * camera's picture. Pure arithmetic, no three.js and no DOM, so every step can
 * be checked against a camera we made up and know the answer for.
 *
 * Units: the code is one unit square, centred on the origin, x to the right and
 * y up the code as printed, so z = x × y comes out of the card towards whoever
 * is looking at it. Camera coordinates are the computer-vision ones — x right,
 * y down, z forward — and `modelViewMatrix` turns them into three.js's.
 */

export type Point = { x: number; y: number };
/** Top-left, top-right, bottom-right, bottom-left, in the code's own orientation. */
export type Quad = readonly [Point, Point, Point, Point];
/** Row-major 3x3. */
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];
export type Vec3 = readonly [number, number, number];

export type Intrinsics = { f: number; cx: number; cy: number };
/** Rotation as its three columns (the code's x, y and normal in camera space) and translation. */
export type Pose = { r1: Vec3; r2: Vec3; r3: Vec3; t: Vec3 };

/** The code's corners in its own units, in the same order as a detector reports them. */
export const UNIT_SQUARE: Quad = [
  { x: -0.5, y: 0.5 },
  { x: 0.5, y: 0.5 },
  { x: 0.5, y: -0.5 },
  { x: -0.5, y: -0.5 },
];

/** Solves A·x = b in place by Gaussian elimination with partial pivoting. Null if singular. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row;
    }
    if (Math.abs(a[pivot]![col]!) < 1e-12) return null;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    [b[col], b[pivot]] = [b[pivot]!, b[col]!];
    for (let row = col + 1; row < n; row++) {
      const factor = a[row]![col]! / a[col]![col]!;
      for (let k = col; k < n; k++) a[row]![k]! -= factor * a[col]![k]!;
      b[row]! -= factor * b[col]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = b[row]!;
    for (let k = row + 1; k < n; k++) sum -= a[row]![k]! * x[k]!;
    x[row] = sum / a[row]![row]!;
  }
  return x;
}

/** The homography taking each `from` point to the matching `to` point, with h33 = 1. */
export function homography(from: Quad, to: Quad): Mat3 | null {
  const a: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i]!;
    const { x: u, y: v } = to[i]!;
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solve(a, b);
  if (!h || h.some((value) => !Number.isFinite(value))) return null;
  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
}

export function applyHomography(h: Mat3, point: Point): Point {
  const w = h[6] * point.x + h[7] * point.y + h[8];
  return {
    x: (h[0] * point.x + h[1] * point.y + h[2]) / w,
    y: (h[3] * point.x + h[4] * point.y + h[5]) / w,
  };
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => scale(a, 1 / norm(a));

/**
 * The code's pose in camera space from the homography of its unit square.
 *
 * K⁻¹H is [r1 r2 t] up to scale. The two rotation columns never come out quite
 * orthogonal from a real detection, so they are squared up symmetrically about
 * their bisector — correcting one towards the other would tilt the fighters
 * whichever way the error happened to fall.
 */
export function poseFromHomography(h: Mat3, k: Intrinsics): Pose | null {
  const back = (x: number, y: number, z: number): Vec3 => [
    (x - k.cx * z) / k.f,
    (y - k.cy * z) / k.f,
    z,
  ];
  const c1 = back(h[0], h[3], h[6]);
  const c2 = back(h[1], h[4], h[7]);
  const c3 = back(h[2], h[5], h[8]);
  const n1 = norm(c1);
  const n2 = norm(c2);
  if (n1 < 1e-12 || n2 < 1e-12) return null;
  let lambda = 2 / (n1 + n2);
  // The code is in front of the camera, never behind it.
  if (c3[2] * lambda < 0) lambda = -lambda;

  const a = unit(scale(c1, lambda));
  const b = unit(scale(c2, lambda));
  const bisector = unit(add(a, b));
  const towardsB = unit(cross(cross(a, b), bisector));
  const r1 = scale(add(bisector, scale(towardsB, -1)), Math.SQRT1_2);
  const r2 = scale(add(bisector, towardsB), Math.SQRT1_2);
  const r3 = cross(r1, r2);
  const t = scale(c3, lambda);
  if (![...r1, ...r2, ...t].every(Number.isFinite)) return null;
  return { r1, r2, r3, t };
}

/** Pose straight from four detected corners. */
export function poseFromCorners(corners: Quad, k: Intrinsics): Pose | null {
  const h = homography(UNIT_SQUARE, corners);
  return h ? poseFromHomography(h, k) : null;
}

/**
 * The focal length in pixels for a camera whose longer side sees `fovDeg`.
 *
 * Browsers do not report a camera's field of view. A phone's main camera is a
 * 24–28mm equivalent, which is about 62° across the long side once video
 * stabilisation has cropped in; the estimate below corrects it where the
 * picture allows.
 */
export const ASSUMED_LONG_SIDE_FOV_DEG = 62;

export function assumedIntrinsics(
  width: number,
  height: number,
  fovDeg = ASSUMED_LONG_SIDE_FOV_DEG,
): Intrinsics {
  const f = Math.max(width, height) / 2 / Math.tan((fovDeg * Math.PI) / 360);
  return { f, cx: width / 2, cy: height / 2 };
}

/**
 * The focal length a single view of a square implies, or null where the view
 * cannot say.
 *
 * Two constraints on K⁻¹H, the columns being orthogonal and the same length,
 * each give f² directly. Both divide by the perspective terms, which vanish when
 * the code is seen square-on — exactly when the focal length makes no visible
 * difference — so a view without enough tilt returns null rather than noise.
 */
export function estimateFocal(h: Mat3, cx: number, cy: number): number | null {
  const g11 = h[0] - cx * h[6];
  const g12 = h[1] - cx * h[7];
  const g21 = h[3] - cy * h[6];
  const g22 = h[4] - cy * h[7];
  const g31 = h[6];
  const g32 = h[7];
  const scaleOf = Math.hypot(g11, g21, g12, g22);
  if (scaleOf < 1e-12) return null;

  const estimates: { f2: number; weight: number }[] = [];
  const orthogonal = g31 * g32;
  const equal = g31 * g31 - g32 * g32;
  // Relative to the size of the code's edges, so the threshold means a tilt.
  const tilt = (value: number) => Math.abs(value) * scaleOf;
  if (tilt(orthogonal) > 1e-4) {
    estimates.push({ f2: -(g11 * g12 + g21 * g22) / orthogonal, weight: Math.abs(orthogonal) });
  }
  if (tilt(equal) > 1e-4) {
    estimates.push({
      f2: (g12 * g12 + g22 * g22 - g11 * g11 - g21 * g21) / equal,
      weight: Math.abs(equal),
    });
  }
  const usable = estimates.filter((estimate) => estimate.f2 > 0 && Number.isFinite(estimate.f2));
  if (usable.length === 0) return null;
  const total = usable.reduce((sum, estimate) => sum + estimate.weight, 0);
  const f2 = usable.reduce((sum, estimate) => sum + estimate.f2 * estimate.weight, 0) / total;
  return Math.sqrt(f2);
}

/**
 * The pose as a three.js model-view matrix, column-major as `Matrix4.fromArray`
 * takes it. three's camera looks down −z with y up, so y and z flip.
 */
export function modelViewMatrix(pose: Pose): number[] {
  const { r1, r2, r3, t } = pose;
  return [
    r1[0], -r1[1], -r1[2], 0,
    r2[0], -r2[1], -r2[2], 0,
    r3[0], -r3[1], -r3[2], 0,
    t[0], -t[1], -t[2], 1,
  ];
}

/** The vertical field of view, in degrees, that matches these intrinsics in a three.js camera. */
export function verticalFovDeg(k: Intrinsics, height: number): number {
  return (2 * Math.atan(height / 2 / k.f) * 180) / Math.PI;
}

/** Where a point on the code lands in the picture. The inverse of all the above, for tests. */
export function project(pose: Pose, k: Intrinsics, x: number, y: number, z = 0): Point {
  const p = add(add(add(scale(pose.r1, x), scale(pose.r2, y)), scale(pose.r3, z)), pose.t);
  return { x: k.f * (p[0] / p[2]) + k.cx, y: k.f * (p[1] / p[2]) + k.cy };
}

/** Angle in degrees between the code's normal and the line of sight. Square-on is 0. */
export function viewingAngleDeg(pose: Pose): number {
  const towardsCamera = unit(scale(pose.t, -1));
  return (Math.acos(Math.min(1, Math.abs(dot(pose.r3, towardsCamera)))) * 180) / Math.PI;
}

// ---------------------------------------------------------------- smoothing

/**
 * The One Euro filter (Casiez, Roussel and Vogel, 2012): a low-pass whose cutoff
 * rises with speed. Held still, a corner's detection noise is smoothed away;
 * moved quickly, it follows with little lag. A fixed low-pass has to choose one
 * of those, and a figure that either shivers or trails behind the card reads as
 * broken either way.
 */
export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private last = 0;

  constructor(
    private readonly minCutoff: number,
    private readonly beta: number,
    private readonly dCutoff = 1,
  ) {}

  private static alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /** `seconds` is a timestamp, not an interval. */
  filter(value: number, seconds: number): number {
    if (this.x === null) {
      this.x = value;
      this.dx = 0;
      this.last = seconds;
      return value;
    }
    const dt = Math.max(seconds - this.last, 1e-3);
    this.last = seconds;
    const rawDx = (value - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  reset(): void {
    this.x = null;
    this.dx = 0;
  }
}

/**
 * Where the code's measured patterns sit, in the same units as UNIT_SQUARE:
 * the three finder centres and the bottom-right alignment centre, in the same
 * order as the corners. A detector's outer corners are extrapolated from these
 * four, so a pose built straight from them uses what was actually seen.
 * Version 1 codes have no alignment pattern, so there is nothing to measure
 * and the caller keeps the corners.
 */
export function patternPoints(version: number): Quad | null {
  if (!Number.isInteger(version) || version < 2 || version > 40) return null;
  const n = 17 + 4 * version;
  const at = (column: number, row: number): Point => ({ x: column / n - 0.5, y: 0.5 - row / n });
  return [at(3.5, 3.5), at(n - 3.5, 3.5), at(n - 6.5, n - 6.5), at(3.5, n - 3.5)];
}

// ---------------------------------------------------------------- rotations

export type Quat = readonly [number, number, number, number];

/** The rotation [r1 r2 r3] as a unit quaternion (x, y, z, w). */
export function quatFromPose(pose: Pick<Pose, "r1" | "r2" | "r3">): Quat {
  const { r1, r2, r3 } = pose;
  const m00 = r1[0], m10 = r1[1], m20 = r1[2];
  const m01 = r2[0], m11 = r2[1], m21 = r2[2];
  const m02 = r3[0], m12 = r3[1], m22 = r3[2];
  const trace = m00 + m11 + m22;
  let q: [number, number, number, number];
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  const length = Math.hypot(...q);
  return q.map((value) => value / length) as unknown as Quat;
}

export function rotationFromQuat(q: Quat): Pick<Pose, "r1" | "r2" | "r3"> {
  const [x, y, z, w] = q;
  return {
    r1: [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    r2: [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    r3: [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
  };
}

const qdot = (a: Quat, b: Quat) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];

/** The angle between two rotations, in radians. */
export function quatAngle(a: Quat, b: Quat): number {
  return 2 * Math.acos(Math.min(1, Math.abs(qdot(a, b))));
}

/** Spherical interpolation, the short way round. `t` may run past 1 to extrapolate. */
export function slerp(a: Quat, b: Quat, t: number): Quat {
  let target = b;
  let cos = qdot(a, b);
  if (cos < 0) {
    target = b.map((value) => -value) as unknown as Quat;
    cos = -cos;
  }
  if (cos > 0.9995) {
    const out = a.map((value, i) => value + (target[i]! - value) * t);
    const length = Math.hypot(...out);
    return out.map((value) => value / length) as unknown as Quat;
  }
  const angle = Math.acos(cos);
  const sin = Math.sin(angle);
  const wa = Math.sin((1 - t) * angle) / sin;
  const wb = Math.sin(t * angle) / sin;
  const out = a.map((value, i) => value * wa + target[i]! * wb);
  const length = Math.hypot(...out);
  return out.map((value) => value / length) as unknown as Quat;
}

function euroAlpha(cutoff: number, dt: number): number {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}

/**
 * The One Euro filter applied to the pose itself rather than to the corners.
 *
 * The fighters stand more than twice the code's height above it, so a tremor
 * in the code's tilt that moves its corners by a fraction of a pixel swings a
 * head by several. Rotation is therefore filtered on its own, as a rotation,
 * and harder than position when the phone is still; both open up as soon as it
 * moves, so the picture and the hologram stay together.
 *
 * It also remembers how fast the pose is changing, so a camera frame that
 * arrives before its own detection can be drawn with where the code is about
 * to be (`predict`) rather than where it was.
 */
export class PoseFilter {
  private q: Quat | null = null;
  private t: [number, number, number] = [0, 0, 0];
  private last = 0;
  private angular = 0;
  private linear = 0;
  private omega: [number, number, number] = [0, 0, 0];
  private velocity: [number, number, number] = [0, 0, 0];

  constructor(
    private readonly rotation = { minCutoff: 1, beta: 20 },
    private readonly translation = { minCutoff: 2, beta: 4 },
  ) {}

  filter(pose: Pose, seconds: number): Pose {
    const q = quatFromPose(pose);
    if (!this.q) {
      this.q = q;
      this.t = [pose.t[0], pose.t[1], pose.t[2]];
      this.last = seconds;
      this.angular = 0;
      this.linear = 0;
      this.omega = [0, 0, 0];
      this.velocity = [0, 0, 0];
      return { ...rotationFromQuat(q), t: [...this.t] };
    }
    const dt = Math.max(seconds - this.last, 1e-3);
    this.last = seconds;

    // Distance is measured in code widths, so a centimetre matters less at
    // arm's length: speed is taken relative to how far away the code is.
    const range = Math.max(1, Math.hypot(...this.t));
    const rawAngular = quatAngle(this.q, q) / dt;
    const rawLinear = Math.hypot(pose.t[0] - this.t[0], pose.t[1] - this.t[1], pose.t[2] - this.t[2]) / dt / range;
    const d = euroAlpha(1.5, dt);
    this.angular += d * (rawAngular - this.angular);
    this.linear += d * (rawLinear - this.linear);

    const previousQ = this.q;
    const previousT = this.t;
    const ra = euroAlpha(this.rotation.minCutoff + this.rotation.beta * this.angular, dt);
    const ta = euroAlpha(this.translation.minCutoff + this.translation.beta * this.linear * 10, dt);
    this.q = slerp(this.q, q, ra);
    this.t = [0, 1, 2].map((i) => previousT[i]! + (pose.t[i]! - previousT[i]!) * ta) as [number, number, number];

    // Velocities for prediction, smoothed so one noisy read does not fling it.
    const v = euroAlpha(4, dt);
    const step = quatToVector(relative(previousQ, this.q));
    for (let i = 0; i < 3; i++) {
      this.omega[i] = this.omega[i]! + v * (step[i]! / dt - this.omega[i]!);
      this.velocity[i] = this.velocity[i]! + v * ((this.t[i]! - previousT[i]!) / dt - this.velocity[i]!);
    }
    return { ...rotationFromQuat(this.q), t: [...this.t] };
  }

  /** Where the pose is expected to be at `seconds`, no more than a tenth of a second ahead. */
  predict(seconds: number): Pose | null {
    if (!this.q) return null;
    const ahead = Math.min(Math.max(seconds - this.last, 0), 0.1);
    const turn = vectorToQuat(this.omega.map((w) => w * ahead) as unknown as Vec3);
    const q = multiply(turn, this.q);
    return {
      ...rotationFromQuat(q),
      t: [0, 1, 2].map((i) => this.t[i]! + this.velocity[i]! * ahead) as unknown as Vec3,
    };
  }

  reset(): void {
    this.q = null;
  }
}

function multiply(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** The rotation taking `from` to `to`, applied on the left. */
function relative(from: Quat, to: Quat): Quat {
  const inverse: Quat = [-from[0], -from[1], -from[2], from[3]];
  return multiply(to, inverse);
}

/** A rotation as axis times angle. */
function quatToVector(q: Quat): Vec3 {
  const sign = q[3] < 0 ? -1 : 1;
  const w = Math.min(1, Math.abs(q[3]));
  const angle = 2 * Math.acos(w);
  const s = Math.sqrt(Math.max(1 - w * w, 0));
  if (s < 1e-8) return [0, 0, 0];
  return [(q[0] * sign * angle) / s, (q[1] * sign * angle) / s, (q[2] * sign * angle) / s];
}

function vectorToQuat(v: Vec3): Quat {
  const angle = Math.hypot(v[0], v[1], v[2]);
  if (angle < 1e-10) return [0, 0, 0, 1];
  const s = Math.sin(angle / 2) / angle;
  return [v[0] * s, v[1] * s, v[2] * s, Math.cos(angle / 2)];
}

/**
 * The code-plane homography a pose implies, picture pixels from code units:
 * K·[r1 r2 t]. Row-major, like `homography`.
 */
export function homographyFromPose(pose: Pose, k: Intrinsics): Mat3 {
  const { r1, r2, t } = pose;
  return [
    k.f * r1[0] + k.cx * r1[2], k.f * r2[0] + k.cx * r2[2], k.f * t[0] + k.cx * t[2],
    k.f * r1[1] + k.cy * r1[2], k.f * r2[1] + k.cy * r2[2], k.f * t[1] + k.cy * t[2],
    r1[2], r2[2], t[2],
  ];
}

// ---------------------------------------------------------------- holding on

/**
 * How long the fighters stay where they were after the code stops being read.
 * Detection drops for a frame or ten whenever the phone moves quickly or tilts
 * far over; letting go at once is flicker, which is worse than a moment's lag.
 */
export const HOLD_MS = 1200;
export const FADE_OUT_MS = 400;
export const FADE_IN_MS = 160;
/** Lost for longer than this and the pose filter starts again rather than gliding across. */
export const SNAP_AFTER_MS = 300;

/**
 * How visible the anchored scene is, from how long ago the code was last read
 * and how long ago it was first read again after a gap. Null `sinceSeen` is
 * "never seen".
 */
export function trackingOpacity(sinceSeen: number | null, sinceAcquired: number): number {
  if (sinceSeen === null) return 0;
  const fadeIn = Math.min(1, Math.max(0, sinceAcquired / FADE_IN_MS));
  if (sinceSeen <= HOLD_MS) return fadeIn;
  const fadeOut = 1 - (sinceSeen - HOLD_MS) / FADE_OUT_MS;
  return Math.max(0, Math.min(fadeIn, fadeOut));
}

/**
 * The part of the picture worth searching next time, in picture pixels: the
 * last code's bounding box grown on every side, so a code that moved between
 * frames is still inside it. Searching a crop is both faster and finer than
 * searching the whole picture shrunk down.
 */
export function searchRegion(
  corners: Quad,
  width: number,
  height: number,
  grow = 0.6,
): { x: number; y: number; width: number; height: number } {
  const xs = corners.map((corner) => corner.x);
  const ys = corners.map((corner) => corner.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const pad = Math.max(maxX - minX, maxY - minY) * grow;
  const x = Math.max(0, Math.floor(minX - pad));
  const y = Math.max(0, Math.floor(minY - pad));
  return {
    x,
    y,
    width: Math.min(width, Math.ceil(maxX + pad)) - x,
    height: Math.min(height, Math.ceil(maxY + pad)) - y,
  };
}

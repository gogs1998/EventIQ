import { describe, expect, it } from "vitest";
import {
  applyHomography,
  assumedIntrinsics,
  estimateFocal,
  FADE_IN_MS,
  FADE_OUT_MS,
  HOLD_MS,
  homography,
  homographyFromPose,
  modelViewMatrix,
  OneEuro,
  patternPoints,
  PoseFilter,
  poseFromHomography,
  quatAngle,
  quatFromPose,
  rotationFromQuat,
  slerp,
  poseFromCorners,
  project,
  searchRegion,
  trackingOpacity,
  UNIT_SQUARE,
  verticalFovDeg,
  viewingAngleDeg,
  type Intrinsics,
  type Pose,
  type Quad,
  type Vec3,
} from "@/lib/qr-pose";

const k: Intrinsics = assumedIntrinsics(720, 1280);

/** A code tipped back by `pitch` and turned by `yaw` (degrees), `distance` code-widths away. */
function poseAt(pitchDeg: number, yawDeg: number, distance: number, offset: Vec3 = [0, 0, 0]): Pose {
  const p = (pitchDeg * Math.PI) / 180;
  const y = (yawDeg * Math.PI) / 180;
  // Start square-on: code x is camera x, code y is camera −y, normal is camera −z.
  const base = { r1: [1, 0, 0] as Vec3, r2: [0, -1, 0] as Vec3, r3: [0, 0, -1] as Vec3 };
  const rotX = (v: Vec3): Vec3 => [v[0], v[1] * Math.cos(p) - v[2] * Math.sin(p), v[1] * Math.sin(p) + v[2] * Math.cos(p)];
  const rotY = (v: Vec3): Vec3 => [v[0] * Math.cos(y) + v[2] * Math.sin(y), v[1], -v[0] * Math.sin(y) + v[2] * Math.cos(y)];
  const turn = (v: Vec3) => rotY(rotX(v));
  return {
    r1: turn(base.r1),
    r2: turn(base.r2),
    r3: turn(base.r3),
    t: [offset[0], offset[1], distance + offset[2]],
  };
}

function cornersOf(pose: Pose, intrinsics = k): Quad {
  const c = UNIT_SQUARE.map((corner) => project(pose, intrinsics, corner.x, corner.y));
  return [c[0]!, c[1]!, c[2]!, c[3]!];
}

function expectVecClose(actual: Vec3, expected: Vec3, digits = 6) {
  actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i]!, digits));
}

describe("homography", () => {
  it("takes each corner of the square to the matching detected corner", () => {
    const to: Quad = [
      { x: 100, y: 120 },
      { x: 420, y: 90 },
      { x: 460, y: 400 },
      { x: 80, y: 380 },
    ];
    const h = homography(UNIT_SQUARE, to)!;
    UNIT_SQUARE.forEach((corner, i) => {
      const mapped = applyHomography(h, corner);
      expect(mapped.x).toBeCloseTo(to[i]!.x, 6);
      expect(mapped.y).toBeCloseTo(to[i]!.y, 6);
    });
  });

  it("refuses four points in a line rather than inventing a plane", () => {
    const line: Quad = [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 2 },
      { x: 3, y: 3 },
    ];
    expect(homography(UNIT_SQUARE, line)).toBeNull();
  });
});

describe("poseFromCorners", () => {
  it("recovers a square-on code exactly", () => {
    const truth = poseAt(0, 0, 4);
    const pose = poseFromCorners(cornersOf(truth), k)!;
    expectVecClose(pose.r1, truth.r1);
    expectVecClose(pose.r2, truth.r2);
    expectVecClose(pose.r3, truth.r3);
    expectVecClose(pose.t, truth.t);
  });

  it.each([
    [35, 0, 3],
    [55, 20, 5],
    [-40, -30, 2.5],
    [65, 45, 6],
  ])("recovers a code tipped %i° and turned %i° at %i widths", (pitch, yaw, distance) => {
    const truth = poseAt(pitch, yaw, distance, [0.4, -0.3, 0]);
    const pose = poseFromCorners(cornersOf(truth), k)!;
    expectVecClose(pose.r1, truth.r1, 5);
    expectVecClose(pose.r2, truth.r2, 5);
    expectVecClose(pose.r3, truth.r3, 5);
    expectVecClose(pose.t, truth.t, 5);
  });

  it("always returns a proper rotation with the normal towards the camera", () => {
    const pose = poseFromCorners(cornersOf(poseAt(50, -25, 3)), k)!;
    const det =
      pose.r1[0] * (pose.r2[1] * pose.r3[2] - pose.r2[2] * pose.r3[1]) -
      pose.r2[0] * (pose.r1[1] * pose.r3[2] - pose.r1[2] * pose.r3[1]) +
      pose.r3[0] * (pose.r1[1] * pose.r2[2] - pose.r1[2] * pose.r2[1]);
    expect(det).toBeCloseTo(1, 6);
    // Facing the camera: the normal points back along the line of sight.
    const towards = pose.r3[0] * pose.t[0] + pose.r3[1] * pose.t[1] + pose.r3[2] * pose.t[2];
    expect(towards).toBeLessThan(0);
  });

  it("stays orthonormal when the corners are a few pixels out", () => {
    const corners = cornersOf(poseAt(45, 10, 3));
    const noisy: Quad = [
      { x: corners[0].x + 2, y: corners[0].y - 1.5 },
      { x: corners[1].x - 1, y: corners[1].y + 2 },
      { x: corners[2].x + 1.5, y: corners[2].y + 1 },
      { x: corners[3].x - 2, y: corners[3].y - 1 },
    ];
    const pose = poseFromCorners(noisy, k)!;
    const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    expect(dot(pose.r1, pose.r2)).toBeCloseTo(0, 9);
    expect(dot(pose.r1, pose.r1)).toBeCloseTo(1, 9);
    expect(dot(pose.r2, pose.r2)).toBeCloseTo(1, 9);
    // And close to the truth: a couple of pixels is a couple of degrees at most.
    expect(viewingAngleDeg(pose)).toBeGreaterThan(40);
    expect(viewingAngleDeg(pose)).toBeLessThan(52);
  });

  it("puts a point a fighter's height above the code where the camera would see it", () => {
    const truth = poseAt(40, 15, 3);
    const pose = poseFromCorners(cornersOf(truth), k)!;
    const expected = project(truth, k, 0.3, 0, 1.5);
    const actual = project(pose, k, 0.3, 0, 1.5);
    expect(actual.x).toBeCloseTo(expected.x, 3);
    expect(actual.y).toBeCloseTo(expected.y, 3);
  });
});

describe("estimateFocal", () => {
  it("finds the focal length from a tilted view", () => {
    const real: Intrinsics = { f: 1100, cx: 360, cy: 640 };
    const h = homography(UNIT_SQUARE, cornersOf(poseAt(50, 25, 3), real))!;
    expect(estimateFocal(h, real.cx, real.cy)!).toBeCloseTo(1100, 0);
  });

  it("says nothing about a square-on view, where the focal length is invisible", () => {
    const h = homography(UNIT_SQUARE, cornersOf(poseAt(0, 0, 3)))!;
    expect(estimateFocal(h, k.cx, k.cy)).toBeNull();
  });
});

describe("modelViewMatrix", () => {
  it("flips y and z into three.js's camera, which looks down −z", () => {
    const m = modelViewMatrix(poseAt(0, 0, 4));
    // The code's centre is four units in front: −z for three.js.
    expect(m.slice(12, 15)).toEqual([0, -0, -4]);
    // Code y (up the card) is screen up; the normal points back at the viewer, +z.
    expect(m.slice(4, 7)).toEqual([0, 1, -0]);
    expect(m.slice(8, 11)).toEqual([0, -0, 1]);
  });

  it("matches the vertical field of view to the focal length", () => {
    const intrinsics = assumedIntrinsics(1280, 720, 62);
    // Across the long side the assumption itself.
    const horizontal = (2 * Math.atan(640 / intrinsics.f) * 180) / Math.PI;
    expect(horizontal).toBeCloseTo(62, 6);
    expect(verticalFovDeg(intrinsics, 720)).toBeLessThan(62);
  });
});

describe("OneEuro", () => {
  it("smooths noise around a value held still", () => {
    const filter = new OneEuro(1, 0.01);
    let out = 0;
    for (let i = 0; i < 120; i++) out = filter.filter(100 + (i % 2 ? 3 : -3), i / 30);
    expect(Math.abs(out - 100)).toBeLessThan(1);
  });

  it("follows a fast move with little lag", () => {
    const filter = new OneEuro(1, 0.05);
    let out = 0;
    for (let i = 0; i < 30; i++) out = filter.filter(i * 20, i / 30);
    expect(580 - out).toBeLessThan(40);
  });

  it("starts again cleanly after a reset", () => {
    const filter = new OneEuro(1, 0);
    filter.filter(0, 0);
    filter.filter(0, 0.1);
    filter.reset();
    expect(filter.filter(500, 0.2)).toBe(500);
  });
});

describe("patternPoints", () => {
  it("puts the finder and alignment centres where a version 2 code has them", () => {
    const points = patternPoints(2)!;
    // 25 modules: finders 3.5 in from each edge, alignment 6.5 in from the bottom right.
    expect(points[0].x).toBeCloseTo(3.5 / 25 - 0.5);
    expect(points[0].y).toBeCloseTo(0.5 - 3.5 / 25);
    expect(points[1].x).toBeCloseTo(0.5 - 3.5 / 25);
    expect(points[2].x).toBeCloseTo(0.5 - 6.5 / 25);
    expect(points[2].y).toBeCloseTo(-0.5 + 6.5 / 25);
    expect(points[3].y).toBeCloseTo(-0.5 + 3.5 / 25);
  });

  it("has nothing to offer a version 1 code, which has no alignment pattern", () => {
    expect(patternPoints(1)).toBeNull();
    expect(patternPoints(0)).toBeNull();
  });

  it("gives the same pose from the pattern centres as from the corners", () => {
    const truth = poseAt(35, 15, 6);
    const points = patternPoints(3)!;
    const seen = points.map((p) => project(truth, k, p.x, p.y)) as unknown as Quad;
    const pose = poseFromHomography(homography(points, seen)!, k)!;
    expectVecClose(pose.t, truth.t, 5);
    expectVecClose(pose.r3, truth.r3, 5);
  });
});

describe("rotations", () => {
  it("goes to a quaternion and back unchanged", () => {
    for (const [pitch, yaw] of [[0, 0], [40, -25], [170, 80], [-60, 120]] as const) {
      const pose = poseAt(pitch, yaw, 5);
      const back = rotationFromQuat(quatFromPose(pose));
      expectVecClose(back.r1, pose.r1);
      expectVecClose(back.r2, pose.r2);
      expectVecClose(back.r3, pose.r3);
    }
  });

  it("slerps along the short arc and measures the angle", () => {
    const a = quatFromPose(poseAt(0, 0, 5));
    const b = quatFromPose(poseAt(0, 40, 5));
    expect(quatAngle(a, b)).toBeCloseTo((40 * Math.PI) / 180);
    expect(quatAngle(a, slerp(a, b, 0.5))).toBeCloseTo((20 * Math.PI) / 180);
    const negated = b.map((v) => -v) as unknown as typeof b;
    expect(quatAngle(a, slerp(a, negated, 0.5))).toBeCloseTo((20 * Math.PI) / 180);
  });
});

describe("PoseFilter", () => {
  it("passes the first pose straight through", () => {
    const filter = new PoseFilter();
    const pose = poseAt(30, 10, 6);
    const out = filter.filter(pose, 0);
    expectVecClose(out.t, pose.t);
    expectVecClose(out.r3, pose.r3);
  });

  it("smooths a tremor in the tilt while the phone is still", () => {
    const filter = new PoseFilter();
    filter.filter(poseAt(30, 0, 6), 0);
    let worst = 0;
    for (let i = 1; i < 60; i++) {
      const noisy = poseAt(30 + (i % 2 ? 0.4 : -0.4), 0, 6);
      const out = filter.filter(noisy, i / 30);
      worst = Math.max(worst, Math.abs(Math.acos(Math.min(1, -out.r3[2])) - (30 * Math.PI) / 180));
    }
    expect(worst).toBeLessThan((0.25 * Math.PI) / 180);
  });

  it("keeps up with a real turn", () => {
    const filter = new PoseFilter();
    let out = filter.filter(poseAt(30, 0, 6), 0);
    // Ninety degrees a second for half a second.
    for (let i = 1; i <= 15; i++) out = filter.filter(poseAt(30, i * 3, 6), i / 30);
    const truth = quatFromPose(poseAt(30, 45, 6));
    expect(quatAngle(quatFromPose(out), truth)).toBeLessThan((8 * Math.PI) / 180);
  });

  it("predicts a short way ahead along the motion, and no further than a tenth of a second", () => {
    const filter = new PoseFilter();
    for (let i = 0; i <= 30; i++) filter.filter(poseAt(20, 0, 6, [i * 0.1, 0, 0]), i / 30);
    const now = filter.predict(1)!;
    const ahead = filter.predict(1.05)!;
    const far = filter.predict(5)!;
    expect(ahead.t[0]).toBeGreaterThan(now.t[0]);
    expect(far.t[0]).toBeCloseTo(filter.predict(1.1)!.t[0], 6);
  });

  it("starts again after a reset", () => {
    const filter = new PoseFilter();
    filter.filter(poseAt(30, 0, 6), 0);
    filter.reset();
    const jump = poseAt(30, 0, 6, [5, 0, 0]);
    expectVecClose(filter.filter(jump, 0.1).t, jump.t);
  });
});

describe("homographyFromPose", () => {
  it("maps code points to where the camera sees them", () => {
    const pose = poseAt(40, -20, 7, [0.5, -0.3, 0]);
    const h = homographyFromPose(pose, k);
    for (const corner of UNIT_SQUARE) {
      const p = applyHomography(h, corner);
      const q = project(pose, k, corner.x, corner.y);
      expect(p.x).toBeCloseTo(q.x, 6);
      expect(p.y).toBeCloseTo(q.y, 6);
    }
  });
});

describe("trackingOpacity", () => {
  it("is nothing before the code has ever been seen", () => {
    expect(trackingOpacity(null, 0)).toBe(0);
  });

  it("fades in quickly once the code is read", () => {
    expect(trackingOpacity(0, 0)).toBe(0);
    expect(trackingOpacity(0, FADE_IN_MS / 2)).toBeCloseTo(0.5);
    expect(trackingOpacity(0, FADE_IN_MS * 3)).toBe(1);
  });

  it("holds the fighters through a dropout, then fades them", () => {
    expect(trackingOpacity(HOLD_MS - 1, 5000)).toBe(1);
    expect(trackingOpacity(HOLD_MS + FADE_OUT_MS / 2, 5000)).toBeCloseTo(0.5);
    expect(trackingOpacity(HOLD_MS + FADE_OUT_MS + 1, 5000)).toBe(0);
  });
});

describe("searchRegion", () => {
  it("grows the code's box and keeps it inside the picture", () => {
    const corners: Quad = [
      { x: 10, y: 20 },
      { x: 110, y: 20 },
      { x: 110, y: 120 },
      { x: 10, y: 120 },
    ];
    expect(searchRegion(corners, 640, 480, 0.5)).toEqual({ x: 0, y: 0, width: 160, height: 170 });
  });
});

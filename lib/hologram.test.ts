import { describe, expect, it } from "vitest";
import {
  ARENA_BEATS,
  ARENA_SECONDS,
  ARENA_SPAN,
  arenaScale,
  arenaAt,
  barShares,
  beatsBetween,
  beatTimes,
  boxBlur,
  BUST_HEIGHT,
  BUST_MAX_WIDTH,
  bustSize,
  contentBox,
  cornerX,
  distanceToEdge,
  glitchAt,
  hasCutout,
  initialsOf,
  octagon,
  photoMask,
  reliefDepth,
  SHAKE_PX,
  shakeAt,
  storyLines,
  tapeRow,
} from "@/lib/hologram";

/** A filled disc of `radius` in a `size` square, as alpha. */
function disc(size: number, radius: number): Float32Array {
  const alpha = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      alpha[y * size + x] = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) <= radius ? 1 : 0;
    }
  }
  return alpha;
}

describe("arenaAt", () => {
  it("starts dark and empty", () => {
    const a = arenaAt(0);
    expect(a.lights).toBe(0);
    expect(a.red).toBe(0);
    expect(a.blue).toBe(0);
    expect(a.tape).toBe(0);
    expect(a.versus).toBeCloseTo(0);
  });

  it("runs the beats in order: lock, lights, canvas, cage, red, blue, the stare-down, the tape", () => {
    expect(arenaAt(0.3).brackets).toBeGreaterThan(0.9);
    expect(arenaAt(0.3).lights).toBe(0);
    expect(arenaAt(1.0).lights).toBeGreaterThan(0.5);
    expect(arenaAt(1.0).posts).toBe(0);
    expect(arenaAt(1.9).posts).toBeGreaterThan(0.5);
    expect(arenaAt(1.9).red).toBe(0);
    const mid = arenaAt(2.6);
    expect(mid.red).toBeGreaterThan(mid.blue);
    expect(mid.push).toBe(0);
    expect(arenaAt(3.5).walls).toBeGreaterThan(0.9);
    expect(arenaAt(3.5).tape).toBe(0);
    expect(arenaAt(4.2).tape).toBeGreaterThan(0);
  });

  it("has everything landed by the end and the idle loop taking over after", () => {
    const end = arenaAt(ARENA_SECONDS);
    for (const key of ["lights", "iris", "posts", "red", "blue", "turn", "push", "plates", "versus"] as const) {
      expect(end[key]).toBeCloseTo(1, 5);
    }
    expect(end.idle).toBe(0);
    expect(arenaAt(ARENA_SECONDS + 2).idle).toBe(1);
  });

  it("is the same frame every time it is asked for", () => {
    expect(arenaAt(2.345)).toEqual(arenaAt(2.345));
    expect(arenaAt(-3)).toEqual(arenaAt(0));
  });

  it("ticks the tape in a row at a time", () => {
    const t = ARENA_BEATS.tape + 0.2;
    expect(tapeRow(t, 0)).toBeGreaterThan(tapeRow(t, 1));
    expect(tapeRow(t, 1)).toBeGreaterThan(tapeRow(t, 3));
    expect(tapeRow(ARENA_SECONDS + 1, 3)).toBe(1);
  });
});

describe("shakeAt", () => {
  it("shakes only on the impacts, and briefly", () => {
    expect(shakeAt(1).strength).toBe(0);
    expect(shakeAt(ARENA_BEATS.red + 0.01).strength).toBeGreaterThan(0.5);
    expect(shakeAt(ARENA_BEATS.red + 0.2).strength).toBe(0);
    expect(shakeAt(ARENA_BEATS.slam + 0.005).strength).toBeGreaterThan(0.9);
  });

  it("never moves the picture more than a few pixels", () => {
    for (let t = 0; t < 6; t += 0.003) {
      const { x, y } = shakeAt(t);
      expect(Math.abs(x)).toBeLessThanOrEqual(SHAKE_PX * 2);
      expect(Math.abs(y)).toBeLessThanOrEqual(SHAKE_PX * 2);
    }
  });
});

describe("glitchAt", () => {
  it("glitches while a fighter materialises", () => {
    expect(glitchAt(ARENA_BEATS.red + 0.1, "red")).toBeGreaterThan(0);
    expect(glitchAt(ARENA_BEATS.red + 0.1, "blue")).toBe(0);
  });

  it("glitches rarely in the idle loop, and not in step between corners", () => {
    let red = 0;
    let both = 0;
    for (let t = ARENA_SECONDS; t < ARENA_SECONDS + 120; t += 0.05) {
      const r = glitchAt(t, "red") > 0;
      const b = glitchAt(t, "blue") > 0;
      if (r) red++;
      if (r && b) both++;
    }
    const share = red / (120 / 0.05);
    expect(share).toBeGreaterThan(0.002);
    expect(share).toBeLessThan(0.05);
    expect(both).toBeLessThan(red);
  });
});

describe("layout", () => {
  it("sizes a bust by height and caps a wide picture by width", () => {
    expect(bustSize(0.6)).toEqual({ width: BUST_HEIGHT * 0.6, height: BUST_HEIGHT });
    const wide = bustSize(1.5);
    expect(wide.width).toBe(BUST_MAX_WIDTH);
    expect(wide.height).toBeCloseTo(BUST_MAX_WIDTH / 1.5);
    expect(bustSize(Number.NaN).height).toBe(BUST_HEIGHT);
  });

  it("stands the corners either side of the code and brings them in for the stare-down", () => {
    expect(cornerX("red", 0)).toBeLessThan(0);
    expect(cornerX("blue", 0)).toBeGreaterThan(0);
    expect(Math.abs(cornerX("red", 1))).toBeLessThan(Math.abs(cornerX("red", 0)));
    expect(cornerX("red", 1)).toBe(-cornerX("blue", 1));
  });

  it("makes a regular octagon with a flat side towards the viewer", () => {
    const points = octagon(2);
    expect(points).toHaveLength(8);
    for (const p of points) expect(Math.hypot(p.x, p.z)).toBeCloseTo(2);
    // Two corners share the nearest z: an edge, not a point, faces the viewer.
    const near = Math.max(...points.map((p) => p.z));
    expect(points.filter((p) => Math.abs(p.z - near) < 1e-9)).toHaveLength(2);
  });

  it("gives bars only where both corners stated a number, longer to the bigger", () => {
    expect(barShares(180, undefined)).toBeNull();
    expect(barShares(undefined, 180)).toBeNull();
    const shares = barShares(190, 180)!;
    expect(shares.red).toBeGreaterThan(shares.blue);
    expect(barShares(180, 180)).toEqual({ red: 0.7, blue: 0.7 });
    const lopsided = barShares(400, 100)!;
    expect(lopsided.blue).toBeGreaterThan(0.3);
  });
});

describe("contentBox", () => {
  it("finds the subject inside the transparent surround", () => {
    const alpha = new Float32Array(10 * 10);
    for (let y = 2; y < 9; y++) for (let x = 3; x < 6; x++) alpha[y * 10 + x] = 1;
    expect(contentBox(alpha, 10, 10)).toEqual({ x0: 0.3, y0: 0.2, x1: 0.6, y1: 0.9 });
  });

  it("is the whole picture where there is no subject to find", () => {
    expect(contentBox(new Float32Array(16), 4, 4)).toEqual({ x0: 0, y0: 0, x1: 1, y1: 1 });
  });
});

describe("distanceToEdge", () => {
  it("is zero outside and grows towards the middle of a disc", () => {
    const d = distanceToEdge(disc(41, 15), 41, 41, { openFoot: false });
    expect(d[0]).toBe(0);
    expect(d[20 * 41 + 20]).toBeGreaterThan(14);
    expect(d[20 * 41 + 20]).toBeLessThan(17);
    expect(d[20 * 41 + 10]).toBeLessThan(d[20 * 41 + 20]!);
  });

  it("measures a straight edge exactly", () => {
    const alpha = new Float32Array(20 * 5).fill(1);
    const d = distanceToEdge(alpha, 20, 5, { openFoot: false });
    // Two pixels in from the left, the nearest outside is the border.
    expect(d[2 * 20 + 2]).toBeCloseTo(3);
  });

  it("does not treat a picture's foot as an edge when it is open", () => {
    const alpha = new Float32Array(9 * 20);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 9; x++) alpha[y * 9 + x] = y >= 2 ? 1 : 0;
    const closed = distanceToEdge(alpha, 9, 20, { openFoot: false });
    const open = distanceToEdge(alpha, 9, 20, { openFoot: true });
    expect(closed[19 * 9 + 4]).toBeCloseTo(1);
    expect(open[19 * 9 + 4]).toBeCloseTo(5);
  });
});

describe("boxBlur", () => {
  it("keeps the total and spreads a spike", () => {
    const values = new Float32Array(15 * 15);
    values[7 * 15 + 7] = 1;
    const blurred = boxBlur(values, 15, 15, 2);
    const total = blurred.reduce((sum, v) => sum + v, 0);
    expect(total).toBeCloseTo(1, 4);
    expect(blurred[7 * 15 + 7]).toBeLessThan(1);
    expect(blurred[7 * 15 + 9]).toBeGreaterThan(0);
  });
});

describe("reliefDepth", () => {
  const size = 48;
  const alpha = disc(size, 18);
  const flat = new Float32Array(size * size).fill(0.5);

  it("comes back to zero at the silhouette, so the edge never tears", () => {
    const depth = reliefDepth({ alpha, luminance: flat, width: size, height: size, openFoot: false });
    expect(depth[0]).toBe(0);
    // Just outside the disc.
    expect(depth[24 * size + 4]).toBeLessThan(0.05);
  });

  it("is a dome: deepest in the middle, rounded rather than a cone", () => {
    const depth = reliefDepth({ alpha, luminance: flat, width: size, height: size, openFoot: false });
    const middle = depth[24 * size + 24]!;
    const halfway = depth[24 * size + 15]!;
    expect(middle).toBeGreaterThan(0.85);
    expect(middle).toBeLessThanOrEqual(1.01);
    // A cone would be at about half height halfway out; a dome is well above it.
    expect(halfway / middle).toBeGreaterThan(0.6);
  });

  it("lifts what is lit a little, without moving the silhouette", () => {
    const lit = Float32Array.from(flat);
    for (let y = 20; y < 28; y++) for (let x = 20; x < 28; x++) lit[y * size + x] = 1;
    const plain = reliefDepth({ alpha, luminance: flat, width: size, height: size, openFoot: false });
    const relief = reliefDepth({ alpha, luminance: lit, width: size, height: size, openFoot: false });
    expect(relief[24 * size + 24]).toBeGreaterThan(plain[24 * size + 24]!);
    expect(relief[24 * size + 24]! - plain[24 * size + 24]!).toBeLessThan(0.2);
    expect(relief[0]).toBe(0);
  });
});

describe("photoMask and hasCutout", () => {
  it("fades a photograph out before its edges and keeps the face solid", () => {
    const mask = photoMask(40, 60);
    expect(mask[0]).toBe(0);
    expect(mask[59 * 40 + 39]).toBe(0);
    expect(mask[Math.round(60 * 0.4) * 40 + 20]).toBe(1);
  });

  it("tells a cutout from a filled rectangle", () => {
    expect(hasCutout(disc(20, 6))).toBe(true);
    expect(hasCutout(new Float32Array(100).fill(1))).toBe(false);
  });
});

describe("initialsOf", () => {
  it("keeps the show's number whole", () => {
    expect(initialsOf("Cage County 12")).toBe("CC12");
    expect(initialsOf("BUDO 79")).toBe("B79");
  });

  it("copes with odd names", () => {
    expect(initialsOf("  ")).toBe("");
    expect(initialsOf("Fight Night at the Ápollo Rooms")).toBe("FNA");
    expect(initialsOf("2025")).toBe("2025");
  });
});

describe("arenaScale", () => {
  it("fills the visible width at the distance the phone is held", () => {
    const s = arenaScale(6, 60, 0.5);
    const visible = 2 * 6 * Math.tan(Math.PI / 6) * 0.5;
    expect(s * ARENA_SPAN).toBeCloseTo(visible * 0.88);
  });

  it("grows with distance, within bounds, and is 1 when it cannot say", () => {
    expect(arenaScale(8, 60, 0.5)).toBeGreaterThan(arenaScale(4, 60, 0.5));
    expect(arenaScale(0.5, 60, 0.5)).toBe(0.3);
    expect(arenaScale(500, 60, 0.5)).toBe(1.4);
    expect(arenaScale(0, 60, 0.5)).toBe(1);
    expect(arenaScale(Number.NaN, 60, 0.5)).toBe(1);
  });
});

describe("beats", () => {
  it("plays each beat once as the entrance passes it", () => {
    const all: string[] = [];
    for (let t = -0.016; t < 6; t += 0.016) all.push(...beatsBetween(t, t + 0.016, 3));
    expect(all.filter((b) => b === "lock")).toHaveLength(1);
    expect(all.filter((b) => b === "tick")).toHaveLength(3);
    expect(all.indexOf("red")).toBeLessThan(all.indexOf("blue"));
    expect(all.indexOf("slam")).toBeLessThan(all.indexOf("versus"));
  });

  it("passes nothing going backwards, when the entrance starts again", () => {
    expect(beatsBetween(5, 0.1, 3)).toEqual([]);
  });

  it("has no tick for a tape with no rows", () => {
    expect(beatTimes(0).some((b) => b.beat === "tick")).toBe(false);
  });
});

describe("storyLines", () => {
  it("says only what was stated", () => {
    expect(storyLines({})).toEqual({ facts: [] });
    expect(storyLines({ gym: "Iron Den" }).facts).toEqual([{ label: "Gym", value: "Iron Den" }]);
  });

  it("cuts a long bio at a word and marks the cut", () => {
    const bio = "word ".repeat(80);
    const story = storyLines({ bio }, 50);
    expect(story.bio!.length).toBeLessThanOrEqual(51);
    expect(story.bio!.endsWith("…")).toBe(true);
    expect(story.bio).not.toMatch(/ …$/);
  });

  it("keeps a short bio whole", () => {
    expect(storyLines({ bio: "  Fights for  the gym.  " }).bio).toBe("Fights for the gym.");
  });
});

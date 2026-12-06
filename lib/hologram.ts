/**
 * The arithmetic behind the live face-off's hologram arena: the entrance as a
 * pure function of seconds, the screen shake and glitches it calls for, how
 * deep each part of a fighter's picture is sculpted, and where everything
 * stands. No three.js and no DOM, so all of it is tested without a browser.
 *
 * Units are the QR code's width, as in lib/qr-pose.ts: the arena is the same
 * whether the code is on a table card or a poster.
 */
import { clamp, easeInCubic, easeOutBack, easeOutCubic, progress } from "@/lib/anim";
import type { Corner } from "@/lib/types";

// ------------------------------------------------------------ the sequence

function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Each beat of the entrance, 0 before it starts and 1 once it has landed. */
export type Arena = {
  /** Gold brackets clamping onto the code. Overshoots. */
  brackets: number;
  /** The scan line's position down the code; past 1 it has gone. */
  scan: number;
  /** House lights down: the room graded dark. */
  lights: number;
  /** The octagon canvas opening out across the table. */
  iris: number;
  /** The show's name written onto the canvas. */
  title: number;
  /** Cage posts risen. */
  posts: number;
  /** The fence's light. */
  fence: number;
  /** Spotlights: 0 sweeping in from outside, 1 settled on the fighters. */
  spots: number;
  /** Each fighter materialising, bottom to top. */
  red: number;
  blue: number;
  /** Turned in to face each other. */
  turn: number;
  /** The stare-down push: 0 apart, 1 squared up. */
  push: number;
  /** The surname walls slamming on behind them. Overshoots. */
  walls: number;
  /** The glass plates at each plinth. */
  plates: number;
  /** The tale of the tape, row by row: row i lands at `tapeRow(i)`. */
  tape: number;
  /** The "V". Overshoots. */
  versus: number;
  /** The idle loop has taken over. */
  idle: number;
};

export const ARENA_SECONDS = 4.6;

/** When each sound and impact lands, in seconds from the start. */
export const ARENA_BEATS = {
  lock: 0,
  scan: 0.1,
  lightsDown: 0.4,
  riser: 0.8,
  red: 2.0,
  blue: 2.5,
  slam: 3.0,
  tape: 3.6,
  versus: 3.65,
} as const;

const TAPE_START = 3.6;
const TAPE_ROW_GAP = 0.16;

export function arenaAt(seconds: number): Arena {
  const t = Math.max(0, seconds);
  return {
    brackets: easeOutBack(progress(t, 0, 0.28)),
    scan: progress(t, 0.1, 0.6) * 1.0001,
    lights: easeInOut(progress(t, 0.4, 1.2)),
    iris: easeOutCubic(progress(t, 0.8, 1.7)),
    title: progress(t, 1.0, 1.8),
    posts: easeOutCubic(progress(t, 1.4, 2.0)),
    fence: progress(t, 1.55, 2.4),
    spots: easeInOut(progress(t, 1.4, 2.7)),
    red: easeOutCubic(progress(t, ARENA_BEATS.red, ARENA_BEATS.red + 0.75)),
    blue: easeOutCubic(progress(t, ARENA_BEATS.blue, ARENA_BEATS.blue + 0.75)),
    turn: easeInOut(progress(t, 3.0, 3.8)),
    push: easeInOut(progress(t, 3.0, 4.6)),
    walls: easeOutBack(progress(t, ARENA_BEATS.slam, ARENA_BEATS.slam + 0.3)),
    plates: easeOutCubic(progress(t, 3.2, 3.65)),
    tape: progress(t, TAPE_START, TAPE_START + 1),
    versus: easeOutBack(progress(t, ARENA_BEATS.versus, ARENA_BEATS.versus + 0.35)),
    idle: progress(t, ARENA_SECONDS, ARENA_SECONDS + 1),
  };
}

/** How far row `index` of the tale of the tape has ticked in, 0 to 1. */
export function tapeRow(seconds: number, index: number): number {
  const start = TAPE_START + index * TAPE_ROW_GAP;
  return easeOutCubic(progress(seconds, start, start + 0.35));
}

const IMPACTS: readonly { at: number; strength: number }[] = [
  { at: ARENA_BEATS.red, strength: 0.8 },
  { at: ARENA_BEATS.blue, strength: 0.8 },
  { at: ARENA_BEATS.slam, strength: 1 },
];
const SHAKE_SECONDS = 0.14;
/** The largest shake, in CSS pixels. Enough to feel, not enough to blur the type. */
export const SHAKE_PX = 5;

/**
 * The screen shake on each impact, in CSS pixels: a sharp jolt that dies away
 * in about a seventh of a second. Deterministic, so a frame is the same frame
 * every time it is drawn.
 */
export function shakeAt(seconds: number): { x: number; y: number; strength: number } {
  let x = 0;
  let y = 0;
  let strength = 0;
  for (const impact of IMPACTS) {
    const since = seconds - impact.at;
    if (since < 0 || since > SHAKE_SECONDS) continue;
    const envelope = impact.strength * Math.pow(1 - since / SHAKE_SECONDS, 2);
    strength = Math.max(strength, envelope);
    x += Math.sin(since * 170 + impact.at * 7) * envelope * SHAKE_PX;
    y += Math.cos(since * 210 + impact.at * 3) * envelope * SHAKE_PX * 0.7;
  }
  return { x, y, strength };
}

function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * The hologram's glitch, 0 to 1: hard while a fighter materialises, then
 * now and again in the idle loop — a tenth of a second roughly every five,
 * at moments that differ between the corners so it never looks scripted.
 */
export function glitchAt(seconds: number, corner: Corner): number {
  const materialise = corner === "red" ? ARENA_BEATS.red : ARENA_BEATS.blue;
  const since = seconds - materialise;
  if (since >= 0 && since < 0.75) {
    return 0.5 + 0.5 * Math.round(hash(Math.floor(since * 24) + (corner === "red" ? 0 : 50)));
  }
  if (seconds < ARENA_SECONDS) return 0;
  const slot = Math.floor(seconds / 0.6) + (corner === "red" ? 0 : 1000);
  if (hash(slot) > 0.07) return 0;
  const within = (seconds % 0.6) / 0.6;
  return within < 0.2 ? 1 - within / 0.2 : 0;
}

/**
 * The idle movement, as a share of the fighter's height: a breath that swells
 * the chest, a lean in, a slight head sway. Out of step between the corners.
 */
export function idleMotion(seconds: number, corner: Corner): { breath: number; sway: number; lean: number } {
  const phase = corner === "red" ? 0 : 1.9;
  return {
    breath: Math.sin((2 * Math.PI * seconds) / 3.6 + phase) * 0.5 + 0.5,
    sway: Math.sin((2 * Math.PI * seconds) / 5.3 + phase * 1.6),
    lean: Math.sin((2 * Math.PI * seconds) / 7.7 + phase * 0.7) * 0.5 + 0.5,
  };
}

// ------------------------------------------------------------ the layout

/** A fighter's bust, from the top of the head to where it dissolves, in code widths. */
export const BUST_HEIGHT = 2.3;
/** Never wider than this, or a wide crop stands a giant across the other corner. */
export const BUST_MAX_WIDTH = 1.7;
/** Each corner's centre from the middle, before and after the stare-down. */
export const CORNER_APART = 1.15;
export const CORNER_CLOSE = 0.95;
/** How far each bust turns in towards the other, in radians (about 22°). */
export const TURN_IN = 0.38;
/** The octagon's corner radius on the table. */
export const OCTAGON_RADIUS = 3.0;

export type Box = { x0: number; y0: number; x1: number; y1: number };

/** The size a bust is drawn at for a picture whose subject has this width over height. */
export function bustSize(subjectAspect: number): { width: number; height: number } {
  const aspect = subjectAspect > 0 && Number.isFinite(subjectAspect) ? subjectAspect : 0.66;
  let height = BUST_HEIGHT;
  let width = height * aspect;
  if (width > BUST_MAX_WIDTH) {
    width = BUST_MAX_WIDTH;
    height = width / aspect;
  }
  return { width, height };
}

/** Where each corner stands along x at a given stage of the push. */
export function cornerX(corner: Corner, push: number): number {
  const x = CORNER_APART + (CORNER_CLOSE - CORNER_APART) * clamp(push, 0, 1);
  return corner === "red" ? -x : x;
}

/** The corners of a regular octagon on the table, flat side towards the viewer. */
export function octagon(radius = OCTAGON_RADIUS): { x: number; z: number }[] {
  return Array.from({ length: 8 }, (_, i) => {
    const angle = Math.PI / 8 + (i * Math.PI) / 4;
    return { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius };
  });
}

/**
 * The share of a tale-of-the-tape bar each corner gets, where both stated a
 * number: proportional to the gap between them, exaggerated so a 3cm reach
 * difference can be seen, and never so lopsided that the shorter bar vanishes.
 */
export function barShares(red: number | undefined, blue: number | undefined): { red: number; blue: number } | null {
  if (!red || !blue || red <= 0 || blue <= 0) return null;
  const ratio = (red - blue) / ((red + blue) / 2);
  const tilt = clamp(ratio * 4, -0.6, 0.6);
  return { red: 0.7 + tilt * 0.5, blue: 0.7 - tilt * 0.5 };
}

// ------------------------------------------------------------ the sculpture

/**
 * The subject's bounding box in a picture's alpha, as shares of the picture,
 * with y down. The whole picture where nothing is transparent.
 */
export function contentBox(alpha: ArrayLike<number>, width: number, height: number, threshold = 0.5): Box {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x]! < threshold) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return { x0: 0, y0: 0, x1: 1, y1: 1 };
  return { x0: x0 / width, y0: y0 / height, x1: (x1 + 1) / width, y1: (y1 + 1) / height };
}

/** One-dimensional squared distance transform (Felzenszwalb and Huttenlocher). */
function edt1d(f: Float64Array, n: number, out: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    while (s <= z[k]!) {
      k--;
      s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    out[q] = (q - v[k]!) * (q - v[k]!) + f[v[k]!]!;
  }
}

/**
 * Each pixel's distance, in pixels, to the nearest pixel outside the subject.
 *
 * The picture's top and sides count as outside. Its foot does not when
 * `openFoot` is set: a waist-up photograph is cut there, not shaped there, and
 * treating the cut as an edge would sculpt the torso into a wedge.
 */
export function distanceToEdge(
  alpha: ArrayLike<number>,
  width: number,
  height: number,
  { threshold = 0.5, openFoot = true } = {},
): Float32Array {
  const pad = openFoot ? Math.ceil(height / 2) : 0;
  const h = height + pad;
  const size = Math.max(width, h) + 2;
  const grid = new Float64Array(width * h);
  const BIG = 1e12;
  for (let y = 0; y < h; y++) {
    const source = Math.min(y, height - 1);
    for (let x = 0; x < width; x++) {
      grid[y * width + x] = alpha[source * width + x]! >= threshold ? BIG : 0;
    }
  }
  const f = new Float64Array(size + 2);
  const out = new Float64Array(size + 2);
  const v = new Int32Array(size + 2);
  const z = new Float64Array(size + 3);
  // Columns, with a border of "outside" above (and below, unless open).
  for (let x = 0; x < width; x++) {
    const n = h + 2;
    f[0] = 0;
    for (let y = 0; y < h; y++) f[y + 1] = grid[y * width + x]!;
    f[n - 1] = openFoot ? BIG : 0;
    edt1d(f, n, out, v, z);
    for (let y = 0; y < h; y++) grid[y * width + x] = out[y + 1]!;
  }
  // Rows, with a border of "outside" either side.
  for (let y = 0; y < h; y++) {
    const n = width + 2;
    f[0] = 0;
    for (let x = 0; x < width; x++) f[x + 1] = grid[y * width + x]!;
    f[n - 1] = 0;
    edt1d(f, n, out, v, z);
    for (let x = 0; x < width; x++) grid[y * width + x] = out[x + 1]!;
  }
  const result = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) result[i] = Math.sqrt(Math.min(grid[i]!, BIG));
  return result;
}

/** A separable box blur, `passes` times over (three passes is close to a Gaussian). */
export function boxBlur(values: Float32Array, width: number, height: number, radius: number, passes = 2): Float32Array {
  let a = Float32Array.from(values);
  let b = new Float32Array(values.length);
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return a;
  for (let pass = 0; pass < passes; pass++) {
    for (let y = 0; y < height; y++) {
      let sum = 0;
      for (let x = -r; x <= r; x++) sum += a[y * width + clamp(x, 0, width - 1)]!;
      for (let x = 0; x < width; x++) {
        b[y * width + x] = sum / (2 * r + 1);
        sum += a[y * width + Math.min(x + r + 1, width - 1)]! - a[y * width + Math.max(x - r, 0)]!;
      }
    }
    [a, b] = [b, a];
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += a[clamp(y, 0, height - 1) * width + x]!;
      for (let y = 0; y < height; y++) {
        b[y * width + x] = sum / (2 * r + 1);
        sum += a[Math.min(y + r + 1, height - 1) * width + x]! - a[Math.max(y - r, 0) * width + x]!;
      }
    }
    [a, b] = [b, a];
  }
  return a;
}

export type ReliefOptions = {
  /** Where the subject is solid: the cutout's alpha, or a soft oval for a photograph. */
  alpha: ArrayLike<number>;
  /** Luminance 0–1, for the fine relief of a face and muscle. */
  luminance: ArrayLike<number>;
  width: number;
  height: number;
  /** How much the picture's light and shade lifts the surface, against the silhouette's 1. */
  detail?: number;
  openFoot?: boolean;
};

/**
 * How far each pixel of a fighter's picture stands out of the bust, 0 at the
 * silhouette and about 1 at its thickest.
 *
 * Mostly inflation: the distance to the silhouette's edge, given a rounded
 * profile (a circle's cross-section rather than a cone's), so the torso swells
 * like a body and the head like a head. On top of that a little of the
 * picture's own shading, band-passed so it lifts a nose and a jaw and the line
 * of a chest without tilting the whole bust towards the light. Nothing is
 * known about the fighter's real shape, so it is a sculpture of the picture,
 * and the edge always comes back to zero so the silhouette never tears.
 */
export function reliefDepth({ alpha, luminance, width, height, detail = 0.16, openFoot = true }: ReliefOptions): Float32Array {
  const distance = distanceToEdge(alpha, width, height, { openFoot });
  let peak = 0;
  for (let i = 0; i < distance.length; i++) peak = Math.max(peak, distance[i]!);
  // The profile's radius, just short of the deepest point, so the chest tops
  // out as a broad dome rather than a ridge and a narrower head stays rounder.
  const radius = Math.max(1, peak * 0.85);
  const solid = new Float32Array(width * height);
  const lum = new Float32Array(width * height);
  for (let i = 0; i < solid.length; i++) {
    const s = Math.min(distance[i]! / radius, 1);
    solid[i] = Math.sqrt(Math.max(0, 1 - (1 - s) * (1 - s)));
    lum[i] = luminance[i]!;
  }
  const fine = boxBlur(lum, width, height, Math.max(1, width / 96));
  const broad = boxBlur(lum, width, height, Math.max(2, width / 14));
  const smooth = boxBlur(solid, width, height, Math.max(1, width / 80));
  const depth = new Float32Array(width * height);
  for (let i = 0; i < depth.length; i++) {
    const inside = Math.min(1, distance[i]! / Math.max(1, width / 40));
    const relief = clamp((fine[i]! - broad[i]!) * 2.2, -0.5, 0.5);
    depth[i] = Math.max(0, smooth[i]! * Math.min(1, solid[i]! * 4) + relief * detail * inside);
  }
  return depth;
}

/**
 * A soft oval for a photograph with no cutout: solid round the face and
 * shoulders, gone before the rectangle's edges, so the bust is never a
 * picture frame. Off-centre upwards, where a portrait keeps the face.
 */
export function photoMask(width: number, height: number): Float32Array {
  const mask = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width - 0.5;
      const v = (y + 0.5) / height - 0.42;
      const r = Math.hypot(u / 0.4, v / 0.58);
      mask[y * width + x] = 1 - easeInCubic(clamp((r - 0.5) / 0.45, 0, 1));
    }
  }
  return mask;
}

/** Whether a picture's alpha has a subject cut out of it, rather than being a filled rectangle. */
export function hasCutout(alpha: ArrayLike<number>): boolean {
  let clear = 0;
  for (let i = 0; i < alpha.length; i++) if (alpha[i]! < 0.5) clear++;
  return alpha.length > 0 && clear / alpha.length > 0.05;
}

/**
 * What the projector lens over the code says: the show's initials, with any
 * number kept whole. "Cage County 12" is CC12. Never EventIQ: the lens sits
 * in the middle of the promoter's own show.
 */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  let letters = "";
  let number = "";
  for (const word of words) {
    if (/^\d+$/.test(word)) number = word;
    else if (/[\p{L}]/u.test(word)) letters += word.match(/[\p{L}]/u)![0]!.toUpperCase();
  }
  return letters.slice(0, 3) + number.slice(0, 4);
}

/** The span the arena is composed to fill across the screen: both corners and their plates. */
export const ARENA_SPAN = 3.4;

/**
 * How big to build the arena for a phone held this far from the code, so the
 * fighters fill the screen rather than overflowing it or standing as specks.
 * Chosen once as the entrance starts and then left alone: a hologram that
 * grew as the phone came closer would not feel like a thing on the table.
 *
 * `distance` is in code widths; `visibleAspect` is the screen's width over
 * the camera picture's height, since a cover-fitted picture runs off the
 * sides of a phone held upright.
 */
export function arenaScale(distance: number, verticalFovDeg: number, visibleAspect: number): number {
  if (!(distance > 0) || !(verticalFovDeg > 0) || !(visibleAspect > 0)) return 1;
  const visibleWidth = 2 * distance * Math.tan((verticalFovDeg * Math.PI) / 360) * visibleAspect;
  return clamp((visibleWidth * 0.88) / ARENA_SPAN, 0.3, 1.4);
}

export type Beat = "lock" | "scan" | "lightsDown" | "riser" | "red" | "blue" | "slam" | "tick" | "versus";

/** When each sound lands: the entrance's beats, and a tick for each row of the tape. */
export function beatTimes(rows: number): { at: number; beat: Beat }[] {
  const beats: { at: number; beat: Beat }[] = [
    { at: ARENA_BEATS.lock, beat: "lock" },
    { at: ARENA_BEATS.scan, beat: "scan" },
    { at: ARENA_BEATS.lightsDown, beat: "lightsDown" },
    { at: ARENA_BEATS.riser, beat: "riser" },
    { at: ARENA_BEATS.red, beat: "red" },
    { at: ARENA_BEATS.blue, beat: "blue" },
    { at: ARENA_BEATS.slam, beat: "slam" },
    { at: ARENA_BEATS.versus, beat: "versus" },
  ];
  for (let i = 0; i < rows; i++) beats.push({ at: TAPE_START + i * TAPE_ROW_GAP + 0.05, beat: "tick" });
  return beats.sort((a, b) => a.at - b.at);
}

/**
 * The beats passed between two moments of the entrance, for the sound to
 * play. Going backwards — the entrance starting again — passes nothing; the
 * next frame starts counting from the new beginning.
 */
export function beatsBetween(from: number, to: number, rows: number): Beat[] {
  if (to <= from) return [];
  return beatTimes(rows)
    .filter((beat) => (from < 0 ? beat.at >= 0 : beat.at > from) && beat.at <= to)
    .map((beat) => beat.beat);
}

/**
 * What a fighter's card says when they are tapped: where they fight out of,
 * and the reason to root for them in their own words, cut at a word so it
 * fits on glass. Only what was stated, and a fighter who stated little gets a
 * shorter card, never a card listing what is missing.
 */
export function storyLines(
  fighter: { gym?: string; hometown?: string; record?: string; bio?: string },
  maxBio = 150,
): { facts: { label: string; value: string }[]; bio?: string } {
  const facts: { label: string; value: string }[] = [];
  if (fighter.record) facts.push({ label: "Record", value: fighter.record });
  if (fighter.gym) facts.push({ label: "Gym", value: fighter.gym });
  if (fighter.hometown) facts.push({ label: "From", value: fighter.hometown });
  const text = fighter.bio?.replace(/\s+/g, " ").trim();
  if (!text) return { facts };
  if (text.length <= maxBio) return { facts, bio: text };
  const cut = text.slice(0, maxBio);
  const space = cut.lastIndexOf(" ");
  return { facts, bio: `${(space > maxBio * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…` };
}

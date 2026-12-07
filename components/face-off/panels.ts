/**
 * The hologram's type, drawn to canvases in the app's own fonts and hung in
 * the scene as textures. Browser only.
 *
 * Every line here is something the card actually states. A side of the tale
 * of the tape nobody filled in is drawn as nothing, never a dash, and the
 * sponsor's name is set in our type, never generated as artwork.
 */
import * as THREE from "three";
import type { AppFonts } from "@/components/face-off/canvas";
import { barShares, initialsOf, storyLines } from "@/lib/hologram";
import type { FaceOffBout, FaceOffFighter } from "@/lib/face-off";

export const COLOURS = {
  red: "#ff3341",
  redDeep: "#e8121f",
  blue: "#3a8dff",
  blueDeep: "#1668f0",
  gold: "#f0c04a",
  chalk: "#f4f5f7",
  ash: "#9aa1ad",
} as const;

export type Fonts = AppFonts;

function canvas(width: number, height: number) {
  const element = document.createElement("canvas");
  element.width = width;
  element.height = height;
  return { element, context: element.getContext("2d")! };
}

function texture(element: HTMLCanvasElement, renderer: THREE.WebGLRenderer) {
  const map = new THREE.CanvasTexture(element);
  map.colorSpace = THREE.NoColorSpace;
  map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  return map;
}

/** Shrinks a font size until the text fits the width. */
function fit(context: CanvasRenderingContext2D, text: string, font: (size: number) => string, start: number, width: number) {
  let size = start;
  context.font = font(size);
  while (size > 8 && context.measureText(text).width > width) {
    size -= 4;
    context.font = font(size);
  }
  return size;
}

function spaced(context: CanvasRenderingContext2D, text: string, x: number, y: number, spacing: number, align: "left" | "right" | "center") {
  const chars = [...text];
  const total = chars.reduce((sum, c) => sum + context.measureText(c).width, 0) + spacing * (chars.length - 1);
  let at = align === "left" ? x : align === "right" ? x - total : x - total / 2;
  const saved = context.textAlign;
  context.textAlign = "left";
  for (const c of chars) {
    context.fillText(c, at, y);
    at += context.measureText(c).width + spacing;
  }
  context.textAlign = saved;
}

export type Panel = { map: THREE.Texture; aspect: number };

/**
 * The surname as a wall of light behind its fighter, the way a broadcast
 * graphic sits behind a walkout. Drawn bright on black for additive blending,
 * with fine dark lines through it so it reads as an LED wall, not a sticker.
 */
export function surnameWall(fighter: FaceOffFighter, fonts: Fonts, renderer: THREE.WebGLRenderer): Panel {
  const W = 2048;
  const H = 560;
  const { element, context } = canvas(W, H);
  const text = fighter.last.toUpperCase();
  const red = fighter.corner === "red";
  const size = fit(context, text, (s) => `${s}px ${fonts.display}`, 470, W - 120);
  context.textBaseline = "alphabetic";
  context.textAlign = "center";
  const y = H / 2 + size * 0.36;
  const gradient = context.createLinearGradient(0, H / 2 - size * 0.4, 0, H / 2 + size * 0.4);
  gradient.addColorStop(0, red ? "#ffb0a8" : "#a9c8ff");
  gradient.addColorStop(0.3, red ? COLOURS.red : COLOURS.blue);
  gradient.addColorStop(1, red ? "#7a0910" : "#0b2f75");
  // No glow drawn in: the bloom makes one, and a second one here only softens the letters' edges.
  context.fillStyle = gradient;
  context.fillText(text, W / 2, y);
  // Scan lines cut through the letters.
  context.globalCompositeOperation = "destination-out";
  context.fillStyle = "rgba(0,0,0,0.38)";
  for (let line = 0; line < H; line += 9) context.fillRect(0, line, W, 2);
  context.globalCompositeOperation = "source-over";
  return { map: texture(element, renderer), aspect: W / H };
}

/**
 * The glass plate at a fighter's plinth: the corner, the first name, the
 * nickname and the record, as far as each was stated. Dark glass, so it is
 * drawn with ordinary blending and reads over a bright table as well as a dark one.
 */
export function namePlate(fighter: FaceOffFighter, fonts: Fonts, renderer: THREE.WebGLRenderer): Panel {
  const W = 1024;
  const H = 400;
  const { element, context } = canvas(W, H);
  const red = fighter.corner === "red";
  const colour = red ? COLOURS.red : COLOURS.blue;
  const r = 28;
  const pad = 14;
  context.beginPath();
  context.roundRect(pad, pad, W - pad * 2, H - pad * 2, r);
  const glass = context.createLinearGradient(0, 0, 0, H);
  glass.addColorStop(0, "rgba(22,26,34,0.86)");
  glass.addColorStop(1, "rgba(6,7,10,0.78)");
  context.fillStyle = glass;
  context.fill();
  context.lineWidth = 3;
  context.strokeStyle = "rgba(255,255,255,0.22)";
  context.stroke();
  // The corner's colour along the edge nearest the other fighter.
  context.save();
  context.clip();
  context.fillStyle = colour;
  if (red) context.fillRect(W - pad - 12, pad, 12, H - pad * 2);
  else context.fillRect(pad, pad, 12, H - pad * 2);
  const sheen = context.createLinearGradient(0, pad, 0, pad + 90);
  sheen.addColorStop(0, "rgba(255,255,255,0.12)");
  sheen.addColorStop(1, "rgba(255,255,255,0)");
  context.fillStyle = sheen;
  context.fillRect(pad, pad, W - pad * 2, 90);
  context.restore();

  const left = red ? 60 : 72;
  const right = W - (red ? 72 : 60);
  context.textBaseline = "alphabetic";
  context.fillStyle = colour;
  context.font = `500 34px ${fonts.mono}`;
  spaced(context, red ? "RED CORNER" : "BLUE CORNER", left, 82, 8, "left");

  const first = (fighter.lead ?? fighter.name).toUpperCase();
  const record = fighter.record;
  context.font = `92px ${fonts.display}`;
  const recordWidth = record ? (context.measureText(record).width + 40) : 0;
  const nameSize = fit(context, first, (s) => `${s}px ${fonts.display}`, 150, right - left - recordWidth);
  context.fillStyle = COLOURS.chalk;
  context.textAlign = "left";
  context.fillText(first, left, 100 + nameSize * 0.92);

  if (record) {
    context.font = `92px ${fonts.display}`;
    context.textAlign = "right";
    context.fillStyle = COLOURS.gold;
    context.fillText(record, right, 100 + nameSize * 0.92);
    context.font = `500 26px ${fonts.mono}`;
    context.fillStyle = COLOURS.ash;
    spaced(context, "RECORD", right, 82, 6, "right");
  }
  if (fighter.nickname) {
    context.textAlign = "left";
    context.fillStyle = COLOURS.gold;
    fit(context, `“${fighter.nickname}”`, (s) => `italic 500 ${s}px ${fonts.sans}`, 58, right - left);
    context.fillText(`“${fighter.nickname}”`, left, H - 54);
  } else if (fighter.gym) {
    context.textAlign = "left";
    context.fillStyle = COLOURS.ash;
    fit(context, fighter.gym.toUpperCase(), (s) => `500 ${s}px ${fonts.sans}`, 46, right - left);
    context.fillText(fighter.gym.toUpperCase(), left, H - 54);
  }
  return { map: texture(element, renderer), aspect: W / H };
}

export type TapeLayout = Panel & {
  /** Each row's band down the panel, as shares of its height from the top. */
  rows: { top: number; bottom: number; bar: number; red?: number; blue?: number }[];
};

/**
 * The tale of the tape down the middle: the weight they are making, then
 * record, height and reach as far as either corner stated them. Bars only
 * where both gave a number. The shader ticks each row in; this is the still.
 */
export function tapePanel(bout: FaceOffBout, fonts: Fonts, renderer: THREE.WebGLRenderer): TapeLayout {
  const W = 1024;
  const header = 230;
  const rowHeight = 168;
  const H = header + rowHeight * bout.rows.length + 40;
  const { element, context } = canvas(W, H);
  const pad = 10;
  context.beginPath();
  context.roundRect(pad, pad, W - pad * 2, H - pad * 2, 30);
  const glass = context.createLinearGradient(0, 0, 0, H);
  glass.addColorStop(0, "rgba(18,21,28,0.99)");
  glass.addColorStop(1, "rgba(5,6,9,0.97)");
  context.fillStyle = glass;
  context.fill();
  context.lineWidth = 3;
  context.strokeStyle = "rgba(240,192,74,0.55)";
  context.stroke();

  context.textBaseline = "alphabetic";
  context.textAlign = "center";
  context.fillStyle = COLOURS.gold;
  context.font = `500 36px ${fonts.mono}`;
  spaced(context, "TALE OF THE TAPE", W / 2, 88, 10, "center");
  context.fillStyle = COLOURS.chalk;
  context.font = `104px ${fonts.display}`;
  context.fillText(bout.weight.toUpperCase(), W / 2, 196);

  const rows: TapeLayout["rows"] = [];
  bout.rows.forEach((row, i) => {
    const top = header + i * rowHeight;
    context.strokeStyle = "rgba(255,255,255,0.1)";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(60, top + 4);
    context.lineTo(W - 60, top + 4);
    context.stroke();
    const baseline = top + 104;
    context.font = `500 32px ${fonts.mono}`;
    context.fillStyle = COLOURS.ash;
    spaced(context, row.label.toUpperCase(), W / 2, baseline - 18, 6, "center");
    context.font = `92px ${fonts.display}`;
    if (row.red) {
      context.textAlign = "left";
      context.fillStyle = row.leader === "red" ? COLOURS.red : COLOURS.chalk;
      context.fillText(row.red, 64, baseline);
    }
    if (row.blue) {
      context.textAlign = "right";
      context.fillStyle = row.leader === "blue" ? COLOURS.blue : COLOURS.chalk;
      context.fillText(row.blue, W - 64, baseline);
    }
    context.textAlign = "center";
    const shares = barShares(row.redValue, row.blueValue);
    const barY = top + 128;
    if (shares) {
      const half = W / 2 - 70;
      context.fillStyle = "rgba(255,255,255,0.08)";
      context.fillRect(70, barY, W - 140, 16);
      context.fillStyle = COLOURS.red;
      context.fillRect(W / 2 - half * shares.red, barY, half * shares.red - 6, 16);
      context.fillStyle = COLOURS.blue;
      context.fillRect(W / 2 + 6, barY, half * shares.blue - 6, 16);
    }
    rows.push({
      top: top / H,
      bottom: (top + rowHeight) / H,
      bar: (barY + 8) / H,
      ...(shares ? { red: shares.red, blue: shares.blue } : {}),
    });
  });
  return { map: texture(element, renderer), aspect: W / H, rows };
}

/** Wraps text into lines no wider than `width`, at most `max` of them. */
function wrap(context: CanvasRenderingContext2D, text: string, width: number, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (context.measureText(next).width <= width || !line) line = next;
    else {
      lines.push(line);
      line = word;
      if (lines.length === max) break;
    }
  }
  if (lines.length < max && line) lines.push(line);
  return lines;
}

/**
 * The card a tapped fighter opens: their name, where they fight out of and
 * their own words, the reason to root for them. Only what they stated; a
 * fighter who wrote nothing gets a shorter card, never an empty field.
 */
export function storyCard(fighter: FaceOffFighter, fonts: Fonts, renderer: THREE.WebGLRenderer): Panel {
  const W = 1024;
  const story = storyLines(fighter);
  const probe = canvas(1, 1).context;
  probe.font = `italic 500 46px ${fonts.sans}`;
  const bio = story.bio ? wrap(probe, `“${story.bio}”`, W - 140, 5) : [];
  const H = 260 + story.facts.length * 78 + (bio.length ? bio.length * 60 + 50 : 0) + 30;
  const { element, context } = canvas(W, H);
  const red = fighter.corner === "red";
  const colour = red ? COLOURS.red : COLOURS.blue;
  context.beginPath();
  context.roundRect(10, 10, W - 20, H - 20, 30);
  const glass = context.createLinearGradient(0, 0, 0, H);
  glass.addColorStop(0, "rgba(16,19,26,0.95)");
  glass.addColorStop(1, "rgba(5,6,9,0.92)");
  context.fillStyle = glass;
  context.fill();
  context.lineWidth = 4;
  context.strokeStyle = colour;
  context.stroke();

  context.textBaseline = "alphabetic";
  context.textAlign = "left";
  context.fillStyle = colour;
  context.font = `500 32px ${fonts.mono}`;
  spaced(context, red ? "RED CORNER" : "BLUE CORNER", 70, 86, 8, "left");
  context.fillStyle = COLOURS.chalk;
  const name = fighter.name.toUpperCase();
  const size = fit(context, name, (s) => `${s}px ${fonts.display}`, 112, W - 140);
  context.fillText(name, 70, 96 + size);
  if (fighter.nickname) {
    context.fillStyle = COLOURS.gold;
    context.font = `italic 500 44px ${fonts.sans}`;
    context.fillText(`“${fighter.nickname}”`, 70, 160 + size);
  }
  let y = 250;
  for (const fact of story.facts) {
    context.font = `500 28px ${fonts.mono}`;
    context.fillStyle = COLOURS.ash;
    spaced(context, fact.label.toUpperCase(), 70, y, 6, "left");
    context.fillStyle = COLOURS.chalk;
    context.textAlign = "right";
    fit(context, fact.value, (s) => `500 ${s}px ${fonts.sans}`, 50, W - 420);
    context.fillText(fact.value, W - 70, y + 4);
    context.textAlign = "left";
    y += 78;
  }
  if (bio.length) {
    y += 30;
    context.fillStyle = COLOURS.chalk;
    context.font = `italic 500 46px ${fonts.sans}`;
    for (const line of bio) {
      context.fillText(line, 70, y);
      y += 60;
    }
  }
  return { map: texture(element, renderer), aspect: W / H };
}

/** The gold "V", glowing. */
export function versusMark(fonts: Fonts, renderer: THREE.WebGLRenderer): Panel {
  const S = 512;
  const { element, context } = canvas(S, S);
  context.textAlign = "center";
  context.textBaseline = "alphabetic";
  context.font = `400px ${fonts.display}`;
  context.shadowColor = COLOURS.gold;
  context.shadowBlur = 38;
  const gradient = context.createLinearGradient(0, 80, 0, 440);
  gradient.addColorStop(0, "#fff6d8");
  gradient.addColorStop(0.45, COLOURS.gold);
  gradient.addColorStop(1, "#a8740f");
  context.fillStyle = gradient;
  context.fillText("V", S / 2, 410);
  context.shadowBlur = 0;
  context.fillText("V", S / 2, 410);
  return { map: texture(element, renderer), aspect: 1 };
}

/** Half the width of the table artwork, in code widths. */
export const ART_HALF = 3.4;

/**
 * Everything painted onto the table as light, one layer per channel so the
 * shader can bring each in on its own beat: red the canvas markings, green
 * the show's name, blue the bout sponsor, alpha the initials on the lens.
 * The canvas's top is the far side of the table, so it all reads the right
 * way up to whoever is holding the phone.
 */
/**
 * How far towards the viewer the show's name and the sponsor's are painted.
 * Close in behind the tale of the tape: any nearer the canvas's edge and, with
 * the code in the middle of the picture, they sit under the page's own controls.
 */
const TITLE_Z = 1.22;
const SPONSOR_Z = 1.5;

export function tableArt(eventName: string, sponsor: string | undefined, fonts: Fonts, renderer: THREE.WebGLRenderer): THREE.Texture {
  const S = 1024;
  const scale = S / (ART_HALF * 2);
  const at = (x: number, z: number) => [S / 2 + x * scale, S / 2 + z * scale] as const;
  const layer = (draw: (context: CanvasRenderingContext2D) => void) => {
    const { context } = canvas(S, S);
    context.fillStyle = "#000";
    context.fillRect(0, 0, S, S);
    context.fillStyle = "#fff";
    context.strokeStyle = "#fff";
    context.textAlign = "center";
    context.textBaseline = "middle";
    draw(context);
    return context.getImageData(0, 0, S, S).data;
  };

  const markings = layer((context) => {
    const [cx, cy] = at(0, 0);
    context.lineWidth = 2.5;
    context.globalAlpha = 0.7;
    context.beginPath();
    context.arc(cx, cy, 1.15 * scale, 0, Math.PI * 2);
    context.stroke();
    context.globalAlpha = 0.35;
    context.setLineDash([6, 10]);
    context.beginPath();
    context.arc(cx, cy, 2.05 * scale, 0, Math.PI * 2);
    context.stroke();
    context.setLineDash([]);
    context.globalAlpha = 0.28;
    for (let i = 0; i < 8; i++) {
      const angle = (i * Math.PI) / 4;
      context.beginPath();
      context.moveTo(cx + Math.cos(angle) * 1.25 * scale, cy + Math.sin(angle) * 1.25 * scale);
      context.lineTo(cx + Math.cos(angle) * 2.6 * scale, cy + Math.sin(angle) * 2.6 * scale);
      context.stroke();
    }
    context.globalAlpha = 1;
  });

  const title = layer((context) => {
    const text = eventName.toUpperCase();
    const [x, y] = at(0, TITLE_Z);
    fit(context, text, (s) => `${s}px ${fonts.display}`, 0.2 * scale, 1.8 * scale);
    context.fillText(text, x, y);
  });

  const presented = layer((context) => {
    if (!sponsor) return;
    const [x, y] = at(0, SPONSOR_Z);
    context.font = `500 ${Math.round(0.07 * scale)}px ${fonts.mono}`;
    spaced(context, "PRESENTED BY", x, y - 0.14 * scale, 0.028 * scale, "center");
    fit(context, sponsor.toUpperCase(), (s) => `${s}px ${fonts.display}`, 0.19 * scale, 1.8 * scale);
    context.fillText(sponsor.toUpperCase(), x, y + 0.04 * scale);
  });

  const lens = layer((context) => {
    const text = initialsOf(eventName);
    if (!text) return;
    const [x, y] = at(0, 0);
    fit(context, text, (s) => `${s}px ${fonts.display}`, 0.3 * scale, 0.56 * scale);
    context.fillText(text, x, y + 0.01 * scale);
  });

  // Packed by hand: a canvas would premultiply by the alpha layer and lose the
  // other three wherever the lens has no lettering. Rows run bottom up in a
  // texture, so the canvas's top becomes the far side.
  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    const from = y * S * 4;
    const to = (S - 1 - y) * S * 4;
    for (let x = 0; x < S * 4; x += 4) {
      data[to + x] = markings[from + x]!;
      data[to + x + 1] = title[from + x]!;
      data[to + x + 2] = presented[from + x]!;
      data[to + x + 3] = lens[from + x]!;
    }
  }
  const map = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  map.colorSpace = THREE.NoColorSpace;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  map.needsUpdate = true;
  return map;
}

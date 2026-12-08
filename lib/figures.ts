/**
 * Which fighters have a full figure for the live face-off, and what each one
 * is doing at any moment. No three.js and no DOM.
 *
 * A figure is a rigged, textured body made by hand for one fighter
 * (scripts/figures, HANDOVER 10b). There are two, both invented people on the
 * demo card. Everyone else is a bust sculpted in the browser from their
 * picture, as before, and a bout only uses figures when both corners have one:
 * a body squared up to a floating bust would be worse than two busts.
 */
import type { Corner } from "@/lib/types";

/** Keyed by the fighter's id, which the seed sets and production shares. */
const FIGURES: Readonly<Record<string, string>> = {
  "callum-reeves": "/face-off/figures/callum-reeves.glb",
  "dre-osei": "/face-off/figures/dre-osei.glb",
};

/** The figure's file for a fighter, where one has been made. */
export function figureFor(fighterId: string): string | undefined {
  return Object.hasOwn(FIGURES, fighterId) ? FIGURES[fighterId] : undefined;
}

/** Both files, or nothing: a bout stands figures up only when both corners have one. */
export function figuresFor(bout: { red: { id: string }; blue: { id: string } }): { red: string; blue: string } | null {
  const red = figureFor(bout.red.id);
  const blue = figureFor(bout.blue.id);
  return red && blue ? { red, blue } : null;
}

/** A figure's height on the card, in code widths, for the taller of the two. At 2.3 a figure stood a quarter of a phone's height in the camera view and its face did not read. */
export const FIGURE_HEIGHT = 3.0;
/** How far each figure's root stands from the middle, in metres of the fighter's own scale. */
export const FIGURE_APART_M = 0.74;
/** How far each is turned open towards the spectator, in radians, so the faces read. */
export const FIGURE_OPEN = 0.3;

export type FigureClip = "Idle" | "StepIn" | "Stare" | "StepBack";

/** How long each of a figure's clips runs, in seconds, as read from its file. */
export type ClipSeconds = Record<FigureClip, number>;

/** When each corner leaves its bounce and steps in, on the entrance's clock. Never together. */
export const STEP_IN_AT: Record<Corner, number> = { red: 3.0, blue: 3.25 };

/** Loops of the stare-down before stepping back out, and of the bounce before stepping in again. */
const STARE_LOOPS = 2;
const IDLE_LOOPS = 3;

/**
 * The clip a figure is in and how far through it, as a pure function of the
 * entrance's clock, so a frozen moment is the same pose every time it is drawn.
 *
 * The clips were made to meet: the bounce's first pose is where the step in
 * starts, the step in ends on the stare-down's first pose, and the step back
 * returns to the bounce. So the chain is cut together, never blended, and it
 * is timed backwards from the step in so the bounce is always on its first
 * pose at the moment it is left.
 */
export function figureClipAt(seconds: number, corner: Corner, clips: ClipSeconds): { clip: FigureClip; time: number } {
  const stepAt = STEP_IN_AT[corner];
  const wrap = (t: number, length: number) => ((t % length) + length) % length;
  if (!(seconds >= stepAt)) return { clip: "Idle", time: wrap((Number.isFinite(seconds) ? seconds : 0) - stepAt, clips.Idle) };
  let t = seconds - stepAt;
  if (t < clips.StepIn) return { clip: "StepIn", time: t };
  t -= clips.StepIn;
  const stare = clips.Stare * STARE_LOOPS;
  const idle = clips.Idle * IDLE_LOOPS;
  t = wrap(t, stare + clips.StepBack + idle + clips.StepIn);
  if (t < stare) return { clip: "Stare", time: wrap(t, clips.Stare) };
  t -= stare;
  if (t < clips.StepBack) return { clip: "StepBack", time: t };
  t -= clips.StepBack;
  if (t < idle) return { clip: "Idle", time: wrap(t, clips.Idle) };
  return { clip: "StepIn", time: t - idle };
}

import { boutsRunning, featuredBout, fighterOf, type Card } from "@/lib/card";
import { portraitOf, type Portrait } from "@/lib/portrait";
import {
  boutBillingLabel,
  boutClassLine,
  formatRecord,
  lastName,
  leadName,
  weightLabel,
} from "@/lib/tape";
import type { Bout, Corner, Fighter } from "@/lib/types";

/** A portrait there is something in. The face-off never stands a plate up. */
export type FaceOffPortrait = Exclude<Portrait, { kind: "plate" }>;

export type FaceOffFighter = {
  id: string;
  corner: Corner;
  name: string;
  /** The small line above the surname, where there is one. */
  lead?: string;
  last: string;
  nickname?: string;
  /** As stated on the tale of the tape. Nothing is life size without it. */
  heightCm?: number;
  /** The record as printed, where there is one. */
  record?: string;
  /** Only what the fighter or promoter actually stated, in the order it is printed. */
  stats: string[];
  portrait: FaceOffPortrait;
};

export type FaceOffBout = {
  number: number;
  label: string;
  classLine: string;
  red: FaceOffFighter;
  blue: FaceOffFighter;
};

/**
 * Record, then height, then the weight they are making. Each only where it was
 * stated: a missing record is not a debut (`formatRecord` holds that line) and a
 * missing height is left out rather than written up as something to follow,
 * because a label floating beside somebody in front of their friends is the last
 * place to point out what they did not send.
 */
export function faceOffStats(fighter: Fighter, bout: Bout): string[] {
  const stats: string[] = [];
  const record = formatRecord(fighter);
  if (record) stats.push(record);
  const size = [fighter.heightCm ? `${fighter.heightCm}cm` : null, weightLabel(bout.weightKg)]
    .filter(Boolean)
    .join(" · ");
  stats.push(size);
  return stats;
}

function faceOffFighter(fighter: Fighter, corner: Corner, bout: Bout): FaceOffFighter | null {
  const portrait = portraitOf(fighter);
  if (portrait.kind === "plate") return null;
  return {
    id: fighter.id,
    corner,
    name: fighter.name,
    lead: leadName(fighter),
    last: lastName(fighter),
    nickname: fighter.nickname,
    heightCm: fighter.heightCm,
    record: formatRecord(fighter),
    stats: faceOffStats(fighter, bout),
    portrait,
  };
}

/**
 * The bouts that can be staged as a face-off, main event first.
 *
 * Both corners need a picture of themselves. A bout where one fighter has sent a
 * photograph and the other has not is left off rather than staged with a blank
 * opposite somebody — that would be the one fighter on the card made to look as
 * though they had not turned up. Withdrawn bouts are not staged at all.
 */
export function faceOffBouts(card: Card): FaceOffBout[] {
  const featured = featuredBout(card);
  const ordered = boutsRunning(card).sort((a, b) =>
    a === featured ? -1 : b === featured ? 1 : 0,
  );

  const staged: FaceOffBout[] = [];
  for (const bout of ordered) {
    const red = faceOffFighter(fighterOf(card, bout.redId), "red", bout);
    const blue = faceOffFighter(fighterOf(card, bout.blueId), "blue", bout);
    if (!red || !blue) continue;
    staged.push({
      number: bout.number,
      label: boutBillingLabel(bout),
      classLine: boutClassLine(bout),
      red,
      blue,
    });
  }
  return staged;
}

/** Whether a bout gets a face-off link on the programme. The same rule as above. */
export function hasFaceOff(card: Card, bout: Bout): boolean {
  if (bout.cancelled) return false;
  const red = card.fighters[bout.redId];
  const blue = card.fighters[bout.blueId];
  return !!red && !!blue && portraitOf(red).kind !== "plate" && portraitOf(blue).kind !== "plate";
}

/** Where the bout a link asked for is in the list, or the main event. */
export function startingIndex(bouts: readonly FaceOffBout[], requested: string | undefined): number {
  const number = Number(requested);
  const at = bouts.findIndex((bout) => bout.number === number);
  return at >= 0 ? at : 0;
}

/** The next or previous bout, round the card in either direction. */
export function stepIndex(index: number, delta: number, length: number): number {
  if (length <= 0) return 0;
  return (((index + delta) % length) + length) % length;
}

/**
 * The printed artwork and its compiled target, by show.
 *
 * Static, because both files are made together by scripts/face-off-target.mjs
 * and committed: the target describes exactly the pixels on the printed card, so
 * it is not something a promoter can upload yet. A show not listed here still
 * gets the face-off on screen and the selfie; it just has no card to point at.
 */
export const FACE_OFF_TARGETS: Readonly<Record<string, { image: string; mind: string }>> = {
  "cage-county-12": {
    image: "/face-off/cage-county-12.webp",
    mind: "/face-off/cage-county-12.mind",
  },
};

export function faceOffTargetFor(slug: string): { image: string; mind: string } | undefined {
  return Object.hasOwn(FACE_OFF_TARGETS, slug) ? FACE_OFF_TARGETS[slug] : undefined;
}

// ------------------------------------------------------------ on the floor

export type FloorSubject = "both" | "red" | "blue";
export type FloorScale = "life" | "table";
export type FloorStyle = "figure" | "standee";

/** Table-top is one tenth: a 1.85m fighter is an 18.5cm figure. */
export const TABLE_SCALE = 0.1;

/**
 * The height a figure is drawn at when nobody has given one. Only ever used at
 * table-top scale, and always with a note saying the figure is not to scale.
 */
export const UNSTATED_HEIGHT_M = 1.75;

/**
 * Centre to centre at a face-off, in metres: close enough to stare, far enough
 * that the figure's jab stops short of the other one's face.
 */
export const FACE_OFF_GAP_M = 1.0;

export type FloorFigure = {
  fighter: FaceOffFighter;
  /** Metres from the centre of the scene, along the line between them. */
  x: number;
  /** Radians about the vertical: a quarter turn in towards the other corner, or none. */
  turn: number;
  /** The height the figure is drawn at, in metres, after scaling. */
  heightM: number;
};

export type FloorPlan = {
  lifeSize: boolean;
  /** Fixed wherever the size means something, so nobody can pinch it into a lie. */
  arScale: "fixed" | "auto";
  figures: FloorFigure[];
  /** What the size is, said plainly. Never claims more than the data does. */
  caption: string;
};

/** Whether every fighter in view has a stated height, which life size needs. */
export function lifeSizeAvailable(fighters: readonly Pick<FaceOffFighter, "heightCm">[]): boolean {
  return fighters.length > 0 && fighters.every((fighter) => !!fighter.heightCm && fighter.heightCm > 0);
}

/**
 * Where the figures stand and how big they are.
 *
 * Life size is only ever the heights on the tale of the tape. Where one is
 * missing the scene drops to table-top whatever was asked for, and if a height
 * is missing the figures are drawn the same size and the caption says they are
 * not to scale — a face-off on the floor showing one fighter towering over the
 * other is a claim, and it has to be one somebody actually made.
 */
export function floorPlan(
  bout: Pick<FaceOffBout, "red" | "blue">,
  subject: FloorSubject,
  scale: FloorScale,
): FloorPlan {
  const fighters = subject === "both" ? [bout.red, bout.blue] : [bout[subject]];
  const known = lifeSizeAvailable(fighters);
  const lifeSize = scale === "life" && known;
  const factor = lifeSize ? 1 : TABLE_SCALE;
  const heightOf = (fighter: FaceOffFighter) =>
    (known ? fighter.heightCm! / 100 : UNSTATED_HEIGHT_M) * factor;

  const figures: FloorFigure[] =
    subject === "both"
      ? [
          { fighter: bout.red, x: (-FACE_OFF_GAP_M / 2) * factor, turn: Math.PI / 2, heightM: heightOf(bout.red) },
          { fighter: bout.blue, x: (FACE_OFF_GAP_M / 2) * factor, turn: -Math.PI / 2, heightM: heightOf(bout.blue) },
        ]
      : [{ fighter: fighters[0]!, x: 0, turn: 0, heightM: heightOf(fighters[0]!) }];

  const heights = fighters.map((fighter) => `${fighter.last} ${fighter.heightCm}cm`).join(", ");
  const caption = !known
    ? FACE_OFF_COPY.floorUnstated
    : lifeSize
      ? `${FACE_OFF_COPY.floorLife} ${heights}.`
      : `${FACE_OFF_COPY.floorTable} ${heights}.`;

  return { lifeSize, arScale: known ? "fixed" : "auto", figures, caption };
}

/**
 * How big a fighter's photograph is on a standee, in metres, and how high its
 * foot sits off the floor.
 *
 * The top of the picture is put at the fighter's stated height, which is the
 * one measurement the card has. How far down the body it reaches is not known —
 * fighters send anything from a head-and-shoulders to a full length — so the
 * picture is sized as if its width were a fighter's shoulders and arms, about
 * three-tenths of their height, and a post carries it the rest of the way to
 * the floor. An estimate of build, then, and never shown as anything else: the
 * caption only ever states the height.
 */
export const STANDEE_WIDTH_SHARE = 0.3;

export function standeeLayout(
  heightM: number,
  aspect: number,
): { width: number; height: number; bottom: number } {
  let width = heightM * STANDEE_WIDTH_SHARE;
  let height = width / aspect;
  if (height > heightM) {
    height = heightM;
    width = heightM * aspect;
  }
  return { width, height, bottom: heightM - height };
}

/** "cage-county-12-reeves-v-osei.jpg": what the saved selfie is called on the phone. */
export function selfieFileName(slug: string, bout: Pick<FaceOffBout, "red" | "blue">): string {
  const part = (value: string) =>
    value
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const name = [slug, part(bout.red.last), "v", part(bout.blue.last)].filter(Boolean).join("-");
  return `${name}.jpg`;
}

/** The strip along the foot of a selfie: the promoter's show, not us. */
export function selfieStrip(eventName: string, bout: Pick<FaceOffBout, "red" | "blue">): string {
  return `${eventName} · ${bout.red.last} v ${bout.blue.last}`;
}

/**
 * Every sentence the face-off says. Plain, no pronouns, and nothing that reads
 * as the spectator having done something wrong: a camera that is off or a card
 * that is not in view is a state, and each one comes with somewhere to go.
 */
export const FACE_OFF_COPY = {
  title: "Face-off",
  intro: "Put two fighters on the table in front of you, or get in between them for a photo.",
  arButton: "On the table card",
  arNote: "Point your camera at the face-off card",
  selfieButton: "Selfie with the fighters",
  selfieNote: "Front camera, stand in the middle",
  starting: "Starting the camera",
  scanning: "Point your camera at the face-off card",
  notFound:
    "Not picking up the card yet. Hold the phone above it with the whole picture in view, in good light. Here they are in the meantime.",
  noCamera:
    "The camera is not available, so here is the face-off on screen. Camera access can be allowed in the browser settings.",
  failed: "The camera view could not start on this phone, so here is the face-off on screen.",
  noCard: "There is no face-off card for this show, so here it is on screen.",
  selfieNoCamera:
    "The selfie needs the front camera. Camera access can be allowed in the browser settings, then try again.",
  privacy: "Your photo stays on your phone. Nothing is uploaded.",
  capture: "Take the photo",
  retake: "Take another",
  share: "Share",
  save: "Save to phone",
  close: "Close",
  swipe: "Swipe or tap the arrows to change bout",
  previous: "Previous bout",
  next: "Next bout",
  printCard: "Print the face-off card",
  cardHeading: "Face-off",
  cardInstruction: "Open the programme, tap Face-off, and point your camera at this picture.",
  floorButton: "On the floor",
  floorNote: "The fighters at their real height, in the room with you",
  floorView: "View in your space",
  floorLoading: "Building the face-off",
  floorFailed: "The 3D view could not start on this phone, so here is the face-off on screen.",
  floorLife: "Life size, from the heights on the tale of the tape:",
  floorTable: "Table-top, one tenth of life size:",
  floorUnstated:
    "Table-top. Not every height is on the card yet, so the figures are not to scale.",
  floorBoth: "Face-off",
  floorFigure: "Figure",
  floorStandee: "Standee",
  floorLifeSize: "Life size",
  floorTableTop: "Table-top",
  floorHint:
    "Drag to turn them round. On a phone that supports it, the button puts them in the room.",
  floorFigureNote: "The figure is a mannequin standing in for each fighter's height.",
  empty: "The face-off needs a photograph of both fighters. As they come in, the bouts appear here.",
} as const;

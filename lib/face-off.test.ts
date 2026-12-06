import { describe, expect, it } from "vitest";
import { event, fighters, sponsors } from "@/data/event";
import type { Card } from "@/lib/card";
import {
  FACE_OFF_COPY,
  faceOffBouts,
  faceOffStats,
  faceOffTargetFor,
  FACE_OFF_GAP_M,
  floorPlan,
  lifeSizeAvailable,
  standeeLayout,
  TABLE_SCALE,
  hasFaceOff,
  ENTRANCE_SECONDS,
  entranceAt,
  figureYaw,
  idleAt,
  matchShowCode,
  selfieFileName,
  selfieStrip,
  startingIndex,
  stepIndex,
} from "@/lib/face-off";
import type { Bout, Fighter } from "@/lib/types";

const card: Card = { event, fighters, sponsors };

describe("faceOffBouts", () => {
  it("leads on the main event", () => {
    const bouts = faceOffBouts(card);
    expect(bouts[0]?.label).toBe("Main Event");
    expect(bouts[0]?.red.last).toBe("Reeves");
    expect(bouts[0]?.blue.last).toBe("Osei");
  });

  it("leads on the billed main event wherever it sits on the card", () => {
    const moved: Card = {
      ...card,
      event: {
        ...event,
        bouts: event.bouts.map((bout) =>
          bout.number === 14
            ? { ...bout, billing: "MAIN" as const }
            : bout.billing === "MAIN"
              ? { ...bout, billing: undefined }
              : bout,
        ),
      },
    };
    expect(faceOffBouts(moved)[0]?.number).toBe(14);
  });

  it("only stages bouts where both fighters have a picture of themselves", () => {
    for (const bout of faceOffBouts(card)) {
      expect(bout.red.portrait.kind).not.toBe("plate");
      expect(bout.blue.portrait.kind).not.toBe("plate");
    }
    const staged = new Set(faceOffBouts(card).map((bout) => bout.number));
    for (const bout of event.bouts) {
      expect(staged.has(bout.number)).toBe(hasFaceOff(card, bout));
    }
  });

  it("leaves out a bout where one corner has sent nothing, rather than stage a blank", () => {
    const main = event.bouts.find((bout) => bout.billing === "MAIN")!;
    const bare: Fighter = { id: main.blueId, name: "Dre Osei", gym: "Somewhere" };
    const half: Card = { ...card, fighters: { ...fighters, [main.blueId]: bare } };
    expect(faceOffBouts(half).some((bout) => bout.number === main.number)).toBe(false);
    expect(hasFaceOff(half, main)).toBe(false);
  });

  it("uses the photograph where there is no cutout, as the rest of the card does", () => {
    const main = event.bouts.find((bout) => bout.billing === "MAIN")!;
    const red = fighters[main.redId]!;
    const photoOnly: Card = {
      ...card,
      fighters: { ...fighters, [red.id]: { ...red, cutout: undefined } },
    };
    expect(faceOffBouts(photoOnly)[0]?.red.portrait).toEqual({ kind: "photo", src: red.photo });
  });

  it("never stages a withdrawn bout", () => {
    const main = event.bouts.find((bout) => bout.billing === "MAIN")!;
    const off: Card = {
      ...card,
      event: {
        ...event,
        bouts: event.bouts.map((bout) => (bout === main ? { ...bout, cancelled: true } : bout)),
      },
    };
    expect(faceOffBouts(off).some((bout) => bout.number === main.number)).toBe(false);
    expect(hasFaceOff(off, { ...main, cancelled: true })).toBe(false);
  });

  it("is empty on a card with no bouts", () => {
    expect(faceOffBouts({ event: { ...event, bouts: [] }, fighters: {}, sponsors })).toEqual([]);
  });
});

describe("faceOffStats", () => {
  const bout = { weightKg: 61.5 } as Bout;

  it("prints the record, then height and weight", () => {
    const fighter: Fighter = {
      id: "a",
      name: "A B",
      gym: "G",
      heightCm: 180,
      record: { w: 4, l: 1, d: 0 },
    };
    expect(faceOffStats(fighter, bout)).toEqual(["4-1", "180cm · 61.5kg"]);
  });

  it("says nothing about a record nobody stated, and does not call it a debut", () => {
    const fighter: Fighter = { id: "a", name: "A B", gym: "G" };
    expect(faceOffStats(fighter, bout)).toEqual(["61.5kg"]);
  });

  it("calls an explicit 0-0-0 a debut", () => {
    const fighter: Fighter = { id: "a", name: "A B", gym: "G", record: { w: 0, l: 0, d: 0 } };
    expect(faceOffStats(fighter, bout)[0]).toBe("Debut");
  });
});

describe("bout stepping", () => {
  const bouts = faceOffBouts(card);

  it("opens on the bout the link asked for", () => {
    const second = bouts[1]!;
    expect(startingIndex(bouts, String(second.number))).toBe(1);
  });

  it("opens on the main event for a bout that is not staged or not there", () => {
    expect(startingIndex(bouts, undefined)).toBe(0);
    expect(startingIndex(bouts, "999")).toBe(0);
    expect(startingIndex(bouts, "nonsense")).toBe(0);
  });

  it("goes round the card in both directions", () => {
    expect(stepIndex(0, -1, 3)).toBe(2);
    expect(stepIndex(2, 1, 3)).toBe(0);
    expect(stepIndex(1, 1, 3)).toBe(2);
    expect(stepIndex(0, 1, 0)).toBe(0);
  });
});

describe("targets and files", () => {
  it("has a printed target for the demo show only", () => {
    expect(faceOffTargetFor("cage-county-12")?.mind).toMatch(/\.mind$/);
    expect(faceOffTargetFor("some-other-show")).toBeUndefined();
    expect(faceOffTargetFor("constructor")).toBeUndefined();
  });

  it("names the saved selfie after the show and the bout", () => {
    const main = faceOffBouts(card)[0]!;
    expect(selfieFileName("cage-county-12", main)).toBe("cage-county-12-reeves-v-osei.jpg");
  });

  it("keeps an accented surname readable in the file name", () => {
    const main = faceOffBouts(card)[0]!;
    const accented = { ...main, blue: { ...main.blue, last: "Ó Briain" } };
    expect(selfieFileName("cage-county-12", accented)).toBe("cage-county-12-reeves-v-o-briain.jpg");
  });

  it("puts the promoter's show on the strip, not EventIQ", () => {
    const main = faceOffBouts(card)[0]!;
    const strip = selfieStrip(event.name, main);
    expect(strip).toBe("Cage County 12 · Reeves v Osei");
    expect(strip).not.toMatch(/eventiq/i);
  });
});

describe("floorPlan", () => {
  const main = faceOffBouts(card)[0]!;
  const unknown = { ...main, blue: { ...main.blue, heightCm: undefined } };

  it("stands both fighters at their stated heights, facing each other", () => {
    const plan = floorPlan(main, "both", "life");
    expect(plan.lifeSize).toBe(true);
    expect(plan.arScale).toBe("fixed");
    const [red, blue] = plan.figures;
    expect(red!.heightM).toBeCloseTo(main.red.heightCm! / 100);
    expect(blue!.heightM).toBeCloseTo(main.blue.heightCm! / 100);
    expect(blue!.x - red!.x).toBeCloseTo(FACE_OFF_GAP_M);
    expect(red!.turn).toBeCloseTo(-blue!.turn);
    expect(plan.caption).toBe(
      `Life size, from the heights on the tale of the tape: Reeves ${main.red.heightCm}cm, Osei ${main.blue.heightCm}cm.`,
    );
  });

  it("shrinks everything, gap included, for the table", () => {
    const plan = floorPlan(main, "both", "table");
    expect(plan.lifeSize).toBe(false);
    expect(plan.figures[0]!.heightM).toBeCloseTo((main.red.heightCm! / 100) * TABLE_SCALE);
    expect(plan.figures[1]!.x - plan.figures[0]!.x).toBeCloseTo(FACE_OFF_GAP_M * TABLE_SCALE);
    expect(plan.caption).toMatch(/^Table-top, one tenth/);
  });

  it("never claims life size without a stated height", () => {
    const plan = floorPlan(unknown, "both", "life");
    expect(plan.lifeSize).toBe(false);
    expect(plan.arScale).toBe("auto");
    expect(plan.caption).not.toMatch(/life size/i);
    expect(plan.caption).toMatch(/not to scale/);
  });

  it("draws both the same size where a height is missing, rather than invent a gap", () => {
    const plan = floorPlan(unknown, "both", "table");
    expect(plan.figures[0]!.heightM).toBe(plan.figures[1]!.heightM);
  });

  it("still gives one fighter life size when only the other is missing a height", () => {
    expect(floorPlan(unknown, "red", "life").lifeSize).toBe(true);
    expect(floorPlan(unknown, "blue", "life").lifeSize).toBe(false);
  });

  it("faces a fighter alone towards the viewer", () => {
    const plan = floorPlan(main, "red", "life");
    expect(plan.figures).toHaveLength(1);
    expect(plan.figures[0]).toMatchObject({ x: 0, turn: 0 });
  });

  it("needs every height for life size", () => {
    expect(lifeSizeAvailable([])).toBe(false);
    expect(lifeSizeAvailable([{ heightCm: 180 }, { heightCm: undefined }])).toBe(false);
    expect(lifeSizeAvailable([{ heightCm: 180 }, { heightCm: 170 }])).toBe(true);
  });
});

describe("standeeLayout", () => {
  it("puts the top of the picture at the fighter's height", () => {
    const layout = standeeLayout(1.85, 2 / 3);
    expect(layout.bottom + layout.height).toBeCloseTo(1.85);
    expect(layout.width).toBeCloseTo(1.85 * 0.3);
  });

  it("never lets a tall narrow picture go below the floor", () => {
    const layout = standeeLayout(1.8, 0.1);
    expect(layout.height).toBeCloseTo(1.8);
    expect(layout.bottom).toBeCloseTo(0);
  });
});

describe("the bout's tale of the tape", () => {
  it("carries the published tape where there is one, and nothing where there is not", () => {
    const main = faceOffBouts(card)[0]!;
    const withTape = faceOffBouts(card, { [main.number]: { tape: "/clips/x.mp4", faceoff: "/clips/y.mp4" } });
    expect(withTape[0]?.tape).toBe("/clips/x.mp4");
    expect(withTape[1]).not.toHaveProperty("tape");
    expect(faceOffBouts(card, { [main.number]: { faceoff: "/clips/y.mp4" } })[0]).not.toHaveProperty("tape");
  });
});

describe("matchShowCode", () => {
  const here = { origin: "http://localhost:3000", slug: "cage-county-12" };

  it("recognises this show's programme from the live site and from this copy", () => {
    expect(matchShowCode("https://eventiq.win/e/cage-county-12", here)).toEqual({ kind: "this" });
    expect(matchShowCode("https://www.eventiq.win/e/cage-county-12/", here)).toEqual({ kind: "this" });
    expect(matchShowCode("http://localhost:3000/e/cage-county-12", here)).toEqual({ kind: "this" });
    expect(matchShowCode("  https://eventiq.win/e/Cage-County-12?utm=poster\n", here)).toEqual({
      kind: "this",
    });
  });

  it("counts the show's table card and face-off pages as the show", () => {
    expect(matchShowCode("https://eventiq.win/e/cage-county-12/qr", here)).toEqual({ kind: "this" });
    expect(matchShowCode("https://eventiq.win/e/cage-county-12/face-off", here)).toEqual({
      kind: "this",
    });
  });

  it("points at another show's face-off without naming it", () => {
    expect(matchShowCode("https://eventiq.win/e/brawl-at-the-hall-3", here)).toEqual({
      kind: "other",
      href: "/e/brawl-at-the-hall-3/face-off",
    });
  });

  it("treats the old short address as the demo show only where this is the demo show", () => {
    expect(matchShowCode("https://eventiq.win/qr", { ...here, showcase: true })).toEqual({ kind: "this" });
    expect(matchShowCode("https://eventiq.win/qr", here)).toEqual({ kind: "other" });
  });

  it("will not stand anybody on a code from another host, whatever its path says", () => {
    for (const text of [
      "https://eventiq.win.example.com/e/cage-county-12",
      "https://example.com/e/cage-county-12",
      "https://eventiq.win:8443/e/cage-county-12",
      "javascript:alert(1)//eventiq.win/e/cage-county-12",
      "WIFI:S:hall;T:WPA;P:secret;;",
      "cage-county-12",
      "",
    ]) {
      expect(matchShowCode(text, here)).toEqual({ kind: "foreign" });
    }
  });

  it("refuses an address on this site that is not a show", () => {
    expect(matchShowCode("https://eventiq.win/promoter", here)).toEqual({ kind: "foreign" });
    expect(matchShowCode("https://eventiq.win/e/", here)).toEqual({ kind: "foreign" });
    expect(matchShowCode("https://eventiq.win/e/%2F%2Fevil.example", here)).toEqual({ kind: "foreign" });
    expect(matchShowCode("https://eventiq.win/e/%E0%A4%A", here)).toEqual({ kind: "foreign" });
  });
});

describe("entranceAt", () => {
  it("starts with nobody risen and nothing named", () => {
    const start = entranceAt(0);
    expect(start.red).toBeCloseTo(0);
    expect(start.blue).toBeCloseTo(0);
    expect(start).toMatchObject({ push: 0, names: false, versus: false });
  });

  it("brings the red corner up first, then the blue, then squares them up", () => {
    const mid = entranceAt(0.6);
    expect(mid.red).toBeGreaterThan(mid.blue);
    expect(mid.push).toBe(0);
    expect(entranceAt(1.8).push).toBeGreaterThan(0);
  });

  it("lands everything by the end, and the light shaft has gone", () => {
    const end = entranceAt(ENTRANCE_SECONDS);
    expect(end.red).toBeCloseTo(1);
    expect(end.blue).toBeCloseTo(1);
    expect(end.push).toBeCloseTo(1);
    expect(end.column).toBeCloseTo(0);
    expect(end.names && end.versus).toBe(true);
    expect(end.ring).toBeGreaterThan(0);
  });

  it("is the same at the same moment every time", () => {
    expect(entranceAt(1.234)).toEqual(entranceAt(1.234));
    expect(entranceAt(-5)).toEqual(entranceAt(0));
  });
});

describe("idle and turn", () => {
  it("never moves the two corners in step", () => {
    expect(idleAt(1, "red").breath).not.toBeCloseTo(idleAt(1, "blue").breath, 3);
  });

  it("keeps the breath and sway small", () => {
    for (let t = 0; t < 10; t += 0.1) {
      expect(Math.abs(idleAt(t, "red").breath)).toBeLessThanOrEqual(0.012);
      expect(Math.abs(idleAt(t, "blue").sway)).toBeLessThanOrEqual(0.02);
    }
  });

  it("turns each corner in towards the other when seen straight on", () => {
    expect(figureYaw(0, "red")).toBeGreaterThan(0);
    expect(figureYaw(0, "blue")).toBeLessThan(0);
    expect(figureYaw(10, "red")).toBe(1.2);
  });
});

describe("FACE_OFF_COPY", () => {
  it("never uses a gendered pronoun", () => {
    for (const line of Object.values(FACE_OFF_COPY)) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
    }
  });

  it("is written in British English", () => {
    for (const line of Object.values(FACE_OFF_COPY)) {
      expect(line).not.toMatch(/\b(program|color|center|favorite)\b/i);
    }
  });
});

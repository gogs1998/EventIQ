import { describe, expect, it } from "vitest";
import { figureClipAt, figureFor, figuresFor, STEP_IN_AT, type ClipSeconds } from "@/lib/figures";

const clips: ClipSeconds = { Idle: 2.2, StepIn: 1.15, Stare: 8, StepBack: 1.15 };

describe("which fighters have a figure", () => {
  it("knows the two who were made, by the id the seed gives them", () => {
    expect(figureFor("callum-reeves")).toBe("/face-off/figures/callum-reeves.glb");
    expect(figureFor("dre-osei")).toBe("/face-off/figures/dre-osei.glb");
  });

  it("has nothing for anybody else, nor for a name that only looks like a key", () => {
    expect(figureFor("chloe-baines")).toBeUndefined();
    expect(figureFor("toString")).toBeUndefined();
    expect(figureFor("__proto__")).toBeUndefined();
  });

  it("stands figures up only where both corners have one", () => {
    expect(figuresFor({ red: { id: "callum-reeves" }, blue: { id: "dre-osei" } })).toEqual({
      red: "/face-off/figures/callum-reeves.glb",
      blue: "/face-off/figures/dre-osei.glb",
    });
    expect(figuresFor({ red: { id: "callum-reeves" }, blue: { id: "tomasz-wolski" } })).toBeNull();
    expect(figuresFor({ red: { id: "tomasz-wolski" }, blue: { id: "bilal-rahman" } })).toBeNull();
  });
});

describe("what a figure is doing", () => {
  it("bounces until its step in, and is on the bounce's first pose as it leaves it", () => {
    expect(figureClipAt(0, "red", clips).clip).toBe("Idle");
    const last = figureClipAt(STEP_IN_AT.red - 1e-6, "red", clips);
    expect(last.clip).toBe("Idle");
    expect(clips.Idle - last.time).toBeLessThan(1e-3);
    expect(figureClipAt(STEP_IN_AT.red, "red", clips)).toEqual({ clip: "StepIn", time: 0 });
  });

  it("steps in, then stares down from the stare's first pose", () => {
    const end = STEP_IN_AT.red + clips.StepIn;
    expect(figureClipAt(end - 0.01, "red", clips).clip).toBe("StepIn");
    const stare = figureClipAt(end, "red", clips);
    expect(stare.clip).toBe("Stare");
    expect(stare.time).toBeCloseTo(0, 6);
  });

  it("steps back out after two loops of the stare, bounces, and comes in again, for ever", () => {
    const start = STEP_IN_AT.red + clips.StepIn;
    expect(figureClipAt(start + 2 * clips.Stare + 0.01, "red", clips).clip).toBe("StepBack");
    const bouncing = figureClipAt(start + 2 * clips.Stare + clips.StepBack + 0.01, "red", clips);
    expect(bouncing.clip).toBe("Idle");
    expect(bouncing.time).toBeCloseTo(0.01, 6);
    const cycle = 2 * clips.Stare + clips.StepBack + 3 * clips.Idle + clips.StepIn;
    expect(figureClipAt(start + cycle - 0.01, "red", clips).clip).toBe("StepIn");
    expect(figureClipAt(start + cycle + 0.5, "red", clips)).toEqual(figureClipAt(start + 0.5, "red", clips));
    expect(figureClipAt(start + 40 * cycle + 3, "red", clips).clip).toBe("Stare");
  });

  it("never asks for a time outside the clip it names", () => {
    for (let t = -2; t < 120; t += 0.037) {
      for (const corner of ["red", "blue"] as const) {
        const at = figureClipAt(t, corner, clips);
        expect(at.time).toBeGreaterThanOrEqual(0);
        expect(at.time).toBeLessThanOrEqual(clips[at.clip]);
      }
    }
  });

  it("does not move the corners in step", () => {
    expect(STEP_IN_AT.red).not.toBe(STEP_IN_AT.blue);
    expect(figureClipAt(STEP_IN_AT.red + 0.1, "red", clips).clip).toBe("StepIn");
    expect(figureClipAt(STEP_IN_AT.red + 0.1, "blue", clips).clip).toBe("Idle");
  });

  it("holds a pose for a clock that is not a number", () => {
    expect(figureClipAt(Number.NaN, "red", clips).clip).toBe("Idle");
  });
});

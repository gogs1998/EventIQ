"use client";

import { useRef, type TouchEvent } from "react";
import { FACE_OFF_COPY, type FaceOffBout } from "@/lib/face-off";

/** A horizontal swipe of more than this many pixels changes bout. */
const SWIPE_PX = 48;

export function useSwipe(onStep: (delta: number) => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart: (event: TouchEvent) => {
      const touch = event.touches[0];
      start.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
    },
    onTouchEnd: (event: TouchEvent) => {
      const from = start.current;
      const touch = event.changedTouches[0];
      start.current = null;
      if (!from || !touch) return;
      const dx = touch.clientX - from.x;
      const dy = touch.clientY - from.y;
      if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) onStep(dx < 0 ? 1 : -1);
    },
  };
}

export function BoutSwitcher({
  bout,
  count,
  onStep,
  tone = "page",
}: {
  bout: FaceOffBout;
  count: number;
  onStep: (delta: number) => void;
  tone?: "page" | "camera";
}) {
  if (count < 2) return null;
  const button =
    tone === "camera"
      ? "bg-ink/70 border-chalk/30 text-chalk"
      : "border-hairline hover:border-chalk/40 text-chalk";
  return (
    <div className="flex items-center justify-between gap-3">
      <button
        type="button"
        onClick={() => onStep(-1)}
        aria-label={FACE_OFF_COPY.previous}
        className={`${button} h-11 w-11 shrink-0 border text-lg`}
      >
        ‹
      </button>
      <div className="min-w-0 text-center">
        <div className="display text-chalk truncate text-base leading-none">
          {bout.red.last} v {bout.blue.last}
        </div>
        <div className="text-ash mt-1 text-[0.6rem] uppercase tracking-wider">{bout.label}</div>
      </div>
      <button
        type="button"
        onClick={() => onStep(1)}
        aria-label={FACE_OFF_COPY.next}
        className={`${button} h-11 w-11 shrink-0 border text-lg`}
      >
        ›
      </button>
    </div>
  );
}

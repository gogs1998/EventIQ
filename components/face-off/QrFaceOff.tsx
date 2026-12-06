"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { BoutSwitcher } from "@/components/face-off/controls";
import { createReader, type Detection, type QrReader } from "@/components/face-off/qr-detect";
import { QrScene, stageMatrix, type FrameResult, type ScreenPoint } from "@/components/face-off/qr-scene";
import { cx } from "@/lib/cx";
import {
  FACE_OFF_COPY,
  matchShowCode,
  type CodeMatch,
  type FaceOffBout,
  type FaceOffFighter,
} from "@/lib/face-off";
import {
  assumedIntrinsics,
  CornerFilter,
  estimateFocal,
  homography,
  HOLD_MS,
  FADE_OUT_MS,
  modelViewMatrix,
  poseFromHomography,
  SNAP_AFTER_MS,
  trackingOpacity,
  UNIT_SQUARE,
  verticalFovDeg,
  viewingAngleDeg,
  type Intrinsics,
  type Quad,
} from "@/lib/qr-pose";

/** How long the camera looks for the code before the hint and the way out appear. */
const HINT_AFTER_MS = 8000;
/** Gone this long and the fighters make their entrance again when the code comes back. */
const REPLAY_AFTER_MS = 8000;
/** The field of view of the on-screen stage, which has no camera to match. */
const STAGE_FOV = 42;
const SWIPE_PX = 48;

type Mode = "camera" | "screen";

type Tracking = {
  lastSeen: number | null;
  acquiredAt: number;
  near: Quad | null;
  filter: CornerFilter;
  k: Intrinsics | null;
  assumedF: number;
  focals: number[];
  startedAt: number;
  busy: boolean;
  codeSeenAt: number;
  reads: number;
  hits: number;
  readMs: number;
  windowStart: number;
  rate: number;
  hitRate: number;
};

function freshTracking(): Tracking {
  return {
    lastSeen: null,
    acquiredAt: 0,
    near: null,
    filter: new CornerFilter(),
    k: null,
    assumedF: 0,
    focals: [],
    startedAt: performance.now(),
    busy: false,
    codeSeenAt: 0,
    reads: 0,
    hits: 0,
    readMs: 0,
    windowStart: performance.now(),
    rate: 0,
    hitRate: 0,
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

async function cameraDenied(error: unknown): Promise<boolean> {
  if ((error as DOMException)?.name === "NotAllowedError") return true;
  try {
    const state = await navigator.permissions.query({ name: "camera" as PermissionName });
    return state.state === "denied";
  } catch {
    return false;
  }
}

function Plate({ fighter, on }: { fighter: FaceOffFighter; on: boolean }) {
  const red = fighter.corner === "red";
  if (!on) return null;
  return (
    <div className={cx("anim-stamp flex flex-col", red ? "items-start text-left" : "items-end text-right")}>
      <span
        className={cx(
          "font-mono text-[0.55rem] uppercase tracking-[0.24em] px-1.5 py-0.5 text-white",
          red ? "bg-red-corner" : "bg-blue-corner",
        )}
      >
        {red ? "Red corner" : "Blue corner"}
      </span>
      {fighter.lead ? (
        <span className="text-chalk/80 mt-1 text-[0.65rem] uppercase tracking-wider [text-shadow:0_1px_6px_#000]">
          {fighter.lead}
        </span>
      ) : null}
      <span className="display text-chalk text-3xl leading-[0.95] [text-shadow:0_2px_12px_rgba(0,0,0,0.9)]">
        {fighter.last}
      </span>
      {fighter.nickname ? (
        <span className="text-gold text-xs italic [text-shadow:0_1px_6px_#000]">
          &ldquo;{fighter.nickname}&rdquo;
        </span>
      ) : null}
      {fighter.record ? (
        <span className="tnum text-chalk mt-0.5 bg-black/55 px-1.5 font-mono text-[0.7rem] tracking-wider">
          {fighter.record}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The fighters standing up out of the show's QR code, through the back camera.
 *
 * The code is read every frame it can be (qr-detect.ts), its four corners are
 * smoothed and turned into the camera's pose (lib/qr-pose.ts), and the scene is
 * drawn on top of the live picture (qr-scene.ts). Losing the code — a quick
 * movement, too steep an angle — holds the fighters where they were for a
 * moment and then fades them, rather than flickering.
 *
 * Every way this can fail ends on the fighters squared up with a sentence
 * saying why, never on an error: a refused camera goes to the same entrance on
 * screen, a code that will not read keeps the camera running with a hint and a
 * way out, and a code for some other show says so.
 */
export default function QrFaceOff({
  slug,
  showcase,
  bouts,
  index,
  onStep,
  onClose,
}: {
  slug: string;
  showcase: boolean;
  bouts: FaceOffBout[];
  index: number;
  onStep: (delta: number) => void;
  onClose: (notice?: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const redPlate = useRef<HTMLDivElement>(null);
  const bluePlate = useRef<HTMLDivElement>(null);
  const versusMark = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<QrScene | null>(null);
  const readerRef = useRef<QrReader | null>(null);
  const tracking = useRef<Tracking>(freshTracking());
  const modeRef = useRef<Mode>("camera");
  const offset = useRef({ left: 0, top: 0, width: 1, height: 1 });
  const flags = useRef({ names: false, versus: false, locked: false });
  const matches = useRef(new Map<string, CodeMatch>());
  const pointer = useRef<{ x: number; y: number; at: number } | null>(null);

  const [mode, setMode] = useState<Mode>("camera");
  const [live, setLive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [hint, setHint] = useState(false);
  const [code, setCode] = useState<CodeMatch | null>(null);
  const [names, setNames] = useState(false);
  const [versus, setVersus] = useState(false);
  const [tapeOn, setTapeOn] = useState(false);
  const [debug, setDebug] = useState<string | null>(null);
  const bout = bouts[index];

  const layout = useCallback(() => {
    const host = root.current;
    const box = wrapper.current;
    const scene = sceneRef.current;
    if (!host || !box || !scene) return;
    const W = host.clientWidth;
    const H = host.clientHeight;
    const element = video.current;
    const vw = element?.videoWidth ?? 0;
    const vh = element?.videoHeight ?? 0;
    if (modeRef.current === "camera" && vw && vh) {
      // The picture is cover-fitted by hand rather than with object-fit, so the
      // canvas on top has exactly the camera's shape and one projection serves both.
      const s = Math.max(W / vw, H / vh);
      const width = vw * s;
      const height = vh * s;
      offset.current = { left: (W - width) / 2, top: (H - height) / 2, width, height };
      const t = tracking.current;
      const assumed = assumedIntrinsics(vw, vh);
      t.assumedF = assumed.f;
      t.k = t.k && t.k.cx === assumed.cx && t.k.cy === assumed.cy ? t.k : assumed;
      scene.resize(width, height, verticalFovDeg(t.k, vh));
    } else {
      offset.current = { left: 0, top: 0, width: W, height: H };
      scene.resize(W, H, STAGE_FOV);
    }
    const { left, top, width, height } = offset.current;
    Object.assign(box.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
  }, []);

  // The scene and the frame loop, for the life of the overlay.
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let scene: QrScene;
    try {
      scene = new QrScene(element);
    } catch {
      onClose(FACE_OFF_COPY.failed);
      return;
    }
    sceneRef.current = scene;
    const params = new URLSearchParams(window.location.search);
    const debugging = params.has("debug");
    layout();

    // `reach` is which way the label runs from its anchor: a red plate ends at
    // the fighter, a blue one starts there, and the V is centred on its point.
    const place = (
      node: HTMLDivElement | null,
      point: ScreenPoint,
      opacity: number,
      reach: "left" | "right" | "both",
    ) => {
      if (!node) return;
      const { left, width } = offset.current;
      const visibleWidth = root.current?.clientWidth ?? width;
      const span = (node.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0;
      const margin = 10;
      const min = -left + margin + (reach === "left" ? span : reach === "both" ? span / 2 : 0);
      const max = -left + visibleWidth - margin - (reach === "right" ? span : reach === "both" ? span / 2 : 0);
      // Kept on screen even where the cover-fitted picture runs off the side.
      const x = Math.min(Math.max(point.x, min), Math.max(min, max));
      // A fighter who has gone off the edge takes the name with them, rather
      // than leaving it pinned to the side of the screen over somebody else's.
      const onScreen =
        point.x > -left - 40 && point.x < -left + visibleWidth + 40 && point.y > -40;
      node.style.transform = `translate3d(${x}px, ${point.y}px, 0)`;
      node.style.opacity = point.visible && onScreen ? String(opacity) : "0";
    };

    const handle = (detections: Detection[], now: number) => {
      const t = tracking.current;
      let mine: Detection | null = null;
      let other: CodeMatch | null = null;
      for (const detection of detections) {
        let match = matches.current.get(detection.text);
        if (!match) {
          match = matchShowCode(detection.text, { origin: window.location.origin, slug, showcase });
          matches.current.set(detection.text, match);
        }
        if (match.kind === "this") mine = detection;
        else other ??= match;
      }
      if (other && !mine) {
        t.codeSeenAt = now;
        setCode(other);
      }
      if (!mine) {
        t.near = null;
        return;
      }
      t.hits++;
      const since = t.lastSeen === null ? Infinity : now - t.lastSeen;
      if (since > SNAP_AFTER_MS) t.filter.reset();
      if (since > HOLD_MS + FADE_OUT_MS) t.acquiredAt = now;
      if (since > REPLAY_AFTER_MS) sceneRef.current?.replay();
      t.near = mine.corners;
      const corners = t.filter.filter(mine.corners, now / 1000);
      const h = homography(UNIT_SQUARE, corners);
      if (!h || !t.k) return;
      const pose = poseFromHomography(h, t.k);
      if (!pose || pose.t[2] <= 0) return;

      // Browsers do not say what the camera's field of view is, so a steep view
      // of the code is used to correct the assumption, slowly and within bounds.
      if (viewingAngleDeg(pose) > 25) {
        const f = estimateFocal(h, t.k.cx, t.k.cy);
        if (f && f > t.assumedF * 0.75 && f < t.assumedF * 1.3) {
          t.focals.push(f);
          if (t.focals.length > 40) t.focals.shift();
          if (t.focals.length >= 8) {
            const settled = median(t.focals);
            if (Math.abs(settled - t.k.f) / t.k.f > 0.02) {
              t.k = { ...t.k, f: settled };
              sceneRef.current?.setFov(verticalFovDeg(t.k, t.k.cy * 2));
            }
          }
        }
      }
      sceneRef.current?.setAnchor(modelViewMatrix(pose));
      t.lastSeen = now;
    };

    let frame = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const t = tracking.current;
      let opacity = 1;
      if (modeRef.current === "screen") {
        const { width, height } = offset.current;
        scene.setAnchor(stageMatrix(now / 1000, STAGE_FOV, width / height));
      } else {
        const reader = readerRef.current;
        const element = video.current;
        if (reader && element && element.readyState >= 2 && !t.busy) {
          t.busy = true;
          const started = performance.now();
          reader
            .read(element, t.near)
            .then((detections) => {
              t.reads++;
              t.readMs = performance.now() - started;
              handle(detections, performance.now());
            })
            .catch(() => {
              t.near = null;
            })
            .finally(() => {
              t.busy = false;
            });
        }
        opacity = trackingOpacity(
          t.lastSeen === null ? null : now - t.lastSeen,
          now - t.acquiredAt,
        );
        if (opacity === 0) scene.setAnchor(null);
      }

      let result: FrameResult;
      try {
        result = scene.render(now, opacity);
      } catch {
        return;
      }
      place(redPlate.current, result.red, opacity, "left");
      place(bluePlate.current, result.blue, opacity, "right");
      place(versusMark.current, result.versus, opacity, "both");

      const f = flags.current;
      const isLocked = modeRef.current === "camera" && opacity > 0;
      if (result.entrance.names !== f.names) setNames((f.names = result.entrance.names));
      if (result.entrance.versus !== f.versus) setVersus((f.versus = result.entrance.versus));
      if (isLocked !== f.locked) setLocked((f.locked = isLocked));

      if (now - t.windowStart >= 1000) {
        const seconds = (now - t.windowStart) / 1000;
        t.rate = t.reads / seconds;
        t.hitRate = t.hits / seconds;
        t.reads = 0;
        t.hits = 0;
        t.windowStart = now;
        const stats = {
          reader: readerRef.current ? `${readerRef.current.kind}/${readerRef.current.where()}` : "none",
          readsPerSecond: Number(t.rate.toFixed(1)),
          hitsPerSecond: Number(t.hitRate.toFixed(1)),
          lastReadMs: Math.round(t.readMs),
          locked: isLocked,
          focal: t.k ? Math.round(t.k.f) : null,
          mode: modeRef.current,
        };
        if (debugging) {
          (window as unknown as { __faceOff?: unknown }).__faceOff = stats;
          setDebug(
            `${stats.reader} · ${stats.readsPerSecond} reads/s · ${stats.hitsPerSecond} hits/s · ${stats.lastReadMs}ms · f ${stats.focal ?? "-"}`,
          );
        }
      }
    };
    frame = requestAnimationFrame(tick);

    const onResize = () => layout();
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      scene.dispose();
      sceneRef.current = null;
    };
  }, [layout, onClose, showcase, slug]);

  // The fighters, rebuilt and brought on again whenever the bout changes.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !bout) return;
    let cancelled = false;
    setTapeOn(false);
    flags.current.names = false;
    flags.current.versus = false;
    setNames(false);
    setVersus(false);
    scene.setTape(null);
    void scene
      .setFighters([
        { corner: "red", src: bout.red.portrait.src, cutout: bout.red.portrait.kind === "cutout" },
        { corner: "blue", src: bout.blue.portrait.src, cutout: bout.blue.portrait.kind === "cutout" },
      ])
      .catch(() => {
        // A picture that will not load leaves the stage empty for this bout;
        // the names and the arrows still work.
        if (!cancelled) setNotice(FACE_OFF_COPY.failed);
      });
    return () => {
      cancelled = true;
    };
  }, [bout]);

  useEffect(() => {
    sceneRef.current?.setTape(tapeOn && bout?.tape ? bout.tape : null);
  }, [tapeOn, bout]);

  // The camera, whenever the mode asks for it.
  useEffect(() => {
    modeRef.current = mode;
    sceneRef.current?.setFloor(mode === "screen");
    sceneRef.current?.replay();
    layout();
    if (mode !== "camera") return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    tracking.current = freshTracking();
    const element = video.current;
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("No camera API");
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        if (!element) return;
        element.srcObject = stream;
        await element.play();
        const reader = await createReader(new URLSearchParams(window.location.search).get("detector"));
        if (cancelled) {
          reader.dispose();
          return;
        }
        readerRef.current = reader;
        tracking.current.startedAt = performance.now();
        layout();
        setLive(true);
      } catch (error) {
        if (cancelled) return;
        stream?.getTracks().forEach((track) => track.stop());
        setNotice((await cameraDenied(error)) ? FACE_OFF_COPY.noCamera : FACE_OFF_COPY.failed);
        setMode("screen");
      }
    })();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((track) => track.stop());
      readerRef.current?.dispose();
      readerRef.current = null;
      if (element) element.srcObject = null;
    };
  }, [mode, layout]);

  // The hint, and forgetting a stray code once it has gone out of view.
  useEffect(() => {
    if (mode !== "camera") return;
    const timer = window.setInterval(() => {
      const t = tracking.current;
      const now = performance.now();
      const quietSince = Math.max(t.startedAt, t.lastSeen ?? 0);
      setHint(!flags.current.locked && now - quietSince > HINT_AFTER_MS);
      if (t.codeSeenAt && now - t.codeSeenAt > 2500) {
        t.codeSeenAt = 0;
        setCode(null);
      }
    }, 400);
    return () => window.clearInterval(timer);
  }, [mode]);

  function onPointerDown(event: PointerEvent) {
    pointer.current = { x: event.clientX, y: event.clientY, at: performance.now() };
  }

  function onPointerUp(event: PointerEvent) {
    const from = pointer.current;
    pointer.current = null;
    if (!from || (event.target as HTMLElement).closest("button, a")) return;
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) {
      onStep(dx < 0 ? 1 : -1);
      return;
    }
    const staged = mode === "screen" || locked;
    if (Math.hypot(dx, dy) < 12 && staged && bout?.tape) setTapeOn((on) => !on);
  }

  const staged = mode === "screen" || locked;
  const status =
    mode === "screen"
      ? (notice ?? FACE_OFF_COPY.onScreen)
      : !live
        ? FACE_OFF_COPY.starting
        : locked
          ? null
          : code?.kind === "other"
            ? FACE_OFF_COPY.otherShow
            : code?.kind === "foreign"
              ? FACE_OFF_COPY.foreign
              : FACE_OFF_COPY.qrScanning;

  return (
    <div
      ref={root}
      className={cx(
        "fixed inset-0 z-[65] touch-none select-none overflow-hidden",
        mode === "screen"
          ? "bg-[radial-gradient(ellipse_at_50%_40%,#1a1d24_0%,#07080a_70%)]"
          : "bg-black",
      )}
      role="dialog"
      aria-label={FACE_OFF_COPY.title}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
    >
      <div ref={wrapper} className="absolute">
        <video
          ref={video}
          muted
          playsInline
          autoPlay
          className={cx("absolute inset-0 h-full w-full", mode === "screen" && "hidden")}
        />
        <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
        {bout ? (
          <>
            <div ref={redPlate} className="pointer-events-none absolute left-0 top-0 opacity-0" aria-hidden>
              <div className="absolute bottom-0 right-0 w-max max-w-[42vw]">
                <Plate key={`${bout.number}-red-${names}`} fighter={bout.red} on={names} />
              </div>
            </div>
            <div ref={bluePlate} className="pointer-events-none absolute left-0 top-0 opacity-0" aria-hidden>
              <div className="absolute bottom-0 left-0 w-max max-w-[42vw]">
                <Plate key={`${bout.number}-blue-${names}`} fighter={bout.blue} on={names} />
              </div>
            </div>
            <div ref={versusMark} className="pointer-events-none absolute left-0 top-0 opacity-0" aria-hidden>
              {versus ? (
                <span
                  key={bout.number}
                  className="anim-stamp display text-gold absolute -translate-x-1/2 -translate-y-1/2 text-5xl [text-shadow:0_0_18px_rgba(240,192,74,0.75),0_2px_10px_#000]"
                >
                  V
                </span>
              ) : null}
            </div>
          </>
        ) : null}
      </div>

      <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
        <div className="pointer-events-auto flex items-start justify-between gap-3 bg-gradient-to-b from-black/75 to-transparent p-4 pb-10">
          <div className="min-w-0 max-w-[72%]">
            {bout && staged ? (
              <>
                <p className="display text-gold text-lg leading-none">{bout.label}</p>
                <p className="text-chalk/80 mt-1 text-[0.6rem] uppercase tracking-wider">{bout.classLine}</p>
              </>
            ) : null}
            {status ? (
              <p role="status" className={cx("text-chalk text-sm leading-snug", bout && staged && "mt-2 text-xs")}>
                {status}
              </p>
            ) : null}
            {code?.kind === "other" && code.href && !locked ? (
              <a href={code.href} className="label text-gold mt-2 inline-block underline">
                {FACE_OFF_COPY.otherShowLink}
              </a>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => onClose()}
            className="bg-ink/70 border-chalk/30 text-chalk label shrink-0 border px-3 py-2"
          >
            {FACE_OFF_COPY.close}
          </button>
        </div>

        <div className="pointer-events-auto grid gap-3 bg-gradient-to-t from-black/85 to-transparent p-4 pt-12">
          {mode === "camera" && live && hint && !locked ? (
            <div className="bg-ink/90 border-gold/40 border p-3">
              <p className="text-chalk text-sm leading-relaxed">{FACE_OFF_COPY.qrHint}</p>
              <button
                type="button"
                onClick={() => setMode("screen")}
                className="label hover:text-chalk mt-2 underline"
              >
                {FACE_OFF_COPY.showHere}
              </button>
            </div>
          ) : null}
          {mode === "screen" ? (
            <button
              type="button"
              onClick={() => {
                setNotice(null);
                setLive(false);
                setHint(false);
                setMode("camera");
              }}
              className="bg-chalk text-ink display py-3 text-lg"
            >
              {FACE_OFF_COPY.tryCamera}
            </button>
          ) : null}
          {staged && bout?.tape && !tapeOn ? (
            <p className="text-chalk/80 text-center text-xs">{FACE_OFF_COPY.tapeHint}</p>
          ) : null}
          {bout ? <BoutSwitcher bout={bout} count={bouts.length} onStep={onStep} tone="camera" /> : null}
          {mode === "camera" ? (
            <p className="text-ash-dim text-center text-[0.6rem]">{FACE_OFF_COPY.cameraPrivacy}</p>
          ) : null}
          {debug ? <p className="text-center font-mono text-[0.6rem] text-lime-300">{debug}</p> : null}
        </div>
      </div>
    </div>
  );
}

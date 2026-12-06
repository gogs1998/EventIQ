"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { BoutSwitcher } from "@/components/face-off/controls";
import { CameraFrames, type Frame } from "@/components/face-off/camera-frames";
import { createReader, type Detection, type QrReader } from "@/components/face-off/qr-detect";
import { QrScene, stageMatrix } from "@/components/face-off/qr-scene";
import { cx } from "@/lib/cx";
import {
  FACE_OFF_COPY,
  matchShowCode,
  type CodeMatch,
  type FaceOffBout,
} from "@/lib/face-off";
import {
  assumedIntrinsics,
  estimateFocal,
  homography,
  HOLD_MS,
  FADE_OUT_MS,
  modelViewMatrix,
  poseFromHomography,
  PoseFilter,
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
const STAGE_FOV = 48;
/** The on-screen stage's view: a little round from the front, from above the table. */
const STAGE_YAW = 0;
const STAGE_ELEVATION = 0.5;
const SWIPE_PX = 48;

type Mode = "camera" | "screen";

type Tracking = {
  lastSeen: number | null;
  acquiredAt: number;
  near: Quad | null;
  filter: PoseFilter;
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
    filter: new PoseFilter(),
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

/**
 * The hologram arena standing up out of the show's QR code, through the back camera.
 *
 * Each camera frame is uploaded as it arrives and handed to the reader
 * (camera-frames.ts, qr-detect.ts); the pose measured from it (lib/qr-pose.ts)
 * is filtered and kept with that frame, and the frame is drawn only with its
 * own pose, so the arena cannot swim against the picture (qr-scene.ts,
 * compositor.ts). Losing the code — a quick movement, too steep an angle —
 * holds the arena where it was for a moment and then fades it, rather than
 * flickering.
 *
 * Every way this can fail ends on the fighters squared up with a sentence
 * saying why, never on an error: a refused camera goes to the same entrance on
 * screen, a code that will not read keeps the camera running with a hint and a
 * way out, and a code for some other show says so.
 */
export default function QrFaceOff({
  slug,
  eventName,
  showcase,
  bouts,
  index,
  onStep,
  onClose,
}: {
  slug: string;
  eventName: string;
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
  const sceneRef = useRef<QrScene | null>(null);
  const readerRef = useRef<QrReader | null>(null);
  const framesRef = useRef<CameraFrames | null>(null);
  const tracking = useRef<Tracking>(freshTracking());
  const modeRef = useRef<Mode>("camera");
  const offset = useRef({ left: 0, top: 0, width: 1, height: 1 });
  const flags = useRef({ locked: false });
  const matches = useRef(new Map<string, CodeMatch>());
  const pointer = useRef<{ x: number; y: number; at: number } | null>(null);
  const frameHandler = useRef<((frame: Frame) => void) | null>(null);

  const [mode, setMode] = useState<Mode>("camera");
  const [live, setLive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [hint, setHint] = useState(false);
  const [code, setCode] = useState<CodeMatch | null>(null);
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
    // Debugging aids only: the table grid that shows any swim, a frozen
    // moment of the entrance, and a fixed angle on the on-screen stage.
    if (debugging) {
      scene.setGrid(params.has("grid"));
      const at = params.get("t");
      if (at !== null && Number.isFinite(Number(at))) scene.freeze(Number(at));
    }
    const rawPose = debugging && params.has("raw");
    const debugYaw = debugging && params.get("yaw") !== null ? Number(params.get("yaw")) : null;
    const debugElevation = debugging && params.get("elev") !== null ? Number(params.get("elev")) : null;
    layout();

    const handle = (detections: Detection[], frame: Frame) => {
      const t = tracking.current;
      const now = performance.now();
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
      const since = t.lastSeen === null ? Infinity : frame.at - t.lastSeen;
      if (since > SNAP_AFTER_MS) t.filter.reset();
      if (since > HOLD_MS + FADE_OUT_MS) t.acquiredAt = now;
      if (since > REPLAY_AFTER_MS) sceneRef.current?.replay();
      t.near = mine.corners;
      if (!t.k) return;
      // The measured pattern centres where the reader gives them, else the corners.
      const points = mine.points ?? { code: UNIT_SQUARE, image: mine.corners };
      const h = homography(points.code, points.image);
      if (!h) return;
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
      const filtered = t.filter.filter(pose, frame.at / 1000);
      frame.pose = rawPose ? pose : filtered;
      t.lastSeen = frame.at;
    };

    // Every frame the camera delivers is offered to the reader if it is free.
    const onFrame = (frame: Frame) => {
      const t = tracking.current;
      const reader = readerRef.current;
      const element = video.current;
      if (!reader || !element || t.busy) return;
      t.busy = true;
      frame.pending = true;
      const started = performance.now();
      reader
        .read(element, t.near)
        .then((detections) => {
          t.reads++;
          t.readMs = performance.now() - started;
          handle(detections, frame);
        })
        .catch(() => {
          t.near = null;
        })
        .finally(() => {
          t.busy = false;
          frame.pending = false;
        });
    };
    frameHandler.current = onFrame;

    let frame = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const t = tracking.current;
      let opacity = 1;
      if (modeRef.current === "screen") {
        const { width, height } = offset.current;
        const seconds = now / 1000;
        const yaw = debugYaw ?? STAGE_YAW + Math.sin(seconds * 0.3) * 0.22;
        const elevation = debugElevation ?? STAGE_ELEVATION;
        scene.setVideo(null);
        scene.setAnchor(stageMatrix(yaw, elevation, STAGE_FOV, width / height));
      } else {
        const chosen = framesRef.current?.choose(now, (at) => t.filter.predict(at / 1000)) ?? null;
        scene.setVideo(chosen ? chosen.texture : "black");
        opacity = trackingOpacity(t.lastSeen === null ? null : now - t.lastSeen, now - t.acquiredAt);
        if (opacity === 0) scene.setAnchor(null);
        else if (chosen?.pose) scene.setAnchor(modelViewMatrix(chosen.pose));
      }

      try {
        scene.render(now, opacity);
      } catch {
        return;
      }

      const f = flags.current;
      const isLocked = modeRef.current === "camera" && opacity > 0;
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
    scene.setTape(null);
    void scene
      .setBout(bout, eventName)
      .catch(() => {
        // A picture that will not load leaves the stage empty for this bout;
        // the bout line and the arrows still work.
        if (!cancelled) setNotice(FACE_OFF_COPY.failed);
      });
    return () => {
      cancelled = true;
    };
  }, [bout, eventName]);

  useEffect(() => {
    sceneRef.current?.setTape(tapeOn && bout?.tape ? bout.tape : null);
  }, [tapeOn, bout]);

  // The camera, whenever the mode asks for it.
  useEffect(() => {
    modeRef.current = mode;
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
        const scene = sceneRef.current;
        if (scene) {
          const query = new URLSearchParams(window.location.search);
          const strict = query.has("debug") && query.has("strict")
            ? { ready: () => !tracking.current.busy }
            : null;
          const frames = new CameraFrames(element, scene.renderer, (frame) => frameHandler.current?.(frame), strict);
          framesRef.current = frames;
          frames.start();
        }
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
      framesRef.current?.dispose();
      framesRef.current = null;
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
        "bg-black",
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
          // Drawn by the canvas, frame by frame; the element only has to keep playing.
          className="absolute inset-0 h-full w-full opacity-0"
        />
        <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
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

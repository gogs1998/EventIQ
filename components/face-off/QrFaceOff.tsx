"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { BoutSwitcher } from "@/components/face-off/controls";
import { ArenaSound, rememberedMute } from "@/components/face-off/arena-sound";
import { CameraFrames, type Frame } from "@/components/face-off/camera-frames";
import { appFonts, fitText } from "@/components/face-off/canvas";
import { createReader, type Detection, type QrReader } from "@/components/face-off/qr-detect";
import { QrScene, stageMatrix } from "@/components/face-off/qr-scene";
import { cx } from "@/lib/cx";
import { beatsBetween } from "@/lib/hologram";
import {
  FACE_OFF_COPY,
  matchShowCode,
  selfieFileName,
  selfieStrip,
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
  const flags = useRef({ locked: false, ready: false });
  const matches = useRef(new Map<string, CodeMatch>());
  const pointer = useRef<{ x: number; y: number; at: number } | null>(null);
  const frameHandler = useRef<((frame: Frame) => void) | null>(null);
  const sound = useRef<ArenaSound | null>(null);
  const clock = useRef(-1);
  const opacityRef = useRef(0);
  const orbit = useRef({ yaw: 0, elevation: 0, touchedAt: -Infinity });
  const boutRef = useRef<FaceOffBout | undefined>(undefined);
  const composeRef = useRef<(() => Promise<HTMLCanvasElement | null>) | null>(null);

  const [mode, setMode] = useState<Mode>("camera");
  const [live, setLive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [hint, setHint] = useState(false);
  const [code, setCode] = useState<CodeMatch | null>(null);
  const [tapeOn, setTapeOn] = useState(false);
  const [debug, setDebug] = useState<string | null>(null);
  const [muted, setMuted] = useState(rememberedMute);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const bout = bouts[index];
  useEffect(() => {
    boutRef.current = bout;
  }, [bout]);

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
      scene.setFit(W / height);
    } else {
      offset.current = { left: 0, top: 0, width: W, height: H };
      scene.resize(W, H, STAGE_FOV);
      scene.setFit(null);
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
      const hooks = window as unknown as {
        __faceOffFreeze?: (seconds: number | null) => void;
        __faceOffCapture?: () => Promise<string | null>;
      };
      hooks.__faceOffFreeze = (seconds) => scene.freeze(seconds);
      hooks.__faceOffCapture = async () => (await composeRef.current?.())?.toDataURL("image/jpeg", 0.9) ?? null;
    }
    const rawPose = debugging && params.has("raw");
    const debugYaw = debugging && params.get("yaw") !== null ? Number(params.get("yaw")) : null;
    const debugElevation = debugging && params.get("elev") !== null ? Number(params.get("elev")) : null;
    // For looking a figure in the face: ?debug=1&close=red brings the on-screen view up to that corner's head.
    const debugClose = debugging ? ({ red: -1, blue: 1 } as Record<string, number>)[params.get("close") ?? ""] ?? 0 : 0;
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
        // A slow turn of its own, until somebody turns it by hand.
        const o = orbit.current;
        const idle = Math.min(1, Math.max(0, (now - o.touchedAt - 4000) / 3000));
        const yaw = debugYaw ?? STAGE_YAW + o.yaw + Math.sin(seconds * 0.3) * 0.22 * idle;
        const elevation = debugElevation ?? STAGE_ELEVATION + o.elevation;
        scene.setVideo(null);
        scene.setAnchor(stageMatrix(yaw, elevation, STAGE_FOV, width / height, scene.standing, debugClose));
      } else {
        const chosen = framesRef.current?.choose(now, (at) => t.filter.predict(at / 1000)) ?? null;
        scene.setVideo(chosen ? chosen.texture : "black");
        opacity = trackingOpacity(t.lastSeen === null ? null : now - t.lastSeen, now - t.acquiredAt);
        if (opacity === 0) scene.setAnchor(null);
        else if (chosen?.pose) scene.setAnchor(modelViewMatrix(chosen.pose));
      }

      opacityRef.current = opacity;
      try {
        const result = scene.render(now, opacity);
        if (debugging) (window as unknown as { __faceOffClock?: number }).__faceOffClock = result.seconds;
        // The hints and the camera button wait until there is something to tap.
        const isReady = result.arena.plates > 0.5 && opacity > 0;
        if (isReady !== flags.current.ready) setReady((flags.current.ready = isReady));
        // The sound follows the entrance's own clock, beat by beat.
        const voice = sound.current;
        if (voice) {
          if (!result.running || result.seconds < clock.current) {
            if (clock.current > 0) voice.hush();
            clock.current = -1;
          }
          if (result.running) {
            for (const beat of beatsBetween(clock.current, result.seconds, boutRef.current?.rows.length ?? 0)) voice.play(beat);
            clock.current = result.seconds;
          }
        }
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
    sound.current = new ArenaSound();
    // Allowed straight away where the tap that opened this still counts.
    sound.current.unlock();
    return () => {
      sound.current?.dispose();
      sound.current = null;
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
    scene.select(null);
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
    sound.current?.unlock();
    pointer.current = { x: event.clientX, y: event.clientY, at: performance.now() };
  }

  function onPointerMove(event: PointerEvent) {
    const from = pointer.current;
    if (!from || mode !== "screen" || (event.target as HTMLElement).closest("button, a")) return;
    // On the screen stage a drag walks round the fighters.
    const o = orbit.current;
    o.yaw = Math.max(-1.1, Math.min(1.1, o.yaw - event.movementX * 0.006));
    o.elevation = Math.max(-0.3, Math.min(0.45, o.elevation + event.movementY * 0.004));
    o.touchedAt = performance.now();
  }

  function onPointerUp(event: PointerEvent) {
    const from = pointer.current;
    pointer.current = null;
    if (!from || (event.target as HTMLElement).closest("button, a")) return;
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    const quick = performance.now() - from.at < 300;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy) && (mode === "camera" || quick)) {
      onStep(dx < 0 ? 1 : -1);
      return;
    }
    const staged = mode === "screen" || locked;
    const scene = sceneRef.current;
    const box = wrapper.current?.getBoundingClientRect();
    if (Math.hypot(dx, dy) >= 12 || !staged || !scene || !box) return;
    const picked = scene.pick(event.clientX - box.left, event.clientY - box.top);
    if (picked === "versus") {
      if (bout?.tape) setTapeOn((on) => !on);
      return;
    }
    if (picked) scene.select(scene.selection === picked ? null : picked);
    else if (scene.selection) scene.select(null);
    else if (tapeOn) setTapeOn(false);
  }

  function toggleSound() {
    const voice = sound.current;
    voice?.unlock();
    const next = !muted;
    voice?.setMuted(next);
    setMuted(next);
  }

  /**
   * The camera picture and the hologram as one photograph, with the show's
   * name along the foot, to share or keep. Made on the phone and never sent.
   */
  async function composeMoment(): Promise<HTMLCanvasElement | null> {
    const scene = sceneRef.current;
    const host = root.current;
    if (!scene || !host || !bout) return null;
    const { left, top } = offset.current;
    const shot = scene.capture(performance.now(), opacityRef.current, {
      x: Math.max(0, -left),
      y: Math.max(0, -top),
      width: Math.min(host.clientWidth, offset.current.width),
      height: Math.min(host.clientHeight, offset.current.height),
    });
    const fonts = await appFonts();
    const strip = Math.round(shot.height * 0.07);
    const out = document.createElement("canvas");
    out.width = shot.width;
    out.height = shot.height + strip;
    const context = out.getContext("2d")!;
    context.drawImage(shot, 0, 0);
    context.fillStyle = "#07080a";
    context.fillRect(0, shot.height, out.width, strip);
    context.fillStyle = "#e8121f";
    context.fillRect(0, shot.height, out.width / 2, Math.max(2, strip * 0.05));
    context.fillStyle = "#1668f0";
    context.fillRect(out.width / 2, shot.height, out.width / 2, Math.max(2, strip * 0.05));
    const text = selfieStrip(eventName, bout).toUpperCase();
    context.fillStyle = "#f4f5f7";
    context.textAlign = "center";
    context.textBaseline = "middle";
    fitText(context, text, fonts.display, Math.round(strip * 0.5), out.width * 0.9);
    context.fillText(text, out.width / 2, shot.height + strip / 2 + 2);
    return out;
  }
  useEffect(() => {
    composeRef.current = composeMoment;
  });

  async function captureMoment() {
    if (!bout || busy) return;
    setBusy(true);
    try {
      const out = await composeMoment();
      if (!out) return;
      const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/jpeg", 0.92));
      if (!blob) return;
      const file = new File([blob], selfieFileName(slug, bout), { type: "image/jpeg" });
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: selfieStrip(eventName, bout) });
          return;
        } catch (error) {
          // Dismissing the share sheet is an answer, not a failure.
          if ((error as DOMException)?.name === "AbortError") return;
        }
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = selfieFileName(slug, bout);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } finally {
      setBusy(false);
    }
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
      onPointerMove={onPointerMove}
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
          <div className="flex shrink-0 flex-col items-end gap-2">
            <button
              type="button"
              onClick={() => onClose()}
              className="bg-ink/70 border-chalk/30 text-chalk label border px-3 py-2"
            >
              {FACE_OFF_COPY.close}
            </button>
            <button
              type="button"
              onClick={toggleSound}
              aria-pressed={!muted}
              className="bg-ink/60 border-chalk/20 text-chalk/80 label border px-2 py-1 text-[0.55rem]"
            >
              {muted ? FACE_OFF_COPY.soundOff : FACE_OFF_COPY.soundOn}
            </button>
          </div>
        </div>

        <div className="pointer-events-auto grid gap-2.5 bg-gradient-to-t from-black/70 via-black/35 to-transparent p-4 pt-10">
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
              className="bg-chalk text-ink display py-2.5 text-base"
            >
              {FACE_OFF_COPY.tryCamera}
            </button>
          ) : null}
          {staged && ready && bout ? (
            <div className="flex items-center justify-between gap-3">
              <p className="text-chalk/75 text-[0.65rem] leading-snug [text-shadow:0_1px_4px_#000]">
                {bout.tape ? FACE_OFF_COPY.arenaHint : FACE_OFF_COPY.arenaHintNoTape}
                {mode === "screen" ? ` ${FACE_OFF_COPY.arenaDrag}` : null}
              </p>
              <button
                type="button"
                onClick={captureMoment}
                disabled={busy}
                className="border-gold/60 text-gold label shrink-0 border bg-black/50 px-3 py-2"
              >
                {FACE_OFF_COPY.arenaCapture}
              </button>
            </div>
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

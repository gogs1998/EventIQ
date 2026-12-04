"use client";

import { useEffect, useRef, useState } from "react";
import { appFonts, fitText, loadImage } from "@/components/face-off/canvas";
import { BoutSwitcher, useSwipe } from "@/components/face-off/controls";
import {
  FACE_OFF_COPY,
  selfieFileName,
  selfieStrip,
  type FaceOffBout,
  type FaceOffFighter,
} from "@/lib/face-off";

/**
 * The frame, as fractions of the photograph. The preview is laid out from these
 * and the capture is drawn from them, so what is saved is what was on screen.
 */
const WIDTH = 1080;
const HEIGHT = 1350;
const STRIP = 0.075;
const FIGURE = 0.74;
/** How far each fighter hangs off their edge of the frame, as a share of their own width. */
const OVERHANG = 0.16;

type Shot = { blob: Blob; url: string };

function figureStyle(fighter: FaceOffFighter) {
  const red = fighter.corner === "red";
  return {
    height: `${FIGURE * 100}%`,
    bottom: `${STRIP * 100}%`,
    [red ? "left" : "right"]: 0,
    transform: `translateX(${red ? -OVERHANG * 100 : OVERHANG * 100}%)`,
    // A photograph is a rectangle; it fades out at the foot instead of ending.
    maskImage:
      fighter.portrait.kind === "cutout"
        ? undefined
        : "linear-gradient(to bottom, #000 70%, transparent)",
  } as const;
}

async function drawFighter(context: CanvasRenderingContext2D, fighter: FaceOffFighter) {
  const image = await loadImage(fighter.portrait.src);
  const height = HEIGHT * FIGURE;
  const width = height * (image.naturalWidth / image.naturalHeight);
  const red = fighter.corner === "red";
  const x = red ? -OVERHANG * width : WIDTH - (1 - OVERHANG) * width;
  const y = HEIGHT * (1 - STRIP) - height;

  if (fighter.portrait.kind === "cutout") {
    context.drawImage(image, x, y, width, height);
    return;
  }
  const layer = document.createElement("canvas");
  layer.width = Math.round(width);
  layer.height = Math.round(height);
  const ink = layer.getContext("2d")!;
  ink.drawImage(image, 0, 0, layer.width, layer.height);
  const fade = ink.createLinearGradient(0, 0, 0, layer.height);
  fade.addColorStop(0.7, "rgba(0,0,0,1)");
  fade.addColorStop(1, "rgba(0,0,0,0)");
  ink.globalCompositeOperation = "destination-in";
  ink.fillStyle = fade;
  ink.fillRect(0, 0, layer.width, layer.height);
  context.drawImage(layer, x, y);
}

/**
 * The spectator between the two fighters, through the front camera.
 *
 * The photograph is drawn on a canvas in this browser and handed to the phone's
 * own share sheet or saved as a file. It is never sent to us: there is no
 * endpoint for it to go to, which is the simplest way to keep that promise.
 */
export default function SelfieFaceOff({
  slug,
  eventName,
  bouts,
  index,
  onStep,
  onClose,
}: {
  slug: string;
  eventName: string;
  bouts: FaceOffBout[];
  index: number;
  onStep: (delta: number) => void;
  onClose: (notice?: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [shot, setShot] = useState<Shot | null>(null);
  const swipe = useSwipe(onStep);
  const bout = bouts[index];

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | null = null;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 1600 } },
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        const element = video.current;
        if (!element) return;
        element.srcObject = stream;
        await element.play();
        if (!cancelled) setLive(true);
      } catch {
        if (!cancelled) onClose(FACE_OFF_COPY.selfieNoCamera);
      }
    })();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [onClose]);

  useEffect(() => () => {
    if (shot) URL.revokeObjectURL(shot.url);
  }, [shot]);

  async function capture() {
    const element = video.current;
    if (!element || !bout || busy) return;
    setBusy(true);
    try {
      const fonts = await appFonts();
      const canvas = document.createElement("canvas");
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#07080a";
      context.fillRect(0, 0, WIDTH, HEIGHT);

      // The camera, cropped to fill the frame and mirrored as the preview is.
      const vw = element.videoWidth;
      const vh = element.videoHeight;
      const scale = Math.max(WIDTH / vw, HEIGHT / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      context.save();
      context.translate(WIDTH, 0);
      context.scale(-1, 1);
      context.drawImage(element, (WIDTH - dw) / 2, (HEIGHT - dh) / 2, dw, dh);
      context.restore();

      await drawFighter(context, bout.red);
      await drawFighter(context, bout.blue);

      const strip = HEIGHT * STRIP;
      context.fillStyle = "rgba(7, 8, 10, 0.85)";
      context.fillRect(0, HEIGHT - strip, WIDTH, strip);
      context.fillStyle = "#e8121f";
      context.fillRect(0, HEIGHT - strip, WIDTH / 2, 4);
      context.fillStyle = "#1668f0";
      context.fillRect(WIDTH / 2, HEIGHT - strip, WIDTH / 2, 4);
      const text = selfieStrip(eventName, bout).toUpperCase();
      context.fillStyle = "#f4f5f7";
      context.textAlign = "center";
      context.textBaseline = "middle";
      fitText(context, text, fonts.display, 46, WIDTH - 80);
      context.fillText(text, WIDTH / 2, HEIGHT - strip / 2 + 2);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.92),
      );
      if (blob) setShot({ blob, url: URL.createObjectURL(blob) });
    } finally {
      setBusy(false);
    }
  }

  async function share() {
    if (!shot || !bout) return;
    const file = new File([shot.blob], selfieFileName(slug, bout), { type: "image/jpeg" });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: selfieStrip(eventName, bout) });
        return;
      } catch (error) {
        // Dismissing the share sheet is an answer, not a failure.
        if ((error as DOMException)?.name === "AbortError") return;
      }
    }
    save();
  }

  function save() {
    if (!shot || !bout) return;
    const link = document.createElement("a");
    link.href = shot.url;
    link.download = selfieFileName(slug, bout);
    link.click();
  }

  return (
    <div
      className="bg-ink fixed inset-0 z-[65] flex flex-col"
      role="dialog"
      aria-label={FACE_OFF_COPY.selfieButton}
    >
      <div className="flex items-center justify-between gap-3 p-4">
        <p className="text-ash text-xs leading-snug">{FACE_OFF_COPY.privacy}</p>
        <button
          type="button"
          onClick={() => onClose()}
          className="border-chalk/30 text-chalk label shrink-0 border px-3 py-2"
        >
          {FACE_OFF_COPY.close}
        </button>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center px-4">
        <div
          className="relative aspect-[4/5] max-h-full w-full max-w-md overflow-hidden bg-black"
          {...(shot ? {} : swipe)}
        >
          {/* Kept mounted under the result, so "take another" has a camera to go back to. */}
          <video
            ref={video}
            muted
            playsInline
            autoPlay
            className="absolute inset-0 h-full w-full -scale-x-100 object-cover"
          />
          {!live && !shot ? (
            <p className="text-ash absolute inset-0 flex items-center justify-center text-sm">
              {FACE_OFF_COPY.starting}
            </p>
          ) : null}
          {bout && !shot ? (
            <>
              {[bout.red, bout.blue].map((fighter) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={fighter.id}
                  src={fighter.portrait.src}
                  alt={fighter.name}
                  className="pointer-events-none absolute w-auto max-w-none select-none"
                  style={figureStyle(fighter)}
                />
              ))}
              <div
                className="bg-ink/85 absolute inset-x-0 bottom-0 flex items-center justify-center"
                style={{ height: `${STRIP * 100}%` }}
              >
                <div className="absolute inset-x-0 top-0 flex h-[3px]">
                  <span className="bg-red-corner flex-1" />
                  <span className="bg-blue-corner flex-1" />
                </div>
                <span className="display text-chalk truncate px-4 text-sm uppercase sm:text-base">
                  {selfieStrip(eventName, bout)}
                </span>
              </div>
            </>
          ) : null}
          {shot ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={shot.url} alt={FACE_OFF_COPY.selfieButton} className="absolute inset-0 h-full w-full object-cover" />
          ) : null}
        </div>
      </div>

      <div className="grid gap-3 p-4">
        {shot ? (
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={share} className="bg-chalk text-ink display py-3 text-lg">
              {FACE_OFF_COPY.share}
            </button>
            <button
              type="button"
              onClick={save}
              className="border-chalk/40 text-chalk display border py-3 text-lg"
            >
              {FACE_OFF_COPY.save}
            </button>
            <button
              type="button"
              onClick={() => setShot(null)}
              className="label hover:text-chalk col-span-2 py-2 transition-colors"
            >
              {FACE_OFF_COPY.retake}
            </button>
          </div>
        ) : (
          <>
            {bout ? <BoutSwitcher bout={bout} count={bouts.length} onStep={onStep} /> : null}
            <button
              type="button"
              onClick={capture}
              disabled={!live || busy}
              className="bg-chalk text-ink display py-3 text-lg disabled:opacity-50"
            >
              {FACE_OFF_COPY.capture}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

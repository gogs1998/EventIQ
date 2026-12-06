"use client";

import { useCallback, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { BoutSwitcher, useSwipe } from "@/components/face-off/controls";
import { FaceOffStage } from "@/components/face-off/FaceOffStage";
import { FACE_OFF_COPY, stepIndex, type FaceOffBout } from "@/lib/face-off";

// Neither of these is in the programme's bundle or the Worker's: they load when
// somebody taps for the camera, and never on the server.
const ArFaceOff = dynamic(() => import("@/components/face-off/ArFaceOff"), { ssr: false });
const FloorFaceOff = dynamic(() => import("@/components/face-off/FloorFaceOff"), { ssr: false });
const QrFaceOff = dynamic(() => import("@/components/face-off/QrFaceOff"), { ssr: false });
const SelfieFaceOff = dynamic(() => import("@/components/face-off/SelfieFaceOff"), { ssr: false });

type Mode =
  | { kind: "stage"; notice?: string }
  | { kind: "qr" }
  | { kind: "floor" }
  | { kind: "ar" }
  | { kind: "selfie" };

export function FaceOff({
  slug,
  eventName,
  bouts,
  initialIndex,
  target,
  showcase = false,
  live = false,
}: {
  slug: string;
  eventName: string;
  bouts: FaceOffBout[];
  initialIndex: number;
  target?: { image: string; mind: string };
  /** Whether this is the show the old short /qr address points at. */
  showcase?: boolean;
  /** Open straight into the camera, as the programme's link does. */
  live?: boolean;
}) {
  const [index, setIndex] = useState(initialIndex);
  const [mode, setMode] = useState<Mode>(live && bouts.length ? { kind: "qr" } : { kind: "stage" });
  const step = useCallback(
    (delta: number) => setIndex((current) => stepIndex(current, delta, bouts.length)),
    [bouts.length],
  );
  const swipe = useSwipe(step);
  const bout = bouts[index];
  const backToStage = useCallback((notice?: string) => setMode({ kind: "stage", notice }), []);

  return (
    <main id="main" tabIndex={-1} className="mx-auto w-full max-w-xl px-4 pb-12 pt-6">
      <div className="flex items-center justify-between gap-3">
        <Link href={`/e/${slug}`} className="label hover:text-chalk transition-colors">
          ‹ Programme
        </Link>
        <span className="label truncate">{eventName}</span>
      </div>

      <h1 className="display mt-6 text-4xl">{FACE_OFF_COPY.title}</h1>

      {!bout ? (
        <p className="text-ash mt-3 text-sm leading-relaxed">{FACE_OFF_COPY.empty}</p>
      ) : (
        <>
          <p className="text-ash mt-2 text-sm leading-relaxed">{FACE_OFF_COPY.intro}</p>

          {mode.kind === "stage" && mode.notice ? (
            <p
              role="status"
              className="border-gold/40 text-chalk mt-4 border px-3 py-2 text-xs leading-relaxed"
            >
              {mode.notice}
            </p>
          ) : null}

          <div className="mt-6 touch-pan-y select-none" {...swipe}>
            <FaceOffStage bout={bout} />
          </div>

          <div className="mt-5">
            <BoutSwitcher bout={bout} count={bouts.length} onStep={step} />
            {bouts.length > 1 ? (
              <p className="text-ash-dim mt-2 text-center text-[0.65rem]">{FACE_OFF_COPY.swipe}</p>
            ) : null}
          </div>

          <div className="mt-6 grid gap-3">
            <button
              type="button"
              onClick={() => setMode({ kind: "qr" })}
              className="bg-chalk text-ink flex flex-col items-start px-4 py-4 text-left"
            >
              <span className="display text-2xl leading-none">{FACE_OFF_COPY.qrButton}</span>
              <span className="mt-1 text-xs opacity-75">{FACE_OFF_COPY.qrNote}</span>
            </button>
            <p className="label text-ash-dim mt-2">{FACE_OFF_COPY.moreWays}</p>
            <button
              type="button"
              onClick={() => setMode({ kind: "floor" })}
              className="border-chalk/40 hover:border-chalk flex flex-col items-start border px-4 py-3 text-left transition-colors"
            >
              <span className="display text-lg leading-none">{FACE_OFF_COPY.floorButton}</span>
              <span className="text-ash mt-1 text-xs">{FACE_OFF_COPY.floorNote}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                target ? setMode({ kind: "ar" }) : backToStage(FACE_OFF_COPY.noCard)
              }
              className="border-chalk/40 hover:border-chalk flex flex-col items-start border px-4 py-3 text-left transition-colors"
            >
              <span className="display text-lg leading-none">{FACE_OFF_COPY.arButton}</span>
              <span className="text-ash mt-1 text-xs">{FACE_OFF_COPY.arNote}</span>
            </button>
            <button
              type="button"
              onClick={() => setMode({ kind: "selfie" })}
              className="border-chalk/40 hover:border-chalk flex flex-col items-start border px-4 py-3 text-left transition-colors"
            >
              <span className="display text-lg leading-none">{FACE_OFF_COPY.selfieButton}</span>
              <span className="text-ash mt-1 text-xs">
                {FACE_OFF_COPY.selfieNote}. {FACE_OFF_COPY.privacy}
              </span>
            </button>
          </div>

          {target ? (
            <p className="mt-6 text-center">
              <Link
                href={`/e/${slug}/face-off/card`}
                className="label hover:text-chalk transition-colors"
              >
                {FACE_OFF_COPY.printCard}
              </Link>
            </p>
          ) : null}

          {mode.kind === "qr" ? (
            <QrFaceOff
              slug={slug}
              eventName={eventName}
              showcase={showcase}
              bouts={bouts}
              index={index}
              onStep={step}
              onClose={backToStage}
            />
          ) : null}
          {mode.kind === "floor" ? (
            <FloorFaceOff bouts={bouts} index={index} onStep={step} onClose={backToStage} />
          ) : null}
          {mode.kind === "ar" && target ? (
            <ArFaceOff
              bouts={bouts}
              index={index}
              onStep={step}
              mind={target.mind}
              onClose={backToStage}
            />
          ) : null}
          {mode.kind === "selfie" ? (
            <SelfieFaceOff
              slug={slug}
              eventName={eventName}
              bouts={bouts}
              index={index}
              onStep={step}
              onClose={backToStage}
            />
          ) : null}
        </>
      )}
    </main>
  );
}

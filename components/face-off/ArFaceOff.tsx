"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { MindARThree } from "mind-ar/dist/mindar-image-three.prod.js";
import { appFonts, fitText, type AppFonts } from "@/components/face-off/canvas";
import { BoutSwitcher, useSwipe } from "@/components/face-off/controls";
import { FaceOffStage } from "@/components/face-off/FaceOffStage";
import { FACE_OFF_COPY, type FaceOffBout, type FaceOffFighter } from "@/lib/face-off";

/** How long the camera looks for the card before the on-screen face-off is offered. */
const NOT_FOUND_MS = 8000;

/**
 * Sizes in the tracker's units, where the printed artwork is one unit wide and
 * its centre is the origin. A fighter about two-thirds the card's width tall
 * reads as standing on it rather than towering over the table.
 */
const FIGURE_HEIGHT = 0.62;
const FIGURE_SPREAD = 0.24;
const TURN_IN = 0.5;

const CORNER_COLOUR = { red: "#e8121f", blue: "#1668f0" } as const;

type Status = "starting" | "scanning" | "found";

function dispose(object: THREE.Object3D) {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh | THREE.Sprite;
    mesh.geometry?.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      if (!material) continue;
      (material as THREE.MeshBasicMaterial).map?.dispose();
      material.dispose();
    }
  });
}

/** A floating label, drawn as canvas text in the app's own faces. */
function labelSprite(draw: (context: CanvasRenderingContext2D) => void, width: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const context = canvas.getContext("2d")!;
  draw(context);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }),
  );
  sprite.scale.set(width, width / 2, 1);
  sprite.renderOrder = 2;
  return sprite;
}

function fighterLabel(fighter: FaceOffFighter, fonts: AppFonts) {
  const red = fighter.corner === "red";
  return labelSprite((context) => {
    context.fillStyle = "rgba(7, 8, 10, 0.78)";
    context.fillRect(0, 0, 512, 256);
    context.fillStyle = CORNER_COLOUR[fighter.corner];
    context.fillRect(red ? 0 : 500, 0, 12, 256);
    context.textAlign = red ? "left" : "right";
    context.textBaseline = "alphabetic";
    const x = red ? 32 : 480;
    let y = 52;
    if (fighter.lead) {
      context.fillStyle = "#9aa1ad";
      fitText(context, fighter.lead.toUpperCase(), fonts.sans, 30, 440);
      context.fillText(fighter.lead.toUpperCase(), x, y);
      y += 6;
    }
    context.fillStyle = "#f4f5f7";
    const px = fitText(context, fighter.last.toUpperCase(), fonts.display, 92, 440);
    y += px * 0.95;
    context.fillText(fighter.last.toUpperCase(), x, y);
    if (fighter.nickname) {
      y += 40;
      context.fillStyle = "#f0c04a";
      fitText(context, `“${fighter.nickname}”`, `italic ${fonts.sans}`, 30, 440);
      context.fillText(`“${fighter.nickname}”`, x, y);
    }
    context.fillStyle = "#f4f5f7";
    context.font = `26px ${fonts.mono}`;
    for (const line of fighter.stats) {
      y += 36;
      if (y > 246) break;
      context.fillText(line, x, y);
    }
  }, 0.34);
}

function boutLabel(bout: FaceOffBout, fonts: AppFonts) {
  return labelSprite((context) => {
    context.textAlign = "center";
    context.fillStyle = "#f0c04a";
    fitText(context, bout.label.toUpperCase(), fonts.display, 64, 480);
    context.fillText(bout.label.toUpperCase(), 256, 150);
    context.fillStyle = "#f4f5f7";
    fitText(context, bout.classLine.toUpperCase(), fonts.mono, 26, 480);
    context.fillText(bout.classLine.toUpperCase(), 256, 196);
  }, 0.3);
}

async function figure(fighter: FaceOffFighter, fonts: AppFonts) {
  const texture = await new THREE.TextureLoader().loadAsync(fighter.portrait.src);
  texture.colorSpace = THREE.SRGBColorSpace;
  const image = texture.image as HTMLImageElement;
  const width = FIGURE_HEIGHT * (image.width / image.height);
  const geometry = new THREE.PlaneGeometry(width, FIGURE_HEIGHT);
  // Feet on the card rather than the middle of the picture.
  geometry.translate(0, FIGURE_HEIGHT / 2, 0);
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      alphaTest: 0.04,
      side: THREE.DoubleSide,
    }),
  );
  const red = fighter.corner === "red";
  mesh.rotation.y = red ? TURN_IN : -TURN_IN;

  const label = fighterLabel(fighter, fonts);
  label.position.set(red ? -0.1 : 0.1, FIGURE_HEIGHT + 0.12, 0);

  // Stood up out of the plane of the card: the holder's y is the card's normal.
  const holder = new THREE.Group();
  holder.rotation.x = Math.PI / 2;
  holder.position.set(red ? -FIGURE_SPREAD : FIGURE_SPREAD, -0.12, 0);
  holder.add(mesh, label);
  return holder;
}

async function cameraDenied(): Promise<boolean> {
  try {
    const state = await navigator.permissions.query({ name: "camera" as PermissionName });
    return state.state === "denied";
  } catch {
    return false;
  }
}

function stopQuietly(mindar: MindARThree) {
  try {
    mindar.renderer.setAnimationLoop(null);
    mindar.stop();
  } catch {
    // stop() reads state start() never got as far as setting.
  }
  mindar.renderer.dispose();
}

/**
 * The fighters standing on the printed face-off card, through the back camera.
 *
 * Every way this can fail ends on the on-screen face-off with a sentence saying
 * why, never on an error: the libraries not loading, the camera refused, WebGL
 * missing, or the card simply not in view — the last of those without leaving
 * the camera, so pointing it at the card still works once the hint has shown.
 */
export default function ArFaceOff({
  bouts,
  index,
  onStep,
  mind,
  onClose,
}: {
  bouts: FaceOffBout[];
  index: number;
  onStep: (delta: number) => void;
  mind: string;
  onClose: (notice?: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const anchor = useRef<THREE.Group | null>(null);
  const [fonts, setFonts] = useState<AppFonts | null>(null);
  const [status, setStatus] = useState<Status>("starting");
  const [notFound, setNotFound] = useState(false);
  const swipe = useSwipe(onStep);
  const bout = bouts[index];

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let cancelled = false;
    let mindar: MindARThree | null = null;

    void (async () => {
      try {
        const [{ MindARThree }, loadedFonts] = await Promise.all([
          import("mind-ar/dist/mindar-image-three.prod.js"),
          appFonts(),
        ]);
        if (cancelled) return;
        mindar = new MindARThree({
          container,
          imageTargetSrc: mind,
          maxTrack: 1,
          uiLoading: "no",
          uiScanning: "no",
          uiError: "no",
          // Steadier than MindAR's defaults, at the cost of a little lag: a
          // figure that shivers on a table reads as broken.
          filterMinCF: 0.0001,
          filterBeta: 0.001,
        });
        const target = mindar.addAnchor(0);
        target.onTargetFound = () => {
          setStatus("found");
          setNotFound(false);
        };
        target.onTargetLost = () => setStatus("scanning");
        anchor.current = target.group;
        setFonts(loadedFonts);

        await mindar.start();
        if (cancelled) return;
        setStatus((current) => (current === "found" ? current : "scanning"));
        const running = mindar;
        running.renderer.setAnimationLoop(() => running.renderer.render(running.scene, running.camera));
      } catch {
        if (cancelled) return;
        onClose((await cameraDenied()) ? FACE_OFF_COPY.noCamera : FACE_OFF_COPY.failed);
      }
    })();

    return () => {
      cancelled = true;
      if (mindar) stopQuietly(mindar);
      if (anchor.current) dispose(anchor.current);
      anchor.current = null;
      container.replaceChildren();
    };
  }, [mind, onClose]);

  // The fighters on the anchor, rebuilt when the bout changes.
  useEffect(() => {
    const group = anchor.current;
    if (!group || !fonts || !bout) return;
    let cancelled = false;
    const stage = new THREE.Group();
    void Promise.all([figure(bout.red, fonts), figure(bout.blue, fonts)])
      .then(([red, blue]) => {
        const title = boutLabel(bout, fonts);
        title.position.set(0, 0.32, 0.5);
        stage.add(red, blue, title);
        if (cancelled) dispose(stage);
        else group.add(stage);
      })
      .catch(() => {
        // A picture that will not load leaves the bout off the card rather than
        // half of it; the arrows still move on.
      });
    return () => {
      cancelled = true;
      group.remove(stage);
      dispose(stage);
    };
  }, [bout, fonts]);

  useEffect(() => {
    if (status !== "scanning") return;
    const timer = window.setTimeout(() => setNotFound(true), NOT_FOUND_MS);
    return () => window.clearTimeout(timer);
  }, [status]);

  return (
    <div className="fixed inset-0 z-[65] bg-black" role="dialog" aria-label={FACE_OFF_COPY.title}>
      {/* MindAR's video and canvas go in here. Nothing React renders does. */}
      <div ref={host} className="absolute inset-0 overflow-hidden" />

      <div className="absolute inset-0 flex flex-col justify-between" {...swipe}>
        <div className="flex items-start justify-between gap-3 bg-gradient-to-b from-black/70 to-transparent p-4">
          <p role="status" className="text-chalk max-w-[70%] text-sm leading-snug">
            {status === "starting"
              ? FACE_OFF_COPY.starting
              : status === "scanning"
                ? FACE_OFF_COPY.scanning
                : null}
          </p>
          <button
            type="button"
            onClick={() => onClose()}
            className="bg-ink/70 border-chalk/30 text-chalk label border px-3 py-2"
          >
            {FACE_OFF_COPY.close}
          </button>
        </div>

        <div className="grid gap-3 bg-gradient-to-t from-black/80 to-transparent p-4 pt-10">
          {notFound && status === "scanning" && bout ? (
            <div className="bg-ink/90 border-hairline border p-3">
              <p className="text-chalk mb-3 text-xs leading-relaxed">{FACE_OFF_COPY.notFound}</p>
              <FaceOffStage bout={bout} compact />
            </div>
          ) : null}
          {bout ? (
            <BoutSwitcher bout={bout} count={bouts.length} onStep={onStep} tone="camera" />
          ) : null}
        </div>
      </div>
    </div>
  );
}

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { appFonts, type AppFonts } from "@/components/face-off/canvas";
import { BoutSwitcher } from "@/components/face-off/controls";
import { buildFloorModel } from "@/components/face-off/floor-scene";
import { cx } from "@/lib/cx";
import {
  FACE_OFF_COPY,
  floorPlan,
  lifeSizeAvailable,
  type FaceOffBout,
  type FloorScale,
  type FloorStyle,
  type FloorSubject,
} from "@/lib/face-off";

/**
 * Served from this origin, pinned by its file name, and loaded only here.
 *
 * Vendored rather than an npm dependency because the package declares a peer
 * range of three that the card tracker's MindAR build cannot run on, and the
 * minified build bundles its own three anyway — so nothing is shared by
 * installing it, and the install would refuse. See public/face-off/CREDITS.md.
 */
const MODEL_VIEWER_SRC = "/vendor/model-viewer-4.4.0.min.js";

let modelViewer: Promise<void> | null = null;
function loadModelViewer(): Promise<void> {
  if (customElements.get("model-viewer")) return Promise.resolve();
  modelViewer ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.type = "module";
    script.src = MODEL_VIEWER_SRC;
    script.onload = () => void customElements.whenDefined("model-viewer").then(() => resolve());
    script.onerror = () => {
      modelViewer = null;
      reject(new Error("model-viewer did not load"));
    };
    document.head.appendChild(script);
  });
  return modelViewer;
}

function Choice<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="border-hairline flex border">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
          className={cx(
            "min-w-0 flex-1 truncate px-2 py-2 text-xs uppercase tracking-wider",
            value === option.value ? "bg-chalk text-ink" : "text-ash",
            option.disabled && "opacity-40",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The fighters on the floor, or on the table, through `<model-viewer>`.
 *
 * AR modes are WebXR, which Chrome on an ARCore phone runs in the page, and
 * Quick Look on iOS, which takes the USDZ built alongside the GLB. Scene Viewer
 * is left out on purpose: it hands the model's address to a separate Google app
 * to fetch, and this model is a blob that only exists in this tab. A phone with
 * neither gets the model to turn round on screen, which is also the desktop.
 */
export default function FloorFaceOff({
  bouts,
  index,
  onStep,
  onClose,
}: {
  bouts: FaceOffBout[];
  index: number;
  onStep: (delta: number) => void;
  onClose: (notice?: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [fonts, setFonts] = useState<AppFonts | null>(null);
  const [subject, setSubject] = useState<FloorSubject>("both");
  const [style, setStyle] = useState<FloorStyle>("figure");
  const [scale, setScale] = useState<FloorScale>("life");
  const [building, setBuilding] = useState(true);
  const bout = bouts[index];

  const plan = useMemo(() => (bout ? floorPlan(bout, subject, scale) : null), [bout, subject, scale]);
  const lifeOffered = bout
    ? lifeSizeAvailable(subject === "both" ? [bout.red, bout.blue] : [bout[subject]])
    : false;

  useEffect(() => {
    let cancelled = false;
    Promise.all([loadModelViewer(), appFonts()])
      .then(([, loaded]) => {
        if (!cancelled) setFonts(loaded);
      })
      .catch(() => {
        if (!cancelled) onClose(FACE_OFF_COPY.floorFailed);
      });
    return () => {
      cancelled = true;
    };
  }, [onClose]);

  useEffect(() => {
    const container = host.current;
    if (!container || !fonts || !plan) return;
    let cancelled = false;
    const urls: string[] = [];
    setBuilding(true);

    buildFloorModel(plan, style, fonts)
      .then(({ glb, usdz }) => {
        if (cancelled) return;
        const src = URL.createObjectURL(glb);
        const iosSrc = URL.createObjectURL(usdz);
        urls.push(src, iosSrc);

        const viewer = document.createElement("model-viewer");
        const attributes: Record<string, string> = {
          src,
          "ios-src": iosSrc,
          alt: plan.caption,
          ar: "",
          "ar-modes": "webxr quick-look",
          "ar-scale": plan.arScale,
          "ar-placement": "floor",
          "camera-controls": "",
          "touch-action": "pan-y",
          "shadow-intensity": "1",
          "interaction-prompt": "none",
          style: "width:100%;height:100%;background:transparent",
        };
        if (style === "figure") {
          attributes.autoplay = "";
          attributes["animation-name"] = "Guard";
        }
        for (const [name, value] of Object.entries(attributes)) viewer.setAttribute(name, value);

        const button = document.createElement("button");
        button.slot = "ar-button";
        button.type = "button";
        button.textContent = FACE_OFF_COPY.floorView;
        button.className =
          "bg-chalk text-ink display absolute bottom-3 left-1/2 -translate-x-1/2 px-5 py-2.5 text-base";
        viewer.appendChild(button);
        viewer.addEventListener("load", () => setBuilding(false), { once: true });
        viewer.addEventListener("error", () => onClose(FACE_OFF_COPY.floorFailed), { once: true });

        container.replaceChildren(viewer);
      })
      .catch(() => {
        if (!cancelled) onClose(FACE_OFF_COPY.floorFailed);
      });

    return () => {
      cancelled = true;
      container.replaceChildren();
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [plan, style, fonts, onClose]);

  return (
    <div className="bg-ink fixed inset-0 z-[65] flex flex-col" role="dialog" aria-label={FACE_OFF_COPY.floorButton}>
      <div className="flex items-center justify-between gap-3 p-4">
        <p className="text-ash text-xs leading-snug">{FACE_OFF_COPY.floorHint}</p>
        <button
          type="button"
          onClick={() => onClose()}
          className="border-chalk/30 text-chalk label shrink-0 border px-3 py-2"
        >
          {FACE_OFF_COPY.close}
        </button>
      </div>

      <div className="relative min-h-0 flex-1">
        <div ref={host} className="absolute inset-0" />
        {building ? (
          <p role="status" className="text-ash pointer-events-none absolute inset-0 flex items-center justify-center text-sm">
            {FACE_OFF_COPY.floorLoading}
          </p>
        ) : null}
      </div>

      {bout && plan ? (
        <div className="grid gap-2.5 p-4">
          <p className="text-chalk text-center text-xs leading-relaxed">{plan.caption}</p>
          <Choice
            label="Who"
            value={subject}
            onChange={setSubject}
            options={[
              { value: "both", label: FACE_OFF_COPY.floorBoth },
              { value: "red", label: bout.red.last },
              { value: "blue", label: bout.blue.last },
            ]}
          />
          <div className="grid grid-cols-2 gap-2.5">
            <Choice
              label="Style"
              value={style}
              onChange={setStyle}
              options={[
                { value: "figure", label: FACE_OFF_COPY.floorFigure },
                { value: "standee", label: FACE_OFF_COPY.floorStandee },
              ]}
            />
            <Choice
              label="Size"
              value={lifeOffered ? scale : "table"}
              onChange={setScale}
              options={[
                { value: "life", label: FACE_OFF_COPY.floorLifeSize, disabled: !lifeOffered },
                { value: "table", label: FACE_OFF_COPY.floorTableTop },
              ]}
            />
          </div>
          {style === "figure" ? (
            <p className="text-ash-dim text-center text-[0.65rem]">{FACE_OFF_COPY.floorFigureNote}</p>
          ) : null}
          <BoutSwitcher bout={bout} count={bouts.length} onStep={onStep} />
        </div>
      ) : null}
    </div>
  );
}

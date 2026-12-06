/**
 * Finds QR codes in the camera picture. Browser only.
 *
 * Two readers behind one shape. The native BarcodeDetector (Chrome on Android)
 * is fast and gives the code's true corners. Everywhere else — Safari on every
 * iPhone, and desktop Chrome on Windows — jsQR runs in a worker on a shrunken
 * copy of the frame, or on a crop round where the code last was, which is both
 * quicker and finer than the whole picture shrunk.
 */
import { patternPoints, searchRegion, type Quad } from "@/lib/qr-pose";
import { describeCode, type Found } from "@/components/face-off/qr-found";
import type { ReadRequest, ReadResponse } from "@/components/face-off/qr-worker";

/**
 * A code found in the picture. `points` is the pairing a pose should be built
 * from, picture pixels against the code's own units: the measured finder and
 * alignment centres where the reader gives them, otherwise the corners.
 */
export type Detection = { text: string; corners: Quad; points?: { code: Quad; image: Quad } };
export type ReaderKind = "native" | "jsqr";

export interface QrReader {
  readonly kind: ReaderKind;
  /** Where the reading happens, for the debug line: "worker" or "main". */
  readonly where: () => string;
  /** `near` is where the code was last time, if anywhere: a hint, not a promise. */
  read(video: HTMLVideoElement, near: Quad | null): Promise<Detection[]>;
  dispose(): void;
}

type NativeResult = { rawValue: string; cornerPoints: { x: number; y: number }[] };
type NativeDetector = { detect(source: CanvasImageSource): Promise<NativeResult[]> };
type NativeDetectorClass = {
  new (options: { formats: string[] }): NativeDetector;
  getSupportedFormats(): Promise<string[]>;
};

function quad(points: readonly { x: number; y: number }[]): Quad | null {
  if (points.length !== 4) return null;
  const [a, b, c, d] = points;
  return [a!, b!, c!, d!].map(({ x, y }) => ({ x, y })) as unknown as Quad;
}

async function nativeReader(): Promise<QrReader | null> {
  const Detector = (globalThis as { BarcodeDetector?: NativeDetectorClass }).BarcodeDetector;
  if (!Detector) return null;
  try {
    if (!(await Detector.getSupportedFormats()).includes("qr_code")) return null;
    const detector = new Detector({ formats: ["qr_code"] });
    return {
      kind: "native",
      where: () => "native",
      async read(video) {
        const results = await detector.detect(video);
        return results.flatMap((result) => {
          const corners = quad(result.cornerPoints);
          return corners ? [{ text: result.rawValue, corners }] : [];
        });
      },
      dispose() {},
    };
  } catch {
    return null;
  }
}

function toDetection(found: Found, place: (x: number, y: number) => { x: number; y: number }): Detection[] {
  const corners = quad(found.corners.map(([x, y]) => place(x, y)));
  if (!corners) return [];
  const code = patternPoints(found.version);
  const image = found.patterns ? quad(found.patterns.map(([x, y]) => place(x, y))) : null;
  return [{ text: found.text, corners, ...(code && image ? { points: { code, image } } : {}) }];
}

/** The longest side jsQR is handed. Past this a phone spends more time than the extra detail buys. */
const FULL_FRAME_PX = 720;
const CROP_PX = 520;

function jsqrReader(): QrReader {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  let worker: Worker | null = null;
  try {
    worker = new Worker(new URL("./qr-worker.ts", import.meta.url), { type: "module" });
  } catch {
    worker = null;
  }
  let nextId = 0;
  let fullFrames = 0;
  const pending = new Map<number, (response: ReadResponse) => void>();
  let fallback: typeof import("jsqr").default | null = null;

  if (worker) {
    worker.onmessage = (event: MessageEvent<ReadResponse>) => {
      pending.get(event.data.id)?.(event.data);
      pending.delete(event.data.id);
    };
    worker.onerror = () => {
      // A worker that will not start is read on the main thread instead.
      worker?.terminate();
      worker = null;
      for (const resolve of pending.values()) resolve({ id: -1, found: null });
      pending.clear();
    };
  }

  async function decode(request: ReadRequest): Promise<ReadResponse> {
    if (worker) {
      const running = worker;
      return new Promise((resolve) => {
        pending.set(request.id, resolve);
        running.postMessage(request, [request.pixels]);
      });
    }
    fallback ??= (await import("jsqr")).default;
    const code = fallback(new Uint8ClampedArray(request.pixels), request.width, request.height, {
      inversionAttempts: request.invert ? "attemptBoth" : "dontInvert",
    });
    if (!code) return { id: request.id, found: null };
    return { id: request.id, found: describeCode(code) };
  }

  return {
    kind: "jsqr",
    where: () => (worker ? "worker" : "main"),
    async read(video, near) {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return [];
      const region = near ? searchRegion(near, vw, vh) : { x: 0, y: 0, width: vw, height: vh };
      if (region.width < 8 || region.height < 8) return [];
      const limit = near ? CROP_PX : FULL_FRAME_PX;
      const scale = Math.min(1, limit / Math.max(region.width, region.height));
      const width = Math.max(1, Math.round(region.width * scale));
      const height = Math.max(1, Math.round(region.height * scale));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.drawImage(video, region.x, region.y, region.width, region.height, 0, 0, width, height);
      const pixels = context.getImageData(0, 0, width, height).data.buffer;
      // A light-on-dark code (a phone screen in dark mode) costs a second pass,
      // so it is only tried on every fourth full-frame search.
      const invert = !near && fullFrames++ % 4 === 3;
      const response = await decode({ id: nextId++, pixels, width, height, invert });
      if (!response.found) return [];
      return toDetection(response.found, (x, y) => ({ x: region.x + x / scale, y: region.y + y / scale }));
    },
    dispose() {
      worker?.terminate();
      worker = null;
      pending.clear();
    },
  };
}

/** The best reader this browser has, or jsQR when asked for by name (`?detector=jsqr`). */
export async function createReader(prefer?: string | null): Promise<QrReader> {
  if (prefer !== "jsqr") {
    const native = await nativeReader();
    if (native) return native;
  }
  return jsqrReader();
}

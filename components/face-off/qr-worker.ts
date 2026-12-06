/**
 * Reads QR codes off the main thread, for browsers with no BarcodeDetector —
 * iPhones, and desktops. jsQR on a phone takes tens of milliseconds a frame,
 * which on the main thread would be the fighters stuttering every time the
 * camera looked for the code.
 */
import jsQR from "jsqr";

export type ReadRequest = {
  id: number;
  pixels: ArrayBuffer;
  width: number;
  height: number;
  invert: boolean;
};

export type ReadResponse = {
  id: number;
  found: { text: string; corners: [number, number][] } | null;
};

self.onmessage = (event: MessageEvent<ReadRequest>) => {
  const { id, pixels, width, height, invert } = event.data;
  let found: ReadResponse["found"] = null;
  try {
    const code = jsQR(new Uint8ClampedArray(pixels), width, height, {
      inversionAttempts: invert ? "attemptBoth" : "dontInvert",
    });
    if (code) {
      const { topLeftCorner, topRightCorner, bottomRightCorner, bottomLeftCorner } = code.location;
      found = {
        text: code.data,
        corners: [topLeftCorner, topRightCorner, bottomRightCorner, bottomLeftCorner].map(
          (point) => [point.x, point.y] as [number, number],
        ),
      };
    }
  } catch {
    // A frame jsQR cannot make sense of is a frame with no code in it.
  }
  const response: ReadResponse = { id, found };
  self.postMessage(response);
};

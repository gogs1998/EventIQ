/** What a jsQR read is turned into, shared by the worker and the main-thread fallback. */
import type { QRCode } from "jsqr";

/**
 * The outer corners, and where they came from: the three finder centres and
 * the alignment centre jsQR actually measured, with the code's version so the
 * caller knows which modules those are.
 */
export type Found = {
  text: string;
  corners: [number, number][];
  version: number;
  /** Top-left, top-right and bottom-left finders, then the bottom-right alignment. */
  patterns: [number, number][] | null;
};

export function describeCode(code: QRCode): Found {
  const l = code.location;
  const corners = [l.topLeftCorner, l.topRightCorner, l.bottomRightCorner, l.bottomLeftCorner];
  const patterns = [l.topLeftFinderPattern, l.topRightFinderPattern, l.bottomRightAlignmentPattern, l.bottomLeftFinderPattern];
  return {
    text: code.data,
    corners: corners.map((point) => [point!.x, point!.y] as [number, number]),
    version: code.version,
    patterns: patterns.every(Boolean) ? patterns.map((point) => [point!.x, point!.y] as [number, number]) : null,
  };
}


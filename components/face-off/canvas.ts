/**
 * Text and pictures for the two canvases the face-off draws on: the labels
 * floating in the camera view and the selfie. Browser only.
 *
 * Text is set in the app's own faces, read off the variables next/font puts on
 * <html>, and loaded before anything is drawn — a canvas does not wait for a
 * font the way the page does, and a name drawn in the fallback face is never
 * redrawn.
 */
export type AppFonts = { display: string; sans: string; mono: string };

export async function appFonts(): Promise<AppFonts> {
  const style = getComputedStyle(document.documentElement);
  const fonts = {
    display: `${style.getPropertyValue("--font-anton").trim() || "Impact"}, sans-serif`,
    sans: `${style.getPropertyValue("--font-oswald").trim() || "Arial Narrow"}, sans-serif`,
    mono: `${style.getPropertyValue("--font-mono-meta").trim() || "ui-monospace"}, monospace`,
  };
  try {
    await Promise.all([
      document.fonts.load(`64px ${fonts.display}`),
      document.fonts.load(`32px ${fonts.sans}`),
      document.fonts.load(`24px ${fonts.mono}`),
    ]);
  } catch {
    // Drawn in the fallback face rather than not at all.
  }
  return fonts;
}

/**
 * A picture from this origin, decoded. Every portrait path is ours — /fighters
 * from the build or /media from the bucket — so nothing taints the canvas and
 * the selfie can be exported.
 */
export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Could not load ${src}`));
    image.src = src;
  });
}

/** Shrinks a font until the text fits, so a long surname is never cut off. */
export function fitText(
  context: CanvasRenderingContext2D,
  text: string,
  family: string,
  size: number,
  maxWidth: number,
): number {
  let px = size;
  context.font = `${px}px ${family}`;
  while (px > 10 && context.measureText(text).width > maxWidth) {
    px -= 2;
    context.font = `${px}px ${family}`;
  }
  return px;
}

/**
 * Makes the printed artwork the face-off camera looks for, and the compiled
 * target file MindAR tracks it with.
 *
 *   node scripts/face-off-target.mjs
 *   node scripts/face-off-target.mjs --slug some-show --red a-cutout.webp --blue b-cutout.webp
 *
 * Writes public/face-off/<slug>.webp and public/face-off/<slug>.mind. The two are
 * one thing: the .mind file describes exactly these pixels, so the artwork is
 * never edited by hand afterwards — change the inputs and run this again, then
 * reprint. A card printed from an older run will not be recognised.
 *
 * **Why not the table card.** The table card is a name, a date and a QR code on
 * a flat background. Image tracking needs texture that does not repeat — a QR
 * code is the opposite, a grid of identical squares — so the tracked image is
 * artwork of its own, and the QR sits on the printed card outside it.
 *
 * **Why not MindAR's own offline compiler.** It draws through node-canvas, which
 * needs Cairo and a native build on every install; this repository stubs that
 * package out (package.json overrides). The compiler only ever wanted greyscale
 * pixels, and sharp already gives us those, so this hands them over directly.
 *
 * No text is drawn into the artwork. The show's name is set on the printed page
 * in the app's own typography, never baked into an image.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import * as tf from "@tensorflow/tfjs";
import { CompilerBase } from "mind-ar/src/image-target/compiler-base.js";
import { buildTrackingImageList } from "mind-ar/src/image-target/image-list.js";
import { extractTrackingFeatures } from "mind-ar/src/image-target/tracker/extract-utils.js";
import "mind-ar/src/image-target/detector/kernels/cpu/index.js";

const SIZE = 1200;

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}

const slug = arg("slug", "cage-county-12");
const red = arg("red", "public/fighters/callum-reeves-cutout.webp");
const blue = arg("blue", "public/fighters/dre-osei-cutout.webp");
const backdrop = arg("backdrop", "public/venue/venue-backdrop.webp");
const outDir = path.join("public", "face-off");

/**
 * Shapes only, and deliberately lopsided: every corner is different and nothing
 * is mirrored, because a target that looks the same rotated is a target the
 * tracker can lock onto upside down.
 */
function overlaySvg() {
  const bars = [];
  // An irregular bar code along the foot. Irregular is the point; a regular
  // stripe is the repeating texture trackers lose their place on.
  const widths = [14, 6, 22, 9, 4, 30, 11, 7, 18, 5, 26, 8, 13, 3, 20, 10, 6, 34, 9, 15];
  let x = 40;
  widths.forEach((w, i) => {
    const fill = i % 3 === 0 ? "#d7263d" : i % 3 === 1 ? "#f2f2f2" : "#1b75bc";
    bars.push(`<rect x="${x}" y="1110" width="${w}" height="${50 + ((i * 37) % 40)}" fill="${fill}"/>`);
    x += w + 7 + ((i * 13) % 11);
  });
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">
  <defs>
    <linearGradient id="r" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#d7263d" stop-opacity="0.55"/>
      <stop offset="0.5" stop-color="#d7263d" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="b" x1="1" y1="0" x2="0" y2="0">
      <stop offset="0" stop-color="#1b75bc" stop-opacity="0.55"/>
      <stop offset="0.5" stop-color="#1b75bc" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#r)"/>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#b)"/>
  <polygon points="600,330 760,396 826,556 760,716 600,782 440,716 374,556 440,396"
    fill="none" stroke="#f2f2f2" stroke-width="10" stroke-opacity="0.85"/>
  <polygon points="600,380 724,431 775,556 724,681 600,732 476,681 425,556 476,431"
    fill="none" stroke="#e8b04a" stroke-width="4" stroke-dasharray="40 14 8 14"/>
  <polygon points="0,0 230,0 0,170" fill="#d7263d"/>
  <rect x="1040" y="40" width="120" height="26" fill="#f2f2f2"/>
  <rect x="1100" y="80" width="60" height="60" fill="#1b75bc"/>
  <circle cx="1120" cy="1010" r="46" fill="none" stroke="#1b75bc" stroke-width="14"/>
  <circle cx="1048" cy="1050" r="16" fill="#e8b04a"/>
  <path d="M40 960 L120 960 L120 1040" fill="none" stroke="#f2f2f2" stroke-width="12"/>
  <path d="M600 40 L640 110 L560 110 Z" fill="#e8b04a"/>
  ${bars.join("\n  ")}
  <rect x="0" y="0" width="${SIZE}" height="${SIZE}" fill="none" stroke="#f2f2f2" stroke-width="16"/>
</svg>`);
}

async function fighter(file, flop) {
  let image = sharp(file).resize({ height: 900, fit: "inside" });
  if (flop) image = image.flop();
  return image.png().toBuffer();
}

async function artwork() {
  const base = await sharp(backdrop)
    .resize(SIZE, SIZE, { fit: "cover", position: "centre" })
    .modulate({ brightness: 1.7, saturation: 1.25 })
    .linear(1.35, -18)
    .toBuffer();
  const [redPng, bluePng] = await Promise.all([fighter(red, false), fighter(blue, true)]);
  const redMeta = await sharp(redPng).metadata();
  const blueMeta = await sharp(bluePng).metadata();
  return sharp(base)
    .composite([
      { input: overlaySvg() },
      { input: redPng, left: Math.round(-redMeta.width * 0.2), top: SIZE - redMeta.height - 92 },
      {
        input: bluePng,
        left: Math.round(SIZE - blueMeta.width * 0.8),
        top: SIZE - blueMeta.height - 92,
      },
    ])
    .flatten({ background: "#0b0b0d" })
    .toBuffer();
}

/** MindAR's compiler, fed sharp's pixels instead of a node-canvas drawing. */
class SharpCompiler extends CompilerBase {
  createProcessCanvas(img) {
    return {
      getContext: () => ({
        drawImage() {},
        getImageData: () => ({ data: img.rgba }),
      }),
    };
  }

  compileTrack({ progressCallback, targetImages, basePercent }) {
    const share = (100 - basePercent) / targetImages.length;
    let percent = 0;
    return Promise.resolve(
      targetImages.map((targetImage) => {
        const imageList = buildTrackingImageList(targetImage);
        return extractTrackingFeatures(imageList, () => {
          percent += share / imageList.length;
          progressCallback(basePercent + percent);
        });
      }),
    );
  }
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const pixels = await artwork();
  const webp = path.join(outDir, `${slug}.webp`);
  await sharp(pixels).webp({ quality: 90 }).toFile(webp);
  console.log(`wrote ${webp}`);

  await tf.setBackend("cpu");
  // Compiled from the webp as written, so the target describes the file that is
  // printed rather than the lossless pixels before it was encoded.
  const { data, info } = await sharp(webp).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const compiler = new SharpCompiler();
  let shown = -10;
  await compiler.compileImageTargets(
    [{ width: info.width, height: info.height, rgba: data }],
    (progress) => {
      if (progress - shown >= 10) {
        shown = progress;
        console.log(`compiling ${Math.floor(progress)}%`);
      }
    },
  );
  const mind = path.join(outDir, `${slug}.mind`);
  await writeFile(mind, Buffer.from(compiler.exportData()));
  console.log(`wrote ${mind}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

/**
 * Makes public/face-off/figure.glb, the mannequin the floor face-off stands in
 * a fighter's place, from Quaternius's Universal Animation Library (CC0).
 *
 *   node scripts/face-off-figure.mjs path/to/AnimationLibrary_Godot_Standard.gltf
 *
 * The source is the free "Standard" pack, as mirrored with its licence at
 * https://github.com/J-Ponzo/gltf-universal-animation-library — see
 * public/face-off/CREDITS.md. It is not committed: only the output is.
 *
 * What it keeps is the mannequin, its skeleton and one loop made here: the
 * guard the pack's jab starts and ends in, held, then the jab. The pack has no
 * fighting idle of its own, and a figure that only ever stands still in a guard
 * reads as a statue; one that never stops punching reads as a game.
 *
 * The figure is deliberately a mannequin and is tinted in the corner colour in
 * the browser. It stands in for a fighter's height and nothing else: no face, no
 * skin, no build. Who it is comes from the card floating beside it.
 */
import { NodeIO } from "@gltf-transform/core";
import { dedup, prune } from "@gltf-transform/functions";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const source = process.argv[2];
if (!source) {
  console.error("Usage: node scripts/face-off-figure.mjs <AnimationLibrary_Godot_Standard.gltf>");
  process.exit(1);
}

/** Seconds the guard is held before the jab. */
const HOLD = 1.6;
const out = path.join("public", "face-off", "figure.glb");

const io = new NodeIO();
const document = await io.read(source);
const root = document.getRoot();

const jab = root.listAnimations().find((animation) => animation.getName() === "Punch_Jab");
if (!jab) throw new Error("No Punch_Jab in the source pack");

for (const animation of root.listAnimations()) {
  if (animation === jab) continue;
  // Disposing an animation leaves its samplers in the document, and with them
  // every keyframe accessor they hold, which prune then counts as used.
  for (const sampler of animation.listSamplers()) sampler.dispose();
  for (const channel of animation.listChannels()) channel.dispose();
  animation.dispose();
}
jab.setName("Guard");

// Each sampler gets its first pose again at zero, so the loop opens on the
// guard and holds it before the jab plays out and returns to it.
for (const sampler of jab.listSamplers()) {
  const input = sampler.getInput();
  const output = sampler.getOutput();
  const times = Array.from(input.getArray());
  const values = Array.from(output.getArray());
  const width = output.getElementSize();
  const shifted = new Float32Array([0, ...times.map((t) => t + HOLD)]);
  const held = new Float32Array([...values.slice(0, width), ...values]);
  // Accessors can be shared between samplers; new ones keep that from
  // shifting a track twice.
  sampler.setInput(document.createAccessor().setType("SCALAR").setArray(shifted).setBuffer(input.getBuffer()));
  sampler.setOutput(document.createAccessor().setType(output.getType()).setArray(held).setBuffer(output.getBuffer()));
}

for (const material of root.listMaterials()) {
  material.setBaseColorFactor([0.8, 0.8, 0.8, 1]).setMetallicFactor(0).setRoughnessFactor(0.6);
}

await document.transform(prune(), dedup());
await mkdir(path.dirname(out), { recursive: true });
await io.write(out, document);
console.log(`wrote ${out}`);

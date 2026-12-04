// mind-ar depends on node-canvas for its own offline compiler, which needs Cairo
// and a native build on every `npm ci`. Nothing here calls it: the face-off target
// is compiled from sharp's pixels by scripts/face-off-target.mjs.
throw new Error("node-canvas is stubbed out in this repository; see scripts/face-off-target.mjs");

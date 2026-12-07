# Face-off assets

## figure.glb

The mannequin and the jab it throws are from the **Universal Animation Library
(Standard)** by Quaternius, licensed **CC0 1.0** (public domain dedication; the
full text is in `figure.LICENSE.txt`). Attribution is not required and is given
anyway.

- Author: Quaternius — https://quaternius.com, https://www.patreon.com/quaternius
- Pack: https://quaternius.itch.io/universal-animation-library
- Copy used: https://github.com/J-Ponzo/gltf-universal-animation-library
  (`glTF/AnimationLibrary_Godot_Standard.gltf`, the itch.io release of 2025-06-10)
- Changes: every animation dropped except `Punch_Jab`, which is renamed `Guard`
  with its opening pose held for 1.6s before the jab; both materials set to a
  neutral grey (the browser tints them in the corner colour). Made by
  `scripts/face-off-figure.mjs`.

## cage-county-12.webp and cage-county-12.mind

Made by `scripts/face-off-target.mjs` from the demo show's own venue backdrop
and the main event's cutouts. No third-party material.

## /vendor/model-viewer-4.4.0.min.js

Google's `<model-viewer>` 4.4.0, `dist/model-viewer.min.js` from the npm package
`@google/model-viewer`, unmodified. Apache License 2.0; the text is in
`/vendor/model-viewer-4.4.0.LICENSE.txt`.

## figures/callum-reeves.glb and figures/dre-osei.glb

The two full figures the live face-off stands up for the demo card's main
event. Both fighters are invented and their portraits are generated, so there
is nobody to ask; a figure of a real fighter needs that fighter's consent first
(HANDOVER 10b).

- Body, skeleton and skin weights: the **Universal Base Characters (Standard)**
  by Quaternius, `Superhero_Male_FullBody.gltf`, licensed **CC0 1.0** (the same
  dedication as `figure.LICENSE.txt`). Attribution is not required and is given
  anyway.
  - Author: Quaternius — https://quaternius.com, https://www.patreon.com/quaternius
  - Pack: https://quaternius.com/packs/universalbasecharacters.html, downloaded
    from https://quaternius.itch.io/universal-base-characters
- Changes, all made by `scripts/figures/build_figure.py` in Blender 4.5: the
  proportions and head reshaped to each fighter, the arms lowered into the rest
  pose, the fighter's own portrait (`public/fighters/<id>-cutout.webp`) projected
  onto the skin and the rest painted in the fighter's skin tones over the pack's
  own painted shading, the pack's eyebrows and hair dropped, the end-of-chain
  bones removed.
- Shorts, gloves, hair and all four animation clips are made by the same
  scripts. No third-party material, and no animation pack: the movement is
  written in `scripts/figures/motion.py`.

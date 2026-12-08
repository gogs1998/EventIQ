# Face-off assets

## figure.glb

The mannequin and the jab it throws are from the **Universal Animation Library
(Standard)** by Quaternius, licensed **CC0 1.0** (public domain dedication; the
full text is in `figure.LICENSE.txt`). Attribution is not required and is given
anyway.

- Author: Quaternius â€” https://quaternius.com, https://www.patreon.com/quaternius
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

- Full-body picture: the fighter's portrait (`public/fighters/<id>.webp`)
  outpainted to a standing figure by **SDXL inpainting**
  (`diffusers/stable-diffusion-xl-1.0-inpainting-0.1`, CreativeML Open RAIL++-M),
  guided by a drawn pose skeleton through **xinsir/controlnet-openpose-sdxl-1.0**
  (Apache 2.0), with **madebyollin/sdxl-vae-fp16-fix** (MIT); cut out with
  **BiRefNet** through `rembg` (MIT). The portrait's own pixels are laid back over
  the face and torso. Made by `scripts/figures/colab/fighters_to_3d.ipynb`.
- Mesh and texture: **Microsoft TRELLIS** (`microsoft/TRELLIS-image-large`, code
  and weights MIT) from that picture.
- Skeleton and skin weights: the **Universal Base Characters (Standard)** by
  Quaternius, `Superhero_Male_FullBody.gltf`, licensed **CC0 1.0** (the same
  dedication as `figure.LICENSE.txt`), bent onto the generated figure and its
  weights copied across. Attribution is not required and is given anyway.
  - Author: Quaternius — https://quaternius.com, https://www.patreon.com/quaternius
  - Pack: https://quaternius.com/packs/universalbasecharacters.html, downloaded
    from https://quaternius.itch.io/universal-base-characters
- Changes, all made by `scripts/figures/import_generated.py` and
  `scripts/figures/retexture.py` in Blender 4.5: the mesh smoothed and decimated,
  the arms cut free of the hips, the portrait projected back onto the face and
  chest at full resolution, the unseen skin evened to the photographed tone, a
  logo the generator mirrored onto the back of the shorts painted out.
- Gloves and all four animation clips are made by the same scripts
  (`kit.py`, `motion.py`). No third-party material, and no animation pack.

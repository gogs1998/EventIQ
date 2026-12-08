# Fighters to 3D (Colab)

`fighters_to_3d.ipynb` turns Callum Reeves's and Dre Osei's waist-up photographs into full-body, textured 3D models. It runs on Google Colab with your own Google account. Nothing to install on this machine and nothing to upload: it fetches the photographs from eventiq.win.

## Steps

1. Open this link while signed in to Google:
   <https://colab.research.google.com/github/gogs1998/EventIQ/blob/feature/real-figures/scripts/figures/colab/fighters_to_3d.ipynb>
   (Or in Colab, **File > Upload notebook** and choose this file.)
2. **Runtime > Change runtime type**. Under Hardware accelerator choose **GPU**, then **L4** if it is offered (A100 also works; T4 works but is slower). Click **Save**. Do not pick a G4 / RTX PRO 6000 (Blackwell): the notebook stops with a message if you do.
3. **Runtime > Run all**. If Colab warns that the notebook is not authored by Google, click **Run anyway**.
4. Wait about 20 to 30 minutes on an L4 or A100, about 45 on a T4. Each step prints what it is doing. The contact sheet of full-body candidates and the 3D previews appear as it goes.
5. At the end your browser downloads **`fighters_3d.zip`**. If the browser blocks it: click the folder icon on the left, find `/content/fighters_3d.zip`, then **⋮ > Download**. Or tick `COPY_TO_DRIVE` in the last cell and run that cell to save it to Google Drive under `My Drive/EventIQ/`.
6. Unzip it to **`C:\dev\fighters_3d\`**, so that you have `C:\dev\fighters_3d\callum-reeves\callum-reeves.glb` and `C:\dev\fighters_3d\dre-osei\dre-osei.glb`.

If a step fails it says why and what to do. The usual answers are: rerun the cell; set Low-VRAM mode to `yes` in cell 1 and **Run all** again; or **Runtime > Disconnect and delete runtime** and **Run all** again. The notebook's last section lists the others.

## Picking a different candidate

The contact sheet numbers each fighter's candidates from 0. Labels are green if the automatic check passed and orange if it found a problem. By default the first one goes to 3D unless the check finds it broken. To use another, set `CHOICE_CALLUM` or `CHOICE_DRE` in cell 1, then run cells 1, 2 and 4, and cells 6 onwards. Cell 5 does not need to run again.

## What is in the zip

| Path | What |
| --- | --- |
| `contact_sheet.jpg` | every candidate, numbered |
| `<id>/<id>.glb` | the textured model (TRELLIS, about 25 to 50k triangles) |
| `<id>/<id>-meta.json` | which way it faces, height, settings, pinned versions |
| `<id>/obj/` | the same model as OBJ, MTL and texture |
| `<id>/<id>-fullbody.png`, `-fullbody-rgba.png` | the chosen full-body picture, and the same picture cut out |
| `<id>/previews/` | the GLB rendered from four sides, Gaussian and normal views, a turntable, and the facing check |
| `<id>/bust/` | a waist-up model from the original photograph (not on a T4) |
| `logs/` | everything the run printed |

## Then, on this machine

`scripts/figures/import_generated.py` rigs a generated model with the base body's skeleton, adds the gloves, bakes the existing clips and writes `public/face-off/figures/<id>.glb`. Its docstring has the command and the list of what will need tuning. Run it with `--stage fit` first and look at the fit pictures.

## What it uses, and why

- **Full body:** SDXL inpainting (`diffusers/stable-diffusion-xl-1.0-inpainting-0.1`, OpenRAIL++), guided by an OpenPose skeleton through `xinsir/controlnet-openpose-sdxl-1.0` (Apache 2.0), with the fp16-safe SDXL VAE. Only the area outside the photograph is generated, from pure noise (at strength 0.99 half the candidates came back as the grey canvas with no legs). The generated skin is then shifted to the photograph's tone, because SDXL paints legs noticeably paler than the studio-lit torso and TRELLIS bakes that in. At the end the photograph's own pixels are laid back over the result at full resolution, so the face and torso are untouched.
- **3D:** Microsoft TRELLIS (`TRELLIS-image-large`, MIT), using the code and prebuilt wheels from its pinned Hugging Face Space, in a Python 3.10 / PyTorch 2.4 environment of the notebook's own. That environment does not change when Colab updates its own Python. On a T4 the two drawing extensions are compiled for it. TRELLIS.2 needs 24GB or more. Hunyuan3D-2's licence excludes the UK and its texturing always needs a CUDA compile.
- No model needs a Hugging Face token or a licence click-through. A token in a Colab secret named `HF_TOKEN` is used if present, which avoids anonymous rate limits.

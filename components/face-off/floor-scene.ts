import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { USDZExporter } from "three/addons/exporters/USDZExporter.js";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { fitText, loadImage, type AppFonts } from "@/components/face-off/canvas";
import {
  standeeLayout,
  type FaceOffFighter,
  type FloorFigure,
  type FloorPlan,
  type FloorStyle,
} from "@/lib/face-off";

/**
 * The floor face-off, built in the browser as one model.
 *
 * Built here rather than by a pipeline because everything in it is already on
 * the page — the fighter's picture from this origin, their name and record from
 * the card — so there is nothing new to store and nothing to go stale when a
 * fighter changes their photograph. Two files come out: a GLB with the guard
 * loop for the on-screen view and Android's WebXR, and a USDZ for iOS Quick Look.
 *
 * The USDZ is a separate, still model because three's USDZ exporter writes a
 * skinned mesh in its bind pose: handed the animated GLB, Quick Look would show
 * two mannequins in a T-pose. So for iOS the guard is baked into plain geometry
 * first. The jab is lost there; the stance is not.
 */

const CORNER = { red: "#c8141e", blue: "#1659d0" } as const;
const FIGURE_SRC = "/face-off/figure.glb";

let template: Promise<GLTF> | null = null;
function figureTemplate() {
  template ??= new GLTFLoader().loadAsync(FIGURE_SRC);
  return template;
}

/**
 * The mannequin's own height in the file, from its vertices rather than from
 * Box3: a skinned mesh's box is posed through bones whose world matrices have
 * not been computed on a scene nobody has rendered, and comes back a fraction of
 * the real size — which scaled the figures up fourfold.
 */
function nativeHeight(scene: THREE.Object3D) {
  let height = 0;
  scene.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox!;
    height = Math.max(height, box.max.y - box.min.y);
  });
  return height || 1;
}

/** A canvas texture for the card that says who a figure is. */
async function identityCard(fighter: FaceOffFighter, fonts: AppFonts) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 680;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#0d0f13";
  context.fillRect(0, 0, 512, 680);
  context.fillStyle = CORNER[fighter.corner];
  context.fillRect(0, 0, 512, 10);

  try {
    const image = await loadImage(fighter.portrait.src);
    const boxW = 512;
    const boxH = 440;
    const scale = Math.max(boxW / image.naturalWidth, boxH / image.naturalHeight);
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    context.save();
    context.beginPath();
    context.rect(0, 10, boxW, boxH);
    context.clip();
    context.drawImage(image, (boxW - w) / 2, 10, w, h);
    context.restore();
    const fade = context.createLinearGradient(0, 300, 0, 450);
    fade.addColorStop(0, "rgba(13,15,19,0)");
    fade.addColorStop(1, "rgba(13,15,19,1)");
    context.fillStyle = fade;
    context.fillRect(0, 300, 512, 150);
  } catch {
    // The name and record still say who it is.
  }

  context.textAlign = "center";
  let y = 470;
  if (fighter.lead) {
    context.fillStyle = "#9aa1ad";
    fitText(context, fighter.lead.toUpperCase(), fonts.sans, 34, 470);
    context.fillText(fighter.lead.toUpperCase(), 256, y);
  }
  context.fillStyle = "#f4f5f7";
  const px = fitText(context, fighter.last.toUpperCase(), fonts.display, 96, 470);
  y += px;
  context.fillText(fighter.last.toUpperCase(), 256, y);
  context.font = `30px ${fonts.mono}`;
  for (const line of fighter.stats) {
    y += 44;
    if (y > 670) break;
    context.fillText(line, 256, y);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * A picture that should look the same under any light. Standard rather than
 * basic, because the USDZ exporter drops anything else without a word to the
 * page; lit by its own emission so the hall's lighting cannot grey out a name.
 */
function flatMaterial(texture: THREE.Texture, alphaTest = 0) {
  return new THREE.MeshStandardMaterial({
    map: texture,
    emissiveMap: texture,
    emissive: new THREE.Color("#ffffff"),
    roughness: 1,
    metalness: 0,
    alphaTest,
    side: THREE.DoubleSide,
  });
}

function cardMesh(texture: THREE.Texture, width: number) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, (width * 680) / 512), flatMaterial(texture));
  mesh.name = "card";
  return mesh;
}

function disc(radius: number, colour: string, height: number) {
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, height, 48),
    new THREE.MeshStandardMaterial({ color: colour, roughness: 0.7 }),
  );
  mesh.position.y = height / 2;
  return mesh;
}

/** The pose at the start of the loop, written into plain geometry. */
function bakePose(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const skinned: THREE.SkinnedMesh[] = [];
  root.traverse((child) => {
    if ((child as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(child as THREE.SkinnedMesh);
  });
  for (const mesh of skinned) {
    mesh.skeleton.update();
    const geometry = mesh.geometry.clone();
    const source = mesh.geometry.getAttribute("position");
    const target = geometry.getAttribute("position");
    const vertex = new THREE.Vector3();
    for (let i = 0; i < source.count; i++) {
      vertex.fromBufferAttribute(source, i);
      mesh.applyBoneTransform(i, vertex);
      target.setXYZ(i, vertex.x, vertex.y, vertex.z);
    }
    geometry.deleteAttribute("skinIndex");
    geometry.deleteAttribute("skinWeight");
    geometry.computeVertexNormals();
    const still = new THREE.Mesh(geometry, mesh.material);
    still.name = mesh.name;
    still.position.copy(mesh.position);
    still.quaternion.copy(mesh.quaternion);
    still.scale.copy(mesh.scale);
    mesh.parent!.add(still);
    mesh.parent!.remove(mesh);
  }
  // Bones are no longer driving anything; drop them so the USDZ is geometry only.
  const bones: THREE.Object3D[] = [];
  root.traverse((child) => {
    if ((child as THREE.Bone).isBone && !(child.parent as THREE.Bone)?.isBone) bones.push(child);
  });
  for (const bone of bones) bone.parent?.remove(bone);
}

async function mannequin(figure: FloorFigure, gltf: GLTF, still: boolean, index: number) {
  const body = SkeletonUtils.clone(gltf.scene);
  const prefix = `${figure.fighter.corner}_${index}_`;
  // Every node, not only the bones: the loop's tracks name nodes, and two
  // figures with the same names would both be driven by whichever comes first.
  body.traverse((child) => {
    child.name = prefix + child.name;
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh) {
      const material = (mesh.material as THREE.MeshStandardMaterial).clone();
      material.color.set(CORNER[figure.fighter.corner]);
      material.roughness = 0.55;
      material.metalness = 0.05;
      mesh.material = material;
    }
  });
  const clip = gltf.animations[0];
  const tracks = clip
    ? clip.tracks.map((track) => {
        const copy = track.clone();
        copy.name = prefix + track.name;
        return copy;
      })
    : [];

  if (still && clip) {
    const mixer = new THREE.AnimationMixer(body);
    mixer.clipAction(new THREE.AnimationClip("pose", clip.duration, tracks)).play();
    mixer.setTime(0);
    bakePose(body);
  }

  const scale = figure.heightM / nativeHeight(gltf.scene);
  body.scale.setScalar(scale);
  return { object: body, tracks: still ? [] : tracks };
}

async function standee(figure: FloorFigure) {
  const group = new THREE.Group();
  const image = await loadImage(figure.fighter.portrait.src);
  const texture = new THREE.Texture(image);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  const layout = standeeLayout(figure.heightM, image.naturalWidth / image.naturalHeight);
  const board = new THREE.Mesh(
    new THREE.PlaneGeometry(layout.width, layout.height),
    flatMaterial(texture, figure.fighter.portrait.kind === "cutout" ? 0.5 : 0),
  );
  board.position.y = layout.bottom + layout.height / 2;
  group.add(board);
  if (layout.bottom > 0) {
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(figure.heightM * 0.008, figure.heightM * 0.008, layout.bottom, 12),
      new THREE.MeshStandardMaterial({ color: "#2a2d33", roughness: 0.5 }),
    );
    post.position.set(0, layout.bottom / 2, -0.002);
    group.add(post);
  }
  return group;
}

export type FloorModel = { glb: Blob; usdz: Blob };

/**
 * Both files for one plan. `fonts` must already be loaded (see appFonts), or the
 * names on the cards are set in the fallback face and never redrawn.
 */
export async function buildFloorModel(
  plan: FloorPlan,
  style: FloorStyle,
  fonts: AppFonts,
): Promise<FloorModel> {
  const gltf = style === "figure" ? await figureTemplate() : null;

  async function scene(still: boolean) {
    const root = new THREE.Scene();
    const tracks: THREE.KeyframeTrack[] = [];
    for (const [index, figure] of plan.figures.entries()) {
      const holder = new THREE.Group();
      holder.position.x = figure.x;

      const turned = new THREE.Group();
      turned.rotation.y = figure.turn;
      holder.add(turned);

      if (gltf) {
        const body = await mannequin(figure, gltf, still, index);
        turned.add(body.object);
        tracks.push(...body.tracks);
      } else {
        // A standee is a flat picture, so it is turned only part of the way
        // in: square-on to the other corner, it would be edge-on to the viewer.
        turned.rotation.y = figure.turn * 0.35;
        turned.add(await standee(figure));
      }
      turned.add(disc(figure.heightM * 0.17, CORNER[figure.fighter.corner], figure.heightM * 0.012));

      // Who it is: a card above the head, facing the viewer, never turned away.
      const width = figure.heightM * 0.26;
      const card = cardMesh(await identityCard(figure.fighter, fonts), width);
      card.position.set(0, figure.heightM + (width * 680) / 512 / 2 + figure.heightM * 0.06, 0);
      holder.add(card);

      root.add(holder);
    }
    return { root, tracks };
  }

  const animated = await scene(false);
  const clips = animated.tracks.length
    ? [new THREE.AnimationClip("Guard", -1, animated.tracks)]
    : [];
  const glb = (await new GLTFExporter().parseAsync(animated.root, {
    binary: true,
    animations: clips,
  })) as ArrayBuffer;

  const still = await scene(true);
  const usdz = await new USDZExporter().parse(still.root);

  return {
    glb: new Blob([glb], { type: "model/gltf-binary" }),
    usdz: new Blob([usdz as Uint8Array<ArrayBuffer>], { type: "model/vnd.usdz+zip" }),
  };
}

/**
 * A fighter as a full figure: a rigged, textured body standing on the canvas,
 * lit as a body in an arena rather than as a hologram. Browser only.
 *
 * The file is made by hand for one fighter (scripts/figures, HANDOVER 10b) and
 * carries its own movement. Nothing here blends or advances a clip: the scene
 * says which clip and how far through it (lib/figures.ts), so a moment of the
 * entrance is the same pose every time it is drawn.
 *
 * The compositor works in display colour and three lights in linear, so the
 * material is three's standard one with its last step replaced: exposure, a
 * soft shoulder and the display curve, and then the corner's rim light added
 * on top where it can pass one and bloom.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { ClipSeconds, FigureClip } from "@/lib/figures";

const CLIPS: readonly FigureClip[] = ["Idle", "StepIn", "Stare", "StepBack"];

export type FigureUniforms = {
  /** The stage's inverse world matrix, so the shader knows how high above the canvas a point is. */
  stageInverse: { value: THREE.Matrix4 };
  /** Mirror in the canvas, in world space, for the reflection. */
  mirror: { value: THREE.Matrix4 };
  /** The height the figure has materialised up to, in code widths. */
  revealHeight: { value: number };
  rimColour: { value: THREE.Color };
  /** Towards the corner's rim light, in view space. */
  rimDirection: { value: THREE.Vector3 };
  rimStrength: { value: number };
  /** The same, for shorts, gloves and hair. */
  kitRim: { value: number };
  exposure: { value: number };
  /** How present the figure is: tracking held or faded, or stood back for the other's story. */
  shown: { value: number };
  reflection: { value: number };
};

export type Figure = {
  group: THREE.Group;
  clips: ClipSeconds;
  uniforms: FigureUniforms;
  /** The invisible box a tap is tested against. */
  target: THREE.Mesh;
  /** Puts the body in a clip's pose at a time within it. */
  pose(clip: FigureClip, time: number): void;
  /** Where the hips are, in world space: the step in moves the body, not the group. */
  hips(out: THREE.Vector3): THREE.Vector3;
  setOpacity(opacity: number): void;
  dispose(): void;
};

const stageVertex = /* glsl */ `
  #include <project_vertex>
  vStageY = (stageInverse * modelMatrix * vec4(transformed, 1.0)).y;
`;

function lit(material: THREE.MeshStandardMaterial, uniforms: FigureUniforms) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform mat4 stageInverse;\nvarying float vStageY;")
      .replace("#include <project_vertex>", stageVertex);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        uniform float revealHeight;
        uniform vec3 rimColour;
        uniform vec3 rimDirection;
        uniform float rimStrength;
        uniform float exposure;
        uniform float shown;
        varying float vStageY;`,
      )
      .replace("#include <clipping_planes_fragment>", "#include <clipping_planes_fragment>\nif (vStageY > revealHeight) discard;")
      .replace(
        "#include <opaque_fragment>",
        /* glsl */ `
        vec3 figure = outgoingLight * exposure;
        // Skin is not paint: where the light gives out it goes warm, not grey.
        float luma = dot(figure, vec3(0.299, 0.587, 0.114));
        figure *= mix(vec3(1.12, 0.94, 0.86), vec3(1.0), smoothstep(0.0, 0.35, luma));
        figure = figure / (1.0 + figure * 0.55);
        figure = pow(max(figure, 0.0), vec3(1.0 / 2.2));
        vec3 n = normalize(normal);
        float grazing = pow(1.0 - saturate(dot(n, normalize(vViewPosition))), 3.0);
        float towards = smoothstep(-0.3, 0.6, dot(n, rimDirection));
        figure += rimColour * grazing * towards * rimStrength;
        // The edge it is materialising at.
        float front = exp(-max(revealHeight - vStageY, 0.0) * 30.0) * step(revealHeight, 50.0);
        figure += (rimColour * 1.1 + vec3(0.2)) * front;
        gl_FragColor = vec4(figure, shown);`,
      );
  };
  material.customProgramCacheKey = () => "figure-lit";
  // What reaches the target is already multiplied by its alpha, as the compositor expects.
  material.premultipliedAlpha = true;
  material.envMapIntensity = 0;
}

function reflected(map: THREE.Texture | null, uniforms: FigureUniforms): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform mat4 stageInverse;\nuniform mat4 mirror;\nvarying float vStageY;")
      .replace(
        "#include <project_vertex>",
        /* glsl */ `
        vec4 world = modelMatrix * vec4(transformed, 1.0);
        vStageY = (stageInverse * world).y;
        vec4 mvPosition = viewMatrix * mirror * world;
        gl_Position = projectionMatrix * mvPosition;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform float revealHeight;\nuniform float reflection;\nuniform float shown;\nvarying float vStageY;",
      )
      .replace(
        "#include <opaque_fragment>",
        /* glsl */ `
        if (vStageY > revealHeight || vStageY < 0.0) discard;
        // A dull canvas, not a mirror: gone by the knee.
        float fade = exp(-vStageY * 3.2) * reflection * shown;
        vec3 colour = pow(max(outgoingLight, 0.0), vec3(1.0 / 2.2)) * 0.8;
        gl_FragColor = vec4(colour, fade);`,
      );
  };
  material.customProgramCacheKey = () => "figure-reflected";
  material.premultipliedAlpha = true;
  return material;
}

/** Loads a fighter's figure. `unit` is how many code widths a metre of the fighter is. */
export async function loadFigure(src: string, rim: THREE.Color, unit: number): Promise<Figure> {
  const gltf = await new GLTFLoader().loadAsync(src);
  const root = gltf.scene;
  const uniforms: FigureUniforms = {
    stageInverse: { value: new THREE.Matrix4() },
    mirror: { value: new THREE.Matrix4() },
    revealHeight: { value: 1e6 },
    rimColour: { value: rim.clone() },
    rimDirection: { value: new THREE.Vector3(0, 0, -1) },
    rimStrength: { value: 1.2 },
    kitRim: { value: 0.5 },
    exposure: { value: 1 },
    shown: { value: 1 },
    reflection: { value: 0.3 },
  };

  const skinned: THREE.SkinnedMesh[] = [];
  root.traverse((child) => {
    if ((child as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(child as THREE.SkinnedMesh);
  });
  const materials: THREE.Material[] = [];
  for (const mesh of skinned) {
    // The bounds are the rest pose's, and the step in carries the body out of them.
    mesh.frustumCulled = false;
    mesh.renderOrder = 6;
    const material = mesh.material as THREE.MeshStandardMaterial;
    // Cloth and hair catch far less of the rim than oiled skin does; lit the same, the twists glitter.
    lit(material, material.name === "Kit" ? { ...uniforms, rimStrength: uniforms.kitRim } : uniforms);
    materials.push(material);
    if (material.name !== "Eyes") {
      const mirror = new THREE.SkinnedMesh(mesh.geometry, reflected(material.map, uniforms));
      mirror.bind(mesh.skeleton, mesh.bindMatrix);
      mirror.frustumCulled = false;
      mirror.renderOrder = 5;
      mesh.parent!.add(mirror);
      materials.push(mirror.material as THREE.Material);
    }
  }

  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map<FigureClip, THREE.AnimationAction>();
  const clips = {} as ClipSeconds;
  for (const name of CLIPS) {
    const clip = THREE.AnimationClip.findByName(gltf.animations, name);
    if (!clip) throw new Error(`${src} has no ${name} clip`);
    const action = mixer.clipAction(clip);
    action.play();
    action.setEffectiveWeight(0);
    actions.set(name, action);
    clips[name] = clip.duration;
  }

  const group = new THREE.Group();
  root.scale.setScalar(unit);
  group.add(root);

  const box = new THREE.BoxGeometry(0.75, 1.9, 0.9);
  box.translate(0, 0.95, 0.25);
  const target = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ visible: false }));
  root.add(target);

  const pelvis = root.getObjectByName("pelvis");

  return {
    group,
    clips,
    uniforms,
    target,
    pose(clip, time) {
      for (const [name, action] of actions) {
        const on = name === clip;
        action.setEffectiveWeight(on ? 1 : 0);
        // A clip's last instant wraps to its first; held a hair short of it instead.
        if (on) action.time = Math.min(Math.max(time, 0), clips[name] - 1e-4);
      }
      mixer.update(0);
    },
    hips(out) {
      return pelvis ? pelvis.getWorldPosition(out) : group.getWorldPosition(out);
    },
    setOpacity(opacity) {
      uniforms.shown.value = opacity;
      for (const mesh of skinned) (mesh.material as THREE.Material).transparent = opacity < 0.999;
    },
    dispose() {
      mixer.stopAllAction();
      for (const mesh of skinned) mesh.geometry.dispose();
      box.dispose();
      target.material.dispose();
      const seen = new Set<THREE.Texture>();
      for (const material of materials) {
        const map = (material as THREE.MeshStandardMaterial).map;
        if (map && !seen.has(map)) {
          seen.add(map);
          map.dispose();
        }
        material.dispose();
      }
    },
  };
}

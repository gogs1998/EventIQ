/**
 * A fighter as a hologram bust: their picture sculpted into relief and lit as
 * light. Browser only.
 *
 * The depth is worked out here, in the browser, from the same picture every
 * other surface shows (lib/portrait.ts decides which): inflation from the
 * silhouette plus a little of the picture's own shading (lib/hologram.ts).
 * No model, no service, nothing stored, so a fighter who sends a photograph
 * tonight is a bust tonight. A photograph with no cutout is sculpted inside a
 * soft oval rather than as a rectangle, so it never stands up as a picture frame.
 */
import * as THREE from "three";
import { loadImage } from "@/components/face-off/canvas";
import { bustSize, contentBox, hasCutout, photoMask, reliefDepth } from "@/lib/hologram";
import type { Corner } from "@/lib/types";

/** The analysis picture's width. Enough for a jaw and a collarbone; the mesh is coarser still. */
const ANALYSIS_WIDTH = 160;
const GRID_X = 95;
const GRID_Y = 127;
/** How far the relief stands out, as a share of the bust's width. */
const DEPTH = 0.3;

const vertex = /* glsl */ `
  attribute float aDepth;
  attribute vec3 aSmoothNormal;
  uniform float height;
  uniform float breath;
  uniform float lean;
  uniform float sway;
  uniform float stepIn;
  varying vec2 vUv;
  varying float vY;
  varying float vDepth;
  varying vec3 vNormal;
  varying vec3 vSmooth;
  varying vec3 vView;
  void main() {
    vec3 p = position;
    float y = p.y / height;
    // Breathing swells the chest and lifts the shoulders a touch.
    float chest = smoothstep(0.12, 0.42, y) * (1.0 - smoothstep(0.5, 0.78, y));
    p.x *= 1.0 + breath * 0.018 * chest;
    p.z += breath * 0.03 * chest * aDepth;
    p.y += breath * 0.008 * height * smoothstep(0.4, 0.7, y);
    // Leaning in from the waist, the head swaying a little on top of it.
    p.z += lean * 0.07 * height * y * y + stepIn * 0.12 * height * y;
    p.x += sway * 0.012 * height * smoothstep(0.7, 1.0, y);
    vUv = uv;
    vY = y;
    vDepth = aDepth;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vSmooth = normalize(normalMatrix * aSmoothNormal);
    vView = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

const fragment = /* glsl */ `
  uniform sampler2D map;
  uniform sampler2D mask;
  uniform float useMask;
  uniform vec3 rim;
  uniform float time;
  uniform float reveal;
  uniform float glitch;
  uniform float opacity;
  uniform float height;
  uniform float boost;
  varying vec2 vUv;
  varying float vY;
  varying float vDepth;
  varying vec3 vNormal;
  varying vec3 vSmooth;
  varying vec3 vView;

  float hash(float n) { return fract(sin(n * 91.3458) * 47453.5453); }

  void main() {
    // Materialising from the foot up, a bright seam at the front of it.
    float front = reveal * 1.15 - 0.05;
    if (vY > front) discard;
    float seam = exp(-abs(vY - front) * 60.0) * step(reveal, 0.999);

    vec2 uv = vUv;
    float band = floor(vY * 34.0 + floor(time * 18.0) * 7.0);
    uv.x += glitch * (hash(band) - 0.5) * 0.06 * step(0.6, hash(band + 3.0));
    vec4 texel = texture2D(map, uv);
    vec3 colour = texel.rgb;
    if (glitch > 0.0) {
      colour.r = texture2D(map, uv + vec2(0.008 * glitch, 0.0)).r;
      colour.b = texture2D(map, uv - vec2(0.008 * glitch, 0.0)).b;
    }
    float alpha = useMask > 0.5 ? texture2D(mask, vUv).r : texel.a;

    vec3 n = normalize(vNormal);
    vec3 v = normalize(vView);
    // Edges are judged across the bust, not up and down it: from above, the
    // underside of a jaw turns away from the eye too, and treating that as an
    // edge put a see-through mask of the corner's colour over every face.
    float facing = abs(dot(normalize(vSmooth * vec3(1.0, 0.3, 1.0)), v));
    // Where the relief turns away from the eye the silhouette thins out
    // rather than showing stretched texture.
    alpha *= smoothstep(0.08, 0.38, facing);

    // Below the chest the body comes apart into light.
    float dissolve = smoothstep(0.04, 0.36, vY + (hash(floor(vY * 90.0)) - 0.5) * 0.06);
    float lines = step(0.45, fract(vY * height * 26.0 - time * 1.4));
    alpha *= mix(lines * 0.55, 1.0, dissolve) * smoothstep(0.0, 0.08, vY);

    // The photograph kept recognisable: cooled a little, a little less saturated.
    float luma = dot(colour, vec3(0.299, 0.587, 0.114));
    colour = mix(vec3(luma), colour, 0.84) * vec3(0.94, 1.0, 1.08);
    // The relief lit from above the far corner, so the sculpture reads as one.
    vec3 key = normalize(vec3(0.0, 0.6, 0.8));
    colour *= 0.7 + 0.32 * max(dot(n, key), 0.0) + 0.08 * vDepth;
    float fresnel = pow(1.0 - facing, 3.0);
    colour += rim * fresnel * 1.1;
    colour += rim * (1.0 - dissolve) * 0.35;
    // Fine scan lines across the screen, drifting upwards, and a breath of
    // flicker. In screen space: drawn on the surface they would follow its
    // relief and read as contour lines.
    colour *= 0.93 + 0.07 * sin((gl_FragCoord.y - time * 24.0) * 1.5708);
    colour += rim * 0.06 * step(0.97, fract(gl_FragCoord.y / 90.0 - time * 0.35));
    colour *= 0.96 + 0.04 * hash(floor(time * 24.0));
    colour += vec3(1.0, 0.95, 0.85) * seam * 1.5 + rim * seam;
    colour *= 1.0 + boost * 0.25;

    alpha *= opacity;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(colour, alpha);
  }
`;

export type Bust = {
  corner: Corner;
  /** Stands at the bust's foot, turned and pushed by the arena. */
  group: THREE.Group;
  material: THREE.ShaderMaterial;
  width: number;
  height: number;
  dispose(): void;
};

function sample(values: Float32Array, width: number, height: number, u: number, v: number): number {
  const x = Math.min(Math.max(u * width - 0.5, 0), width - 1);
  const y = Math.min(Math.max(v * height - 0.5, 0), height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fx = x - x0;
  const fy = y - y0;
  const a = values[y0 * width + x0]! * (1 - fx) + values[y0 * width + x1]! * fx;
  const b = values[y1 * width + x0]! * (1 - fx) + values[y1 * width + x1]! * fx;
  return a * (1 - fy) + b * fy;
}

export async function buildBust(src: string, corner: Corner, rim: THREE.Color, renderer: THREE.WebGLRenderer): Promise<Bust> {
  const image = await loadImage(src);
  const aw = ANALYSIS_WIDTH;
  const ah = Math.max(8, Math.round((aw * image.naturalHeight) / Math.max(1, image.naturalWidth)));
  const analysis = document.createElement("canvas");
  analysis.width = aw;
  analysis.height = ah;
  const context = analysis.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0, aw, ah);
  const pixels = context.getImageData(0, 0, aw, ah).data;
  let alpha: Float32Array = new Float32Array(aw * ah);
  const luminance = new Float32Array(aw * ah);
  for (let i = 0; i < aw * ah; i++) {
    alpha[i] = pixels[i * 4 + 3]! / 255;
    luminance[i] = (0.299 * pixels[i * 4]! + 0.587 * pixels[i * 4 + 1]! + 0.114 * pixels[i * 4 + 2]!) / 255;
  }
  const cutout = hasCutout(alpha);
  if (!cutout) alpha = photoMask(aw, ah);
  const box = contentBox(alpha, aw, ah, 0.3);
  // A sliver of margin so the inflation's soft edge is inside the mesh.
  const margin = 0.015;
  box.x0 = Math.max(0, box.x0 - margin);
  box.x1 = Math.min(1, box.x1 + margin);
  box.y0 = Math.max(0, box.y0 - margin);
  const depth = reliefDepth({ alpha, luminance, width: aw, height: ah, openFoot: cutout });
  // The silhouette's rounding alone: what the rim light follows, so a nose or
  // a brow does not catch the corner's colour as though it were an edge.
  const smooth = reliefDepth({ alpha, luminance, width: aw, height: ah, openFoot: cutout, detail: 0 });
  const size = bustSize(((box.x1 - box.x0) * aw) / ((box.y1 - box.y0) * ah));

  const geometry = new THREE.PlaneGeometry(size.width, size.height, GRID_X, GRID_Y);
  const position = geometry.attributes.position as THREE.BufferAttribute;
  const uv = geometry.attributes.uv as THREE.BufferAttribute;
  const depthAttribute = new Float32Array(position.count);
  const smoothZ = new Float32Array(position.count);
  for (let i = 0; i < position.count; i++) {
    const u = uv.getX(i);
    const v = uv.getY(i);
    const tu = box.x0 + u * (box.x1 - box.x0);
    // Picture rows run downwards; the mesh's v runs up.
    const tv = box.y1 - v * (box.y1 - box.y0);
    const d = sample(depth, aw, ah, tu, tv);
    depthAttribute[i] = d;
    smoothZ[i] = sample(smooth, aw, ah, tu, tv) * DEPTH * size.width;
    position.setZ(i, d * DEPTH * size.width);
    position.setY(i, position.getY(i) + size.height / 2);
    uv.setXY(i, tu, 1 - tv);
  }
  geometry.setAttribute("aDepth", new THREE.BufferAttribute(depthAttribute, 1));
  const detailed = Float32Array.from(position.array as Float32Array);
  for (let i = 0; i < position.count; i++) position.setZ(i, smoothZ[i]!);
  geometry.computeVertexNormals();
  geometry.setAttribute("aSmoothNormal", (geometry.attributes.normal as THREE.BufferAttribute).clone());
  (position.array as Float32Array).set(detailed);
  position.needsUpdate = true;
  geometry.computeVertexNormals();

  const map = new THREE.Texture(image);
  map.colorSpace = THREE.NoColorSpace;
  map.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  map.needsUpdate = true;
  let maskTexture: THREE.Texture | null = null;
  if (!cutout) {
    const maskCanvas = document.createElement("canvas");
    maskCanvas.width = aw;
    maskCanvas.height = ah;
    const maskContext = maskCanvas.getContext("2d")!;
    const maskImage = maskContext.createImageData(aw, ah);
    for (let i = 0; i < aw * ah; i++) {
      const value = Math.round(alpha[i]! * 255);
      maskImage.data[i * 4] = value;
      maskImage.data[i * 4 + 1] = value;
      maskImage.data[i * 4 + 2] = value;
      maskImage.data[i * 4 + 3] = 255;
    }
    maskContext.putImageData(maskImage, 0, 0);
    maskTexture = new THREE.CanvasTexture(maskCanvas);
    maskTexture.colorSpace = THREE.NoColorSpace;
  }

  const material = new THREE.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    uniforms: {
      map: { value: map },
      mask: { value: maskTexture ?? map },
      useMask: { value: maskTexture ? 1 : 0 },
      rim: { value: rim },
      time: { value: 0 },
      reveal: { value: 0 },
      glitch: { value: 0 },
      opacity: { value: 1 },
      height: { value: size.height },
      breath: { value: 0 },
      lean: { value: 0 },
      sway: { value: 0 },
      stepIn: { value: 0 },
      boost: { value: 0 },
    },
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 5;
  const group = new THREE.Group();
  group.add(mesh);
  return {
    corner,
    group,
    material,
    width: size.width,
    height: size.height,
    dispose() {
      geometry.dispose();
      material.dispose();
      map.dispose();
      maskTexture?.dispose();
    },
  };
}

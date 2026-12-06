/**
 * The camera's frames, held on the GPU as they arrive. Browser only.
 *
 * Each frame is uploaded the moment the browser hands it over (with
 * requestVideoFrameCallback where there is one) into one of a few textures,
 * and remembered with the pose measured from it once the reader has one. The
 * renderer then draws a frame only with that frame's own pose, or, if the
 * reader is still busy with it after a moment, with a pose predicted for that
 * instant: never a picture newer than the pose it is drawn with. That is what
 * keeps the fighters glued to the card instead of trailing it.
 */
import * as THREE from "three";
import type { Pose } from "@/lib/qr-pose";

export type Frame = {
  id: number;
  /** performance.now() when the frame arrived. */
  at: number;
  slot: number;
  /** The filtered pose measured from this frame, once there is one. */
  pose: Pose | null;
  /** Sent to the reader and not yet answered. */
  pending: boolean;
};

const SLOTS = 4;
/** How long a frame waits for its own pose before it is drawn with a predicted one. */
export const POSE_WAIT_MS = 25;

type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export class CameraFrames {
  private textures: THREE.Texture[];
  private size = "";
  private readonly frames: Frame[] = [];
  private nextId = 0;
  private handle = 0;
  private polling = 0;
  private lastTime = -1;
  private stopped = false;
  private shown: Frame | null = null;

  constructor(
    private readonly video: FrameCallbackVideo,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly onFrame: (frame: Frame) => void,
    /**
     * Debugging only: take a frame only when the reader is free and draw only
     * frames with their own measured pose, so any misregistration on screen is
     * the pose's fault and never prediction's. Slow, and exact.
     */
    private readonly strict: { ready: () => boolean } | null = null,
  ) {
    this.textures = this.makeTextures();
  }

  private makeTextures() {
    return Array.from({ length: SLOTS }, () => {
      const texture = new THREE.Texture(this.video);
      texture.colorSpace = THREE.NoColorSpace;
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      return texture;
    });
  }

  start() {
    this.stopped = false;
    if (this.video.requestVideoFrameCallback) {
      const next = (now: number) => {
        if (this.stopped) return;
        this.arrive(now);
        this.handle = this.video.requestVideoFrameCallback!(next);
      };
      this.handle = this.video.requestVideoFrameCallback(next);
    } else {
      // Older browsers: notice a new frame by the clock moving on.
      const poll = (now: number) => {
        if (this.stopped) return;
        if (this.video.currentTime !== this.lastTime && this.video.readyState >= 2) {
          this.lastTime = this.video.currentTime;
          this.arrive(now);
        }
        this.polling = requestAnimationFrame(poll);
      };
      this.polling = requestAnimationFrame(poll);
    }
  }

  private arrive(now: number) {
    const { videoWidth, videoHeight } = this.video;
    if (!videoWidth || !videoHeight) return;
    if (this.strict && !this.strict.ready()) return;
    // three sizes a texture's storage from the element's width and height,
    // which a video only has as attributes, and cannot resize it afterwards:
    // a phone turned on its side starts the textures again.
    const size = `${videoWidth}x${videoHeight}`;
    if (size !== this.size) {
      this.size = size;
      this.video.width = videoWidth;
      this.video.height = videoHeight;
      for (const texture of this.textures) texture.dispose();
      this.textures = this.makeTextures();
      this.frames.length = 0;
      this.shown = null;
    }
    const id = this.nextId++;
    const slot = id % SLOTS;
    const texture = this.textures[slot]!;
    texture.needsUpdate = true;
    // Uploaded now, while this is the frame the element holds.
    this.renderer.initTexture(texture);
    const frame: Frame = { id, at: performance.now() || now, slot, pose: null, pending: false };
    this.frames.push(frame);
    // A frame two slots behind the newest is about to be overwritten.
    while (this.frames.length > SLOTS - 1) this.frames.shift();
    this.onFrame(frame);
  }

  /**
   * The frame to draw now, and the pose to draw it with: the newest frame
   * once it has its pose or has waited long enough, otherwise the one already
   * on screen.
   */
  choose(now: number, predict: (at: number) => Pose | null): { frame: Frame; texture: THREE.Texture; pose: Pose | null } | null {
    const newest = this.frames[this.frames.length - 1];
    if (!newest) return null;
    if (this.strict) {
      const measured = [...this.frames].reverse().find((candidate) => candidate.pose);
      const frame = measured ?? (this.shown && this.frames.includes(this.shown) ? this.shown : null);
      if (!frame) return null;
      this.shown = frame;
      return { frame, texture: this.textures[frame.slot]!, pose: frame.pose };
    }
    let frame = newest;
    if (!newest.pose && newest.pending && now - newest.at < POSE_WAIT_MS && this.shown && this.frames.includes(this.shown)) {
      frame = this.shown;
    }
    this.shown = frame;
    return { frame, texture: this.textures[frame.slot]!, pose: frame.pose ?? predict(frame.at) };
  }

  stop() {
    this.stopped = true;
    if (this.handle && this.video.cancelVideoFrameCallback) this.video.cancelVideoFrameCallback(this.handle);
    cancelAnimationFrame(this.polling);
    this.frames.length = 0;
    this.shown = null;
  }

  dispose() {
    this.stop();
    for (const texture of this.textures) texture.dispose();
  }
}

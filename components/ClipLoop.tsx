"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * A muted vertical loop on the product pages.
 *
 * Like HeroVideo it is served with `preload="none"` and started from here, so
 * the first paint is the poster and a reader who has asked for less motion only
 * ever sees the poster. Unlike the hero there are several on a page, so each one
 * plays only while it is on screen, and each has a button to stop it: moving
 * content that runs longer than five seconds has to be pausable (WCAG 2.2.2).
 *
 * Three things it has to get right, each of which it once got wrong:
 *
 * - **Reduced motion is read before anything loads.** It was read in an effect
 *   that ran after the observer's, so a reader who had asked for less motion
 *   could have the clip preloaded and started before the answer landed. It is a
 *   store read during render now, and the observer asks the media query again
 *   at the moment it would start the clip.
 * - **The button says what the video is doing.** It used to say what had been
 *   asked for: a clip the browser refused to start (low-power mode, a data
 *   saver) sat on its poster with a button reading Pause. The label follows the
 *   video's own play and pause events.
 * - **The button is a thumb's width**, 44px each way, not a word in a box.
 */

const REDUCED = "(prefers-reduced-motion: reduce)";

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia(REDUCED).matches;
}

function onMotionChange(callback: () => void): () => void {
  const query = window.matchMedia(REDUCED);
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

export function ClipLoop({
  src,
  poster,
  label,
  className,
}: {
  src: string;
  poster: string;
  label: string;
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  // The server cannot know, so it renders the moving version and the client
  // corrects it; the observer below checks again before it starts anything.
  const still = useSyncExternalStore(onMotionChange, reducedMotion, () => false);
  const [stopped, setStopped] = useState(false);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const on = () => setPlaying(true);
    const off = () => setPlaying(false);
    video.addEventListener("playing", on);
    video.addEventListener("pause", off);
    video.addEventListener("ended", off);
    return () => {
      video.removeEventListener("playing", on);
      video.removeEventListener("pause", off);
      video.removeEventListener("ended", off);
    };
  }, []);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (still || stopped) {
      video.pause();
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          if (reducedMotion()) return;
          video.muted = true;
          video.preload = "auto";
          // A refusal (low-power mode, a data saver) leaves the poster up, and
          // the button then says Play, because nothing is playing.
          video.play().catch(() => {});
        } else {
          video.pause();
        }
      },
      { threshold: 0.25 },
    );
    observer.observe(video);
    return () => observer.disconnect();
  }, [still, stopped]);

  const toggle = () => {
    const video = ref.current;
    if (!video) return;
    if (playing) {
      setStopped(true);
      video.pause();
      return;
    }
    setStopped(false);
    video.muted = true;
    video.preload = "auto";
    // A tap is a gesture, so this is the one start a data saver will allow.
    video.play().catch(() => {});
  };

  return (
    <div className="relative h-full w-full">
      <video
        ref={ref}
        src={src}
        poster={poster}
        muted
        loop
        playsInline
        preload="none"
        disablePictureInPicture
        aria-label={label}
        className={className}
      />
      {still ? null : (
        <button
          type="button"
          onClick={toggle}
          aria-label={playing ? `Pause: ${label}` : `Play: ${label}`}
          className="label border-chalk/30 hover:border-chalk/70 bg-ink/70 text-chalk absolute right-1 top-1 flex min-h-11 min-w-11 items-center justify-center border px-2 backdrop-blur-sm transition-colors"
        >
          {playing ? "Pause" : "Play"}
        </button>
      )}
    </div>
  );
}

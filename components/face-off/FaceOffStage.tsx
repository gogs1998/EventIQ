import { cx } from "@/lib/cx";
import type { FaceOffBout, FaceOffFighter } from "@/lib/face-off";

function Figure({ fighter }: { fighter: FaceOffFighter }) {
  const red = fighter.corner === "red";
  const cutout = fighter.portrait.kind === "cutout";
  return (
    <div className={cx("relative flex min-w-0 flex-col", red ? "items-start" : "items-end")}>
      <div
        className="relative aspect-[2/3] w-full"
        // Turned in towards the other corner. Cutouts stand free; a photograph or
        // poster is a rectangle, so it fades out at the foot rather than ending
        // in a hard edge.
        style={{ transform: `perspective(900px) rotateY(${red ? 14 : -14}deg)` }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={fighter.portrait.src}
          alt={fighter.name}
          className={cx(
            "absolute inset-0 h-full w-full",
            cutout ? "object-contain object-bottom" : "object-cover object-top",
          )}
          style={
            cutout
              ? undefined
              : { maskImage: "linear-gradient(to bottom, #000 65%, transparent)" }
          }
        />
      </div>
      <div className={cx("mt-2 flex w-full flex-col gap-0.5", red ? "text-left" : "text-right")}>
        <span
          className={cx(
            "font-mono text-[0.5rem] uppercase tracking-[0.22em]",
            red ? "text-red-corner-hot" : "text-blue-corner-hot",
          )}
        >
          {red ? "Red" : "Blue"}
        </span>
        {fighter.lead ? (
          <span className="text-ash truncate text-[0.7rem] uppercase tracking-wider">
            {fighter.lead}
          </span>
        ) : null}
        <span className="display text-chalk truncate text-3xl leading-none">{fighter.last}</span>
        {fighter.nickname ? (
          <span className="text-gold truncate text-xs italic">&ldquo;{fighter.nickname}&rdquo;</span>
        ) : null}
        {fighter.stats.map((line) => (
          <span key={line} className="tnum text-chalk/85 font-mono text-[0.65rem] tracking-wider">
            {line}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * The two fighters squared up on screen. What the face-off falls back to when
 * there is no camera or no card in view, and what it shows before anybody has
 * asked for either, so it has to stand on its own rather than look like an
 * error state.
 */
export function FaceOffStage({ bout, compact = false }: { bout: FaceOffBout; compact?: boolean }) {
  return (
    <figure className={cx("relative", compact ? "px-2" : "px-1")}>
      <figcaption className="mb-3 text-center">
        <div className="display text-gold text-lg leading-none">{bout.label}</div>
        <div className="text-ash mt-1 text-[0.65rem] uppercase tracking-wider">{bout.classLine}</div>
      </figcaption>
      <div className={cx("relative mx-auto grid grid-cols-2 gap-3", compact ? "max-w-xs" : "max-w-md")}>
        <Figure fighter={bout.red} />
        <Figure fighter={bout.blue} />
        <span className="display text-chalk/70 pointer-events-none absolute left-1/2 top-[38%] -translate-x-1/2 text-2xl">
          v
        </span>
      </div>
    </figure>
  );
}

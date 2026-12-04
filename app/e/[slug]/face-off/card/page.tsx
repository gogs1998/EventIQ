import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { QrCode } from "@/components/QrCode";
import { FACE_OFF_COPY, faceOffTargetFor } from "@/lib/face-off";
import { formatEventDateShort } from "@/lib/tape";
import { visibleCardFor } from "@/lib/visibility";

export async function generateMetadata({
  params,
}: PageProps<"/e/[slug]/face-off/card">): Promise<Metadata> {
  const { slug } = await params;
  const card = await visibleCardFor(slug);
  return card && faceOffTargetFor(slug)
    ? {
        title: `Face-off card — ${card.event.name}`,
        description: "Printable card the face-off camera stands the fighters on.",
      }
    : {};
}

/**
 * The card the face-off camera looks for, to print on A5.
 *
 * The picture is the tracked image and must be printed as it is — no cropping,
 * no border trimmed off, no "fit to page" that changes its shape — because the
 * camera recognises these exact pixels (scripts/face-off-target.mjs). The show's
 * name and the code sit outside it, so they can change without a reprint of the
 * target ever being needed for the camera's sake.
 *
 * Gated as the table card is: it names the show and carries a code into it.
 */
export default async function FaceOffCardPage({ params }: PageProps<"/e/[slug]/face-off/card">) {
  const { slug } = await params;
  const card = await visibleCardFor(slug);
  const target = faceOffTargetFor(slug);
  if (!card || !target) notFound();

  const { event } = card;

  return (
    <main id="main" tabIndex={-1} className="mx-auto w-full max-w-3xl px-4 py-10 print:max-w-none print:p-0">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h1 className="display text-2xl">Face-off card</h1>
          <p className="text-ash mt-1 text-sm">
            Prints on A5. Print the picture at full size, in colour, without scaling it to
            fit, on matt card if there is a choice: gloss throws back the hall lights.
          </p>
        </div>
      </div>

      <article className="border-hairline bg-ink-2 mx-auto flex max-w-md flex-col items-center gap-5 border p-6 text-center print:max-w-none print:border-0 print:bg-white print:p-0 print:text-black">
        <div className="flex flex-col items-center gap-1">
          <span className="label print:text-black">{event.promoter.name}</span>
          <h2 className="display text-3xl print:text-black">{event.name}</h2>
          <p className="text-ash print:text-black/70 font-mono text-[0.55rem] uppercase tracking-[0.18em]">
            {formatEventDateShort(event.date)} · {event.venue}
          </p>
        </div>

        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={target.image}
          alt=""
          width={1200}
          height={1200}
          className="aspect-square w-full"
        />

        <div className="flex w-full items-center gap-4 text-left">
          <QrCode path={`/e/${event.slug}/face-off`} size={110} className="w-24 shrink-0" />
          <div>
            <p className="display text-gold text-xl leading-none print:text-black">
              {FACE_OFF_COPY.cardHeading}
            </p>
            <p className="text-chalk mt-1 text-xs leading-relaxed print:text-black">
              {FACE_OFF_COPY.cardInstruction}
            </p>
          </div>
        </div>
      </article>

      <div className="mt-6 flex flex-wrap gap-3 print:hidden">
        <a
          href={`/e/${event.slug}/face-off`}
          className="border-hairline hover:border-chalk/40 label border px-4 py-2.5 transition-colors"
        >
          Open the face-off
        </a>
      </div>
    </main>
  );
}

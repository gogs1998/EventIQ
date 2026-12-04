import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FaceOff } from "@/components/face-off/FaceOff";
import { faceOffBouts, faceOffTargetFor, startingIndex } from "@/lib/face-off";
import { visibleCardFor } from "@/lib/visibility";

export async function generateMetadata({
  params,
}: PageProps<"/e/[slug]/face-off">): Promise<Metadata> {
  const { slug } = await params;
  // Through the same gate as the body: a draft's name in an unfurled link is the
  // draft leaking.
  const card = await visibleCardFor(slug);
  if (!card) return {};
  return {
    title: `Face-off — ${card.event.name}`,
    description: `Put the fighters of ${card.event.name} on the table in front of you, or get a photo in between them.`,
  };
}

/**
 * The face-off, for any show a reader is entitled to see.
 *
 * Only the facts the face-off draws go to the browser — names, the stated stats
 * and which picture to show — rather than the card, so this page hands out less
 * than the programme it hangs off. Bouts where a corner has no picture are left
 * out by `faceOffBouts`; the camera libraries are loaded by the client only once
 * somebody asks for the camera.
 */
export default async function FaceOffPage({
  params,
  searchParams,
}: PageProps<"/e/[slug]/face-off">) {
  const { slug } = await params;
  const { bout } = await searchParams;
  const card = await visibleCardFor(slug);
  if (!card) notFound();

  const bouts = faceOffBouts(card);
  const requested = Array.isArray(bout) ? bout[0] : bout;

  return (
    <FaceOff
      slug={card.event.slug}
      eventName={card.event.name}
      bouts={bouts}
      initialIndex={startingIndex(bouts, requested)}
      target={faceOffTargetFor(card.event.slug)}
    />
  );
}

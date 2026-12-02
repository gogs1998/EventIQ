import { getDb, requireSecret } from "@/lib/db";
import { eventVisibility } from "@/lib/db/queries";
import { withinTrackLimit } from "@/lib/rate-limit";
import { countableRequest, trackSignals } from "@/lib/track";
import { nextTrackSession, readTrackToken, sameOrigin, signTrackToken } from "@/lib/track-token";

/**
 * Issues the counting token a programme presents with each beacon.
 *
 * Its own endpoint, and never cached, because the programme's HTML is served
 * from a shared cache and a token written into it would be one session shared
 * by the whole hall (lib/track-token.ts). A POST, so no cache anywhere will keep
 * an answer and the browser attaches an `Origin` it will not let a page forge.
 *
 * Only for a published show, and behind the same screen and the same
 * per-address allowance as the beacons themselves. Everything refused answers
 * 204 with no body, the same as an unknown show, so this cannot be used to find
 * out which drafts exist.
 *
 * A previous token for the same show, sent back as `previous`, keeps the
 * session it carried if that session is young enough, so a spectator through a
 * long evening is one visit and the ceiling on rows is never reset by renewing.
 */

export const dynamic = "force-dynamic";

const nothing = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  if (!(await withinTrackLimit(request))) return nothing();
  if (!sameOrigin(request.headers.get("origin"), { url: request.url, host: request.headers.get("host") })) {
    return nothing();
  }
  if (!countableRequest(trackSignals(request.headers))) return nothing();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return nothing();
  }
  const fields = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const slug = typeof fields.slug === "string" ? fields.slug : "";
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) return nothing();

  try {
    const event = await eventVisibility(await getDb(), slug);
    if (!event?.published) return nothing();

    const secret = await requireSecret("SESSION_SECRET");
    const now = Date.now();
    const session = nextTrackSession(slug, await readTrackToken(fields.previous, secret), now);
    return Response.json(
      { token: await signTrackToken(session, secret), expiresAt: session.expiresAt },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return nothing();
  }
}

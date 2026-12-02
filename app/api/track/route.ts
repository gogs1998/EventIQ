import { sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { getDb, requireSecret } from "@/lib/db";
import { eventVisibility, trackRefsBelong } from "@/lib/db/queries";
import { withinTrackLimit } from "@/lib/rate-limit";
import { countableRequest, parseTrackBody, trackSignals } from "@/lib/track";
import {
  TRACK_ROWS_PER_SESSION,
  readTrackToken,
  sameOrigin,
  trackDedupeKey,
  trackTokenLive,
} from "@/lib/track-token";

/**
 * Counts one interaction.
 *
 * Always answers 204, whatever happened. A spectator's programme must never show
 * an error because a counter failed, and a caller that could tell the difference
 * between a recognised and an unrecognised event would be a way of enumerating
 * which shows exist.
 *
 * Which is why what it will write has to be narrow. A spectator has no sign-in,
 * and an open endpoint that wrote whatever it was handed would be a table
 * anybody could fill, when these counts are the evidence a promoter puts in
 * front of a sponsor. So it is bounded by: the caller's allowance; an `Origin`
 * that is this site; whether the request looks like a browser at all; the shape
 * check in lib/track.ts; a counting token the server issued for this show and
 * that has not expired (lib/track-token.ts), which is where the session comes
 * from; the show being published with every id named actually on it; one row
 * per session per thing done; and a ceiling on rows per session.
 *
 * Privacy is unchanged and is the point: no address is stored, no cookie is set
 * and nothing here identifies a person. The crawler check reads the user agent
 * and the `Sec-Fetch-*` headers and stores neither. See section 9.
 */

const ok = () => new Response(null, { status: 204 });

export async function POST(request: Request) {
  if (!(await withinTrackLimit(request))) return ok();

  // A beacon is a POST, and a browser stamps every POST with the page's origin.
  if (!sameOrigin(request.headers.get("origin"), { url: request.url, host: request.headers.get("host") })) {
    return ok();
  }

  // A crawler, an unfurler, a headless browser or a scripted client is not a
  // spectator, and counting one puts a number in front of a sponsor that nobody
  // could defend. Refused before the body is even read: this costs nothing and
  // the rest of the route costs two queries.
  if (!countableRequest(trackSignals(request.headers))) return ok();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return ok();
  }

  const write = parseTrackBody(body);
  if (!write) return ok();

  try {
    // The session is the server's, out of a token it signed for this show and
    // nothing the body says about itself.
    const session = await readTrackToken(write.token, await requireSecret("SESSION_SECRET"));
    if (!session || session.slug !== write.slug || !trackTokenLive(session, Date.now())) return ok();

    const db = await getDb();

    // A draft show counts nothing. Its programme is not readable, so an
    // interaction with it did not happen, and a row saying otherwise would be in
    // the report the promoter sends afterwards.
    const event = await eventVisibility(db, write.slug);
    if (!event?.published) return ok();
    if (!(await trackRefsBelong(db, event.id, write))) return ok();

    // One statement, so the ceiling holds against beacons sent at once: the row
    // goes in only while the session is under it, and a second of the same thing
    // from the same session meets the unique index and is dropped.
    const a = schema.analyticsEvents;
    await db.run(sql`
      INSERT INTO ${a} (event_id, kind, bout_number, fighter_id, sponsor_id, session_id, dedupe_key, created_at)
      SELECT ${event.id}, ${write.kind}, ${write.boutNumber}, ${write.fighterId}, ${write.sponsorId},
             ${session.sessionId}, ${trackDedupeKey(session.sessionId, write)}, ${Date.now()}
      WHERE (SELECT count(*) FROM ${a} WHERE ${a.sessionId} = ${session.sessionId}) < ${TRACK_ROWS_PER_SESSION}
      ON CONFLICT DO NOTHING`);
  } catch {
    // A lost count is not worth an error in a spectator's face.
  }

  return ok();
}

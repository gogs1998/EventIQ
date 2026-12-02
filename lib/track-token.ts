/**
 * The credential a programme presents to be counted.
 *
 * /api/track cannot take a sign-in, because spectators have none, and it used to
 * take nothing at all: a crawler screen over headers the caller writes, and a
 * session id the caller chose. Anybody with curl and a browser's user agent
 * could put as many rows in front of a sponsor as they liked, each from a fresh
 * "spectator". These counts are the evidence a promoter sells against, so they
 * have to be defensible, and that starts with the server deciding what a
 * session is.
 *
 * So the server issues one. `/api/track/token` hands a programme a token for one
 * published show: a random session id, the show's slug, when the session began
 * and when this token stops working, signed with a key derived from
 * SESSION_SECRET. The beacon presents it, and the row's session id comes out of
 * the token rather than the body. The route then keeps one row per session per
 * thing done (one open, one expand of each bout, one tap on each sponsor) and a
 * ceiling on rows per session, so a token in the wrong hands is worth a few
 * dozen rows rather than a table.
 *
 * It is issued from its own no-store endpoint rather than written into the
 * page, because the programme's HTML is served from a shared cache for a minute
 * at a time (next.config.ts) and a token baked into it would be one session for
 * every spectator in the hall.
 *
 * What it does not do: stop somebody determined who fetches tokens as fast as
 * the per-address limiter allows. It turns forging a count from free into
 * something that costs addresses, and lets every number be stated as visits
 * rather than requests. Nothing in it identifies a person.
 */

/** A token stops working after an hour; the programme fetches another. */
export const TRACK_TOKEN_TTL_MS = 60 * 60 * 1000;

/**
 * A renewal keeps the session for up to this long after it began, so one
 * spectator through a long evening stays one visit rather than four.
 */
export const TRACK_SESSION_MAX_MS = 12 * 60 * 60 * 1000;

/**
 * Rows one session may write. A fifteen-bout card read end to end is an open,
 * fifteen expands, fifteen plays, a profile or two a corner and the sponsors
 * tapped: under a hundred. This is room for that and not much more.
 */
export const TRACK_ROWS_PER_SESSION = 150;

export type TrackSession = {
  /** The show the token was issued for. */
  slug: string;
  /** The session id, random, issued here. */
  sessionId: string;
  /** When the session began, carried across renewals. */
  startedAt: number;
  /** When this token stops being accepted. */
  expiresAt: number;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function key(secret: string): Promise<CryptoKey> {
  // Derived rather than SESSION_SECRET itself, so nothing signed here can ever
  // be presented as a promoter's session cookie, or the other way round.
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(`track-token:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SESSION_ID = /^[A-Za-z0-9_-]{16,64}$/;

export function newSessionId(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
}

export async function signTrackToken(session: TrackSession, secret: string): Promise<string> {
  const payload = toBase64Url(
    encoder.encode(JSON.stringify([session.slug, session.sessionId, session.startedAt, session.expiresAt])),
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), encoder.encode(payload)));
  return `${payload}.${toBase64Url(mac)}`;
}

/**
 * The session a token was signed for, or null for anything forged, mangled or
 * malformed. Expiry is not checked here, because renewing reads an expired
 * token on purpose; `trackTokenLive` is the check for counting.
 */
export async function readTrackToken(token: unknown, secret: string): Promise<TrackSession | null> {
  if (typeof token !== "string" || token.length > 512) return null;
  const [payload, mac, extra] = token.split(".");
  if (!payload || !mac || extra !== undefined) return null;
  try {
    const valid = await crypto.subtle.verify(
      "HMAC",
      await key(secret),
      fromBase64Url(mac) as BufferSource,
      encoder.encode(payload),
    );
    if (!valid) return null;
    const fields: unknown = JSON.parse(decoder.decode(fromBase64Url(payload)));
    if (!Array.isArray(fields) || fields.length !== 4) return null;
    const [slug, sessionId, startedAt, expiresAt] = fields;
    if (typeof slug !== "string" || !SLUG.test(slug)) return null;
    if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) return null;
    if (!Number.isSafeInteger(startedAt) || !Number.isSafeInteger(expiresAt)) return null;
    return { slug, sessionId, startedAt, expiresAt };
  } catch {
    return null;
  }
}

/** Whether a read token may be counted against at this moment. */
export function trackTokenLive(session: TrackSession, now: number): boolean {
  return now < session.expiresAt;
}

/**
 * The session to issue for a show: the one carried by a previous token for the
 * same show if it is genuine and its session young enough, a new one otherwise.
 * The ceiling on rows is per session, so renewing never resets it.
 */
export function nextTrackSession(slug: string, previous: TrackSession | null, now: number): TrackSession {
  const carried =
    previous && previous.slug === slug && now - previous.startedAt < TRACK_SESSION_MAX_MS && previous.startedAt <= now
      ? previous
      : null;
  return {
    slug,
    sessionId: carried?.sessionId ?? newSessionId(),
    startedAt: carried?.startedAt ?? now,
    expiresAt: now + TRACK_TOKEN_TTL_MS,
  };
}

/**
 * Whether the request was sent by a page on this origin. A beacon is a POST,
 * and a browser puts `Origin` on every POST and will not let a page change it,
 * so a missing one or another site's is not our programme counting itself.
 */
export function sameOrigin(origin: string | null, request: { url: string; host: string | null }): boolean {
  if (!origin || origin === "null") return false;
  try {
    const host = new URL(origin).host;
    return host === new URL(request.url).host || host === request.host;
  } catch {
    return false;
  }
}

/**
 * One row per session per thing done. Written into a column with a unique index,
 * because a unique index over the nullable reference columns themselves would
 * treat every null as distinct and dedupe nothing.
 */
export function trackDedupeKey(
  sessionId: string,
  write: { kind: string; boutNumber: number | null; fighterId: string | null; sponsorId: string | null },
): string {
  return [sessionId, write.kind, write.boutNumber ?? "", write.fighterId ?? "", write.sponsorId ?? ""].join("|");
}

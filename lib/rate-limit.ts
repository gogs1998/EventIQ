import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * Rate limiting for the three things a stranger can reach.
 *
 * /api/import-record takes no token, because the more valuable half of the
 * importer is the promoter filling in the fighters who never reply and putting it
 * behind an invite would remove that. What it does instead is refuse to be a
 * general-purpose proxy: a strict host and path allowlist, one canonical cache
 * row per fighter, and a week's cache in front of the source site.
 *
 * The login form and /api/track are open for their own reasons — one has to be
 * reachable to sign in and the other is called by every spectator's programme —
 * and neither of them bounds how often somebody can ask. So this does. It uses
 * Cloudflare's own rate limiting binding rather than a counter of our own,
 * because the counter is the thing being protected: a D1-backed limiter answers
 * an unauthenticated flood with a database write per request, which is the shape
 * of the problem rather than the fix.
 *
 * A missing binding refuses in production. There is one exception and it is only
 * for development: a limiter that is not there would otherwise take the login
 * form with it, and a laptop is not the thing being defended. Anything deployed
 * that has lost its binding fails closed, because a deployment missing its own
 * protection must not look like a working one.
 *
 * The per-address limiter is not the whole of the login defence. It counts
 * callers, and a password guessed from a thousand addresses is not a caller —
 * that is what the per-account lockout in lib/lockout.ts is for.
 */

/** Ten a minute per address. Nobody pastes links faster than that by hand. */
export const IMPORT_LOOKUPS_PER_MINUTE = 10;

/** Ten a minute per address. Somebody who has forgotten their password tries three. */
export const LOGIN_ATTEMPTS_PER_MINUTE = 10;

/**
 * Sixty a minute per address. A spectator reading a fifteen-bout card sends an
 * open, a handful of expands and the sponsors they tap, so this is loose enough
 * that a hall of people on one venue wifi are not counting against each other
 * and tight enough that a script cannot fill the table.
 */
export const TRACK_WRITES_PER_MINUTE = 60;

/**
 * Who is asking, as the edge sees it.
 *
 * `CF-Connecting-IP` is set by Cloudflare on every request that reaches a Worker
 * and cannot be spoofed by the client, which is why it is preferred over
 * `X-Forwarded-For` — that one is a header the caller writes. The forwarded
 * headers are read only as a fallback for running behind something else.
 *
 * Everything unattributable shares one bucket. That is deliberate: it means a
 * caller cannot escape the limit by arriving without an address, and it costs
 * only that local development shares its allowance with itself.
 */
/** Headers, from a request or from next/headers, which is read-only. */
export type HeaderReader = { get(name: string): string | null };

export function callerKey(headers: HeaderReader): string {
  const direct = headers.get("cf-connecting-ip")?.trim();
  if (direct) return addressBucket(direct);

  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return addressBucket(forwarded);

  return "unattributed";
}

/**
 * The part of an address that names a caller rather than one of their devices.
 *
 * An IPv4 address is the caller. An IPv6 one is not: a single home connection
 * or a single rented server is routinely handed a whole /64, which is eighteen
 * quintillion addresses, so keyed on the full address every guess could arrive
 * as a fresh caller with a fresh allowance. The /64 is the unit an ISP hands
 * out, so it is the unit counted. An IPv4 address written in IPv6 form is
 * counted as the IPv4 address it is.
 */
export function addressBucket(address: string): string {
  const ip = address.trim().toLowerCase().replace(/%.*$/, "");
  if (!ip.includes(":")) return ip;

  const mapped = /^(?:0*:)*:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped) return mapped[1];

  const halves = ip.split("::");
  if (halves.length > 2) return ip;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return ip;
  const groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  if (!groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return ip;

  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

/**
 * The bindings, by the names wrangler.jsonc declares them under. A name changed
 * in one file and not the other is a limiter that is simply absent, which in
 * production is a refusal — so lib/wrangler-config.test.ts holds the two lists
 * together rather than this comment asking somebody to.
 */
type Limiter = "IMPORT_LOOKUPS" | "LOGIN_ATTEMPTS" | "TRACK_WRITES";

async function within(name: Limiter, key: string): Promise<boolean> {
  const { env } = await getCloudflareContext({ async: true });
  const limiter = env[name];
  if (!limiter) return process.env.NODE_ENV !== "production";

  const { success } = await limiter.limit({ key });
  return success;
}

/** True while this caller is inside their allowance. */
export async function withinImportLimit(request: Request): Promise<boolean> {
  return withinImportLimitFrom(request.headers);
}

/** The same allowance, for the fighter's lookup, which is a server action with headers and no Request. */
export async function withinImportLimitFrom(headers: HeaderReader): Promise<boolean> {
  return within("IMPORT_LOOKUPS", callerKey(headers));
}

/**
 * The same allowance, keyed on the promoter rather than on the address.
 *
 * The card editor's paste box goes through a server action with a session on it,
 * so there is a better answer to "who is asking" than an address: an office with
 * two people entering two cards from one connection is two promoters, and a
 * promoter on a train is one promoter however many addresses they arrive from.
 * It shares the binding with the open endpoint deliberately — the thing being
 * protected is somebody else's website, and it should not matter which of our
 * doors a lookup came through.
 */
export async function withinPromoterImportLimit(promoterId: string): Promise<boolean> {
  return within("IMPORT_LOOKUPS", `promoter:${promoterId}`);
}

/**
 * Headers rather than a request, because the login form posts to a server action
 * and there is no Request to hand there.
 */
export async function withinLoginLimit(headers: HeaderReader): Promise<boolean> {
  return within("LOGIN_ATTEMPTS", callerKey(headers));
}

export async function withinTrackLimit(request: Request): Promise<boolean> {
  return within("TRACK_WRITES", callerKey(request.headers));
}

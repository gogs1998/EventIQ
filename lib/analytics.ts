import type { AnalyticsKind } from "@/lib/types";

/**
 * Counting what a sponsor asks about.
 *
 * The point of this is the report a promoter sends afterwards, which turns bout
 * sponsorship from a favour into a product. That only works if the numbers are
 * true, so this counts real interactions and nothing else. There is no
 * estimation, no modelling, and no filling in of gaps: a show with no spectators
 * scanning the code reads as zero, which is information.
 *
 * There is no identifier for a person here and none is wanted. Each beacon
 * carries a counting token the server issued for this visit to this show
 * (lib/track-token.ts): the session in it is random, chosen by the server rather
 * than here, and lives in sessionStorage for the length of the visit, so that
 * opening the programme twice on the same walk to your seat is one spectator
 * rather than two. It is not a cookie, it is not stored against anything else,
 * and closing the tab ends it. The token is fetched from its own endpoint rather
 * than read out of the page, because the page is served from a shared cache.
 */

export const TOKEN_KEY = "eventiq_track_token";

export type TrackEvent = {
  slug: string;
  kind: AnalyticsKind;
  boutNumber?: number;
  fighterId?: string;
  sponsorId?: string;
};

type Held = { token: string; expiresAt: number };

/** Renewed this long before it runs out, so a tap never carries a dead one. */
const RENEW_BEFORE_MS = 5 * 60 * 1000;

const pending = new Map<string, Promise<string | null>>();

function held(slug: string): Held | null {
  try {
    const raw = sessionStorage.getItem(`${TOKEN_KEY}:${slug}`);
    return raw ? (JSON.parse(raw) as Held) : null;
  } catch {
    return null;
  }
}

/**
 * The token for this show, from sessionStorage while it is good, otherwise from
 * the server — handing back the old one so the visit keeps its session.
 */
function tokenFor(slug: string): Promise<string | null> {
  const current = held(slug);
  if (current && current.expiresAt - Date.now() > RENEW_BEFORE_MS) return Promise.resolve(current.token);

  const inflight = pending.get(slug);
  if (inflight) return inflight;
  const request = fetch("/api/track/token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug, previous: current?.token }),
  })
    .then(async (res) => {
      if (res.status !== 200) return null;
      const fresh = (await res.json()) as Held;
      try {
        sessionStorage.setItem(`${TOKEN_KEY}:${slug}`, JSON.stringify(fresh));
      } catch {
        // Private browsing. The token still works for this page.
      }
      return fresh.token;
    })
    .catch(() => null)
    .finally(() => pending.delete(slug));
  pending.set(slug, request);
  return request;
}

/**
 * Fire and forget, via sendBeacon where it exists.
 *
 * A tap on a sponsor's logo navigates away immediately, and a normal fetch is
 * cancelled when the page unloads, so the taps that matter most are exactly the
 * ones a fetch would lose. The token is normally already held by then, because
 * the page open fetched it, and the beacon goes in the same tick. Nothing here
 * is ever awaited by the caller: counting must never be able to make the
 * programme feel slow, and a failure to count is not worth telling a spectator
 * about.
 */
export function track(event: TrackEvent): void {
  if (typeof window === "undefined") return;
  void tokenFor(event.slug).then((token) => {
    if (!token) return;
    try {
      const body = JSON.stringify({ ...event, token });
      if (navigator.sendBeacon) {
        navigator.sendBeacon("/api/track", new Blob([body], { type: "application/json" }));
        return;
      }
      void fetch("/api/track", { method: "POST", body, keepalive: true });
    } catch {
      // Losing a count is fine.
    }
  });
}

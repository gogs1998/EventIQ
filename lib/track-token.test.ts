import { describe, expect, it } from "vitest";
import {
  TRACK_SESSION_MAX_MS,
  TRACK_TOKEN_TTL_MS,
  nextTrackSession,
  readTrackToken,
  sameOrigin,
  signTrackToken,
  trackDedupeKey,
  trackTokenLive,
} from "@/lib/track-token";

/**
 * The server deciding what a session is, so a count is a visit the server knows
 * about rather than whatever a caller wrote in a body. The route's use of it,
 * against a real database, is in tests/db/track.test.ts.
 */
const SECRET = "test-session-secret-0123456789abcdef";
const NOW = 1_700_000_000_000;
const SESSION = { slug: "cage-county-12", sessionId: "AbCdEfGhIjKlMnOpQrStUv", startedAt: NOW, expiresAt: NOW + TRACK_TOKEN_TTL_MS };

describe("signTrackToken and readTrackToken", () => {
  it("reads back exactly what was signed", async () => {
    expect(await readTrackToken(await signTrackToken(SESSION, SECRET), SECRET)).toEqual(SESSION);
  });

  it("refuses a token signed with another secret", async () => {
    expect(await readTrackToken(await signTrackToken(SESSION, "another-secret-0123456789abcdef"), SECRET)).toBeNull();
  });

  it("refuses a token whose payload was changed after signing", async () => {
    const [, mac] = (await signTrackToken(SESSION, SECRET)).split(".");
    const [payload] = (await signTrackToken({ ...SESSION, sessionId: "SomebodyElsesSession0" }, SECRET)).split(".");
    expect(await readTrackToken(`${payload}.${mac}`, SECRET)).toBeNull();
  });

  it("refuses anything that is not a token at all", async () => {
    for (const token of [undefined, null, 42, "", "one-part", "a.b.c", "x".repeat(600), "!!.??"]) {
      expect(await readTrackToken(token, SECRET), String(token)).toBeNull();
    }
  });
});

describe("trackTokenLive", () => {
  it("is live until it expires and not a moment after", () => {
    expect(trackTokenLive(SESSION, NOW)).toBe(true);
    expect(trackTokenLive(SESSION, SESSION.expiresAt - 1)).toBe(true);
    expect(trackTokenLive(SESSION, SESSION.expiresAt)).toBe(false);
  });
});

describe("nextTrackSession", () => {
  it("starts a new session with nothing to carry", () => {
    const next = nextTrackSession("cage-county-12", null, NOW);
    expect(next.startedAt).toBe(NOW);
    expect(next.expiresAt).toBe(NOW + TRACK_TOKEN_TTL_MS);
    expect(next.sessionId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(nextTrackSession("cage-county-12", null, NOW).sessionId).not.toBe(next.sessionId);
  });

  it("carries the session through a renewal, even of an expired token", () => {
    const later = NOW + 3 * TRACK_TOKEN_TTL_MS;
    const next = nextTrackSession("cage-county-12", SESSION, later);
    expect(next).toEqual({ ...SESSION, expiresAt: later + TRACK_TOKEN_TTL_MS });
  });

  it("does not carry a session to another show, or past its age", () => {
    expect(nextTrackSession("budo-80", SESSION, NOW).sessionId).not.toBe(SESSION.sessionId);
    expect(nextTrackSession("cage-county-12", SESSION, NOW + TRACK_SESSION_MAX_MS).sessionId).not.toBe(
      SESSION.sessionId,
    );
  });
});

describe("sameOrigin", () => {
  const request = { url: "https://eventiq.win/api/track", host: "eventiq.win" };

  it("takes a beacon from a page on this site", () => {
    expect(sameOrigin("https://eventiq.win", request)).toBe(true);
    expect(sameOrigin("http://localhost:3000", { url: "http://localhost:3000/api/track", host: "localhost:3000" })).toBe(true);
  });

  it("refuses another site, an opaque origin and none", () => {
    expect(sameOrigin("https://evil.example", request)).toBe(false);
    expect(sameOrigin("https://eventiq.win.evil.example", request)).toBe(false);
    expect(sameOrigin("null", request)).toBe(false);
    expect(sameOrigin(null, request)).toBe(false);
    expect(sameOrigin("not a url", request)).toBe(false);
  });
});

describe("trackDedupeKey", () => {
  it("tells apart everything a count can be about, and nothing else", () => {
    const tap = { kind: "sponsor_tap", boutNumber: 3, fighterId: "a", sponsorId: "s" };
    expect(trackDedupeKey("s1", tap)).toBe(trackDedupeKey("s1", { ...tap }));
    expect(trackDedupeKey("s1", tap)).not.toBe(trackDedupeKey("s2", tap));
    expect(trackDedupeKey("s1", tap)).not.toBe(trackDedupeKey("s1", { ...tap, boutNumber: 4 }));
    expect(trackDedupeKey("s1", tap)).not.toBe(trackDedupeKey("s1", { ...tap, sponsorId: null }));
  });
});

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { POST as track } from "@/app/api/track/route";
import { POST as issue } from "@/app/api/track/token/route";
import { TRACK_ROWS_PER_SESSION, TRACK_TOKEN_TTL_MS, signTrackToken } from "@/lib/track-token";
import { plantPromoters, plantShow } from "./fixtures";
import { TEST_SESSION_SECRET, testDatabase } from "./harness";

/**
 * The counter against a real database, because the two things it promises —
 * one row per session per thing done, and a ceiling per session — are promises
 * a unique index and a single statement keep, and only a database can break one.
 */

const platform = testDatabase();
const ORIGIN = "https://eventiq.win";
const PHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      "user-agent": PHONE,
      "sec-fetch-site": "same-origin",
      "sec-fetch-mode": "cors",
      "sec-fetch-dest": "empty",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function show(published = true) {
  const db = platform().db;
  await plantPromoters(db, [{ id: "pr_cage", name: "Cage County" }]);
  await plantShow(db, { promoterId: "pr_cage", slug: "cage-county-12", published, bouts: 3 });
}

async function tokenFor(slug: string, previous?: string): Promise<string | null> {
  const res = await issue(post("/api/track/token", { slug, previous }));
  if (res.status !== 200) return null;
  expect(res.headers.get("cache-control")).toBe("no-store");
  return ((await res.json()) as { token: string }).token;
}

async function rows() {
  return platform()
    .db.select({ kind: schema.analyticsEvents.kind, sessionId: schema.analyticsEvents.sessionId })
    .from(schema.analyticsEvents)
    .where(eq(schema.analyticsEvents.eventId, "ev_cage-county-12"));
}

describe("the counting token", () => {
  it("is issued for a published show and refused for a draft, alike to an unknown one", async () => {
    await show(false);
    expect(await tokenFor("cage-county-12")).toBeNull();
    expect(await tokenFor("no-such-show")).toBeNull();
  });

  it("is refused to a page on another site, and to a caller with no origin", async () => {
    await show();
    expect((await issue(post("/api/track/token", { slug: "cage-county-12" }, { origin: "https://evil.example" }))).status).toBe(204);
    const bare = post("/api/track/token", { slug: "cage-county-12" });
    bare.headers.delete("origin");
    expect((await issue(bare)).status).toBe(204);
  });

  it("keeps the session across a renewal, so the ceiling is not reset by asking again", async () => {
    await show();
    const first = (await tokenFor("cage-county-12"))!;
    const second = (await tokenFor("cage-county-12", first))!;
    await track(post("/api/track", { slug: "cage-county-12", kind: "programme_open", token: first }));
    await track(post("/api/track", { slug: "cage-county-12", kind: "programme_open", token: second }));
    expect(await rows()).toHaveLength(1);
  });
});

describe("/api/track", () => {
  it("counts a beacon carrying a token, under the session the server issued", async () => {
    await show();
    const token = (await tokenFor("cage-county-12"))!;
    expect((await track(post("/api/track", { slug: "cage-county-12", kind: "programme_open", token }))).status).toBe(204);
    const written = await rows();
    expect(written).toHaveLength(1);
    expect(written[0].sessionId).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  });

  it("drops a beacon with no token, a forged one, or one for another show", async () => {
    await show();
    const genuine = (await tokenFor("cage-county-12"))!;
    const forged = await signTrackToken(
      { slug: "cage-county-12", sessionId: "attacker-chosen-session", startedAt: Date.now(), expiresAt: Date.now() + 60_000 },
      "not-the-secret-at-all-0123456789abcdef",
    );
    const elsewhere = await signTrackToken(
      { slug: "another-show", sessionId: "a-real-looking-session", startedAt: Date.now(), expiresAt: Date.now() + 60_000 },
      TEST_SESSION_SECRET,
    );
    const tampered = `${genuine.slice(0, -2)}${genuine.endsWith("AA") ? "BB" : "AA"}`;
    for (const token of [undefined, forged, elsewhere, tampered, "not.a-token"]) {
      await track(post("/api/track", { slug: "cage-county-12", kind: "programme_open", token }));
    }
    // A client-chosen session id is not read at all.
    await track(post("/api/track", { slug: "cage-county-12", kind: "programme_open", sessionId: "0b9c1f2e-3a4b-4c5d" }));
    expect(await rows()).toHaveLength(0);
  });

  it("drops an expired token", async () => {
    await show();
    const now = Date.now();
    const expired = await signTrackToken(
      { slug: "cage-county-12", sessionId: "an-expired-session-id", startedAt: now - TRACK_TOKEN_TTL_MS - 1, expiresAt: now - 1 },
      TEST_SESSION_SECRET,
    );
    await track(post("/api/track", { slug: "cage-county-12", kind: "programme_open", token: expired }));
    expect(await rows()).toHaveLength(0);
  });

  it("drops a beacon from another origin, or none", async () => {
    await show();
    const token = (await tokenFor("cage-county-12"))!;
    await track(post("/api/track", { slug: "cage-county-12", kind: "programme_open", token }, { origin: "https://evil.example" }));
    const bare = post("/api/track", { slug: "cage-county-12", kind: "programme_open", token });
    bare.headers.delete("origin");
    await track(bare);
    expect(await rows()).toHaveLength(0);
  });

  it("counts each thing once per session, however many times it is sent", async () => {
    await show();
    const token = (await tokenFor("cage-county-12"))!;
    const send = (body: object) => track(post("/api/track", { slug: "cage-county-12", token, ...body }));
    await Promise.all([
      send({ kind: "programme_open" }),
      send({ kind: "programme_open" }),
      send({ kind: "bout_expand", boutNumber: 1 }),
      send({ kind: "bout_expand", boutNumber: 1 }),
      send({ kind: "bout_expand", boutNumber: 2 }),
    ]);
    expect((await rows()).map((r) => r.kind).sort()).toEqual(["bout_expand", "bout_expand", "programme_open"]);

    // Another spectator doing the same is counted in their own right.
    const other = (await tokenFor("cage-county-12"))!;
    await track(post("/api/track", { slug: "cage-county-12", kind: "programme_open", token: other }));
    expect(await rows()).toHaveLength(4);
  });

  it("stops writing for a session at the ceiling", async () => {
    await show();
    const token = (await tokenFor("cage-county-12"))!;
    const [{ sessionId }] = await (async () => {
      await track(post("/api/track", { slug: "cage-county-12", kind: "programme_open", token }));
      return rows();
    })();
    // Fill the session to the ceiling directly; sending that many beacons would
    // only be slower at proving the same statement.
    const now = Date.now();
    const filler = Array.from({ length: TRACK_ROWS_PER_SESSION - 1 }, (_, i) => ({
      eventId: "ev_cage-county-12",
      kind: "profile_view",
      sessionId,
      dedupeKey: `filler-${i}`,
      createdAt: now,
    }));
    // Fifteen rows at a time: D1 binds at most a hundred variables a statement.
    for (let i = 0; i < filler.length; i += 15) {
      await platform().db.insert(schema.analyticsEvents).values(filler.slice(i, i + 15));
    }
    expect(await rows()).toHaveLength(TRACK_ROWS_PER_SESSION);
    await track(post("/api/track", { slug: "cage-county-12", kind: "bout_expand", boutNumber: 3, token }));
    expect(await rows()).toHaveLength(TRACK_ROWS_PER_SESSION);
  });
});

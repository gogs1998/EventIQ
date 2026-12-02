import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { changePassword } from "@/app/promoter/account/actions";
import { setPasswordFromReset } from "@/app/promoter/reset/[token]/actions";
import { digestToken, hashPassword } from "@/lib/auth";
import { ACCOUNT_COPY, RESET_COPY } from "@/lib/copy";
import { LOCKOUT_ATTEMPTS, loginBucket } from "@/lib/lockout";
import { attemptLogin } from "@/lib/session";
import { plantPromoters } from "./fixtures";
import { TEST_SESSION_SECRET, signInAs, testDatabase } from "./harness";

/**
 * The lockout against a real database, because the thing that was wrong with it
 * was a race between requests, and only a database can lose one.
 */

const platform = testDatabase();
const PASSWORD = "correct horse battery staple";

async function promoter() {
  const db = platform().db;
  await plantPromoters(db, [{ id: "pr_cage", name: "Cage County" }]);
  await db
    .update(schema.promoters)
    .set({ passwordHash: await hashPassword(PASSWORD) })
    .where(eq(schema.promoters.id, "pr_cage"));
  return db;
}

/** Two address buckets, as `loginBucket` would name them. Opaque strings here. */
const ATTACKER = "bucket-attacker";
const PROMOTER = "bucket-promoter";

async function failures(bucket: string) {
  const [row] = await platform()
    .db.select({ failedLogins: schema.loginFailures.failedLogins })
    .from(schema.loginFailures)
    .where(and(eq(schema.loginFailures.promoterId, "pr_cage"), eq(schema.loginFailures.bucket, bucket)));
  return row?.failedLogins ?? 0;
}

async function lock(bucket: string, firstFailedLoginAt = Date.now()) {
  await platform()
    .db.insert(schema.loginFailures)
    .values({ promoterId: "pr_cage", bucket, failedLogins: LOCKOUT_ATTEMPTS, firstFailedLoginAt });
}

describe("attemptLogin", () => {
  it("lets the right password in and leaves nothing counted against that address", async () => {
    const db = await promoter();
    expect((await attemptLogin(db, "pr_cage", "wrong", PROMOTER)).ok).toBe(false);
    expect(await failures(PROMOTER)).toBe(1);
    expect((await attemptLogin(db, "pr_cage", PASSWORD, PROMOTER)).ok).toBe(true);
    expect(await failures(PROMOTER)).toBe(0);
  });

  it("checks no more passwords from one address than the lockout allows, however many arrive at once", async () => {
    const db = await promoter();
    const results = await Promise.all(
      Array.from({ length: LOCKOUT_ATTEMPTS + 6 }, () => attemptLogin(db, "pr_cage", "wrong", ATTACKER)),
    );
    expect(results.every((result) => !result.ok)).toBe(true);
    expect(await failures(ATTACKER)).toBe(LOCKOUT_ATTEMPTS);
    // Locked: from that address the right password is refused too, until the window closes.
    expect((await attemptLogin(db, "pr_cage", PASSWORD, ATTACKER)).ok).toBe(false);
    expect(await failures(ATTACKER)).toBe(LOCKOUT_ATTEMPTS);
  });

  /**
   * The slug is in the public docs. A count per account let anybody keep the
   * promoter out of their own dashboard with ten guesses every fifteen minutes.
   */
  it("locks the guessing address out and lets the promoter in from another", async () => {
    const db = await promoter();
    for (let i = 0; i < LOCKOUT_ATTEMPTS + 2; i += 1) await attemptLogin(db, "pr_cage", "wrong", ATTACKER);
    expect((await attemptLogin(db, "pr_cage", PASSWORD, ATTACKER)).ok).toBe(false);

    expect((await attemptLogin(db, "pr_cage", PASSWORD, PROMOTER)).ok).toBe(true);
    // The promoter's sign-in clears their own count, not the attacker's lock.
    expect(await failures(ATTACKER)).toBe(LOCKOUT_ATTEMPTS);
  });

  it("opens again once the window has closed, and prunes the row that held it", async () => {
    const db = await promoter();
    await lock(ATTACKER, Date.now() - 16 * 60 * 1000);
    expect((await attemptLogin(db, "pr_cage", PASSWORD, ATTACKER)).ok).toBe(true);
    expect(await failures(ATTACKER)).toBe(0);
  });

  it("answers an unknown promoter the way it answers a wrong password", async () => {
    const db = await promoter();
    expect(await attemptLogin(db, "nobody", PASSWORD, ATTACKER)).toEqual({ ok: false });
    expect(await failures(ATTACKER)).toBe(0);
  });
});

describe("changePassword", () => {
  /** What a request with no address is counted under, which is what the test requests are. */
  let UNATTRIBUTED = "";
  beforeAll(async () => {
    UNATTRIBUTED = await loginBucket("unattributed", TEST_SESSION_SECRET);
  });

  const change = (current: string) => {
    const data = new FormData();
    data.set("current", current);
    data.set("next", "a much longer new password");
    data.set("confirm", "a much longer new password");
    return changePassword(null, data);
  };

  it("counts a wrong current password against the account, like the login form", async () => {
    await promoter();
    await signInAs("pr_cage");
    expect(await change("wrong")).toEqual({
      ok: false,
      error: ACCOUNT_COPY.currentNotRecognised,
    });
    expect(await failures(UNATTRIBUTED)).toBe(1);
  });

  it("takes no current password at all from an address that is locked out", async () => {
    await promoter();
    await lock(UNATTRIBUTED);
    await signInAs("pr_cage");
    expect(await change(PASSWORD)).toEqual({
      ok: false,
      error: ACCOUNT_COPY.currentNotRecognised,
    });
  });

  it("still changes it for the right current password, and clears every count on the account", async () => {
    await promoter();
    await lock(ATTACKER);
    await signInAs("pr_cage");
    expect((await change(PASSWORD)).ok).toBe(true);
    expect(await failures(UNATTRIBUTED)).toBe(0);
    expect(await failures(ATTACKER)).toBe(0);
  });
});

describe("setPasswordFromReset", () => {
  it("sets one password from a link opened twice at once, not two", async () => {
    const db = await promoter();
    const token = "reset-token-0123456789abcdef0123456789";
    const now = Date.now();
    await db.insert(schema.passwordResets).values({
      id: "rs_1",
      promoterId: "pr_cage",
      tokenDigest: await digestToken(token),
      expiresAt: now + 30 * 60 * 1000,
      createdAt: now,
    });

    const reset = (password: string) => {
      const data = new FormData();
      data.set("token", token);
      data.set("next", password);
      data.set("confirm", password);
      return setPasswordFromReset(null, data);
    };
    const results = await Promise.all([reset("first new password 1"), reset("second new password 2")]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      { ok: false, error: RESET_COPY.deadBody },
    ]);
  });
});

import { describe, expect, it } from "vitest";
import {
  LOCKOUT_ATTEMPTS,
  LOCKOUT_WINDOW_MS,
  NO_FAILURES,
  afterFailure,
  lockedOut,
  loginBucket,
} from "@/lib/lockout";

/**
 * The counts held against one account from one address bucket. Keyed on both,
 * so a stranger guessing locks themselves out and never the promoter signing in
 * from somewhere else (lib/lockout.ts); the per-bucket behaviour against a real
 * database is in tests/db/login.test.ts.
 */
const NOW = 1_700_000_000_000;

describe("lockedOut", () => {
  it("lets a promoter who has fumbled it a few times keep trying", () => {
    expect(lockedOut(NO_FAILURES, NOW)).toBe(false);
    expect(lockedOut({ failedLogins: 9, firstFailedLoginAt: NOW - 1000 }, NOW)).toBe(false);
  });

  it("closes the account on the tenth wrong password in the window", () => {
    expect(lockedOut({ failedLogins: LOCKOUT_ATTEMPTS, firstFailedLoginAt: NOW - 1000 }, NOW)).toBe(
      true,
    );
  });

  /**
   * The window is not extended by knocking, so even the address that locked
   * itself is let back in when it closes.
   */
  it("opens again once the window has passed, however many attempts there were", () => {
    const shut = { failedLogins: 400, firstFailedLoginAt: NOW - LOCKOUT_WINDOW_MS };
    expect(lockedOut(shut, NOW)).toBe(false);
    expect(lockedOut(shut, NOW - 1)).toBe(true);
  });

  it("treats a count with no window as nothing held, rather than as a lock", () => {
    expect(lockedOut({ failedLogins: 99, firstFailedLoginAt: null }, NOW)).toBe(false);
  });
});

describe("afterFailure", () => {
  it("opens a window on the first wrong password", () => {
    expect(afterFailure(NO_FAILURES, NOW)).toEqual({ failedLogins: 1, firstFailedLoginAt: NOW });
  });

  it("counts up inside the window without moving its start", () => {
    expect(afterFailure({ failedLogins: 3, firstFailedLoginAt: NOW - 60_000 }, NOW)).toEqual({
      failedLogins: 4,
      firstFailedLoginAt: NOW - 60_000,
    });
  });

  it("starts a fresh window when the last failure was long ago", () => {
    expect(
      afterFailure({ failedLogins: 9, firstFailedLoginAt: NOW - LOCKOUT_WINDOW_MS - 1 }, NOW),
    ).toEqual({ failedLogins: 1, firstFailedLoginAt: NOW });
  });

  it("takes ten failures in the window to shut the door, and no fewer", () => {
    let failures = NO_FAILURES;
    for (let attempt = 0; attempt < LOCKOUT_ATTEMPTS - 1; attempt += 1) {
      failures = afterFailure(failures, NOW);
      expect(lockedOut(failures, NOW)).toBe(false);
    }
    expect(lockedOut(afterFailure(failures, NOW), NOW)).toBe(true);
  });
});

describe("loginBucket", () => {
  const SECRET = "test-session-secret-0123456789abcdef";

  it("names the same address the same way every time", async () => {
    expect(await loginBucket("203.0.113.7", SECRET)).toBe(await loginBucket("203.0.113.7", SECRET));
  });

  it("keeps different addresses apart, so one cannot lock out another", async () => {
    expect(await loginBucket("203.0.113.7", SECRET)).not.toBe(await loginBucket("203.0.113.8", SECRET));
  });

  /** An unkeyed hash of an IPv4 address is reversed by trying all four billion. */
  it("stores neither the address nor anything computable without the secret", async () => {
    const bucket = await loginBucket("203.0.113.7", SECRET);
    expect(bucket).toMatch(/^[0-9a-f]{32}$/);
    expect(bucket).not.toContain("203");
    expect(await loginBucket("203.0.113.7", "another-secret-entirely-0123456789")).not.toBe(bucket);
  });
});

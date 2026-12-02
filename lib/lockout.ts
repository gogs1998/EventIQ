/**
 * The bound on guessing one promoter's password.
 *
 * The limiter at the edge counts callers per minute. This counts wrong
 * passwords against one account **from one address bucket** (lib/rate-limit.ts:
 * an IPv4 address or an IPv6 /64), and shuts that bucket out of that account for
 * the rest of a fifteen-minute window after the tenth.
 *
 * It used to be one count per account, on the reasoning that a patient guess
 * spread over a thousand addresses is a thousand callers each inside their
 * allowance. That was true and it was the wrong trade. The promoter's slug is in
 * the public docs, so ten wrong passwords every fifteen minutes from anywhere —
 * one script, one address — kept the promoter out of their own dashboard for as
 * long as anybody cared to run it, and on show night there is nobody to ring for
 * a reset. A lockout a stranger controls is a worse outcome than the guessing it
 * bounds, so the count is keyed on account and bucket, and the promoter signing
 * in from anywhere else is never inside somebody else's lock.
 *
 * What that gives up: a guess spread across many buckets is bounded per bucket
 * (forty an hour each) rather than per account. Against a PBKDF2 verifier and a
 * password of any real length that is still not a guess of a useful size, and
 * the alternative was handing every stranger an off switch.
 *
 * The window is still not extended by attempts made while locked, so even the
 * bucket that locked itself is let back in fifteen minutes after its window
 * began. A locked attempt still gets the same answer, after the same work, as a
 * wrong password or an unknown promoter (lib/session.ts), so none of this is
 * visible from outside.
 *
 * The functions on counts are pure, so every branch is testable without a
 * database. The rows they describe are `login_failures`; lib/session.ts is what
 * writes them.
 */

/** Ten wrong passwords in the window locks the account to that bucket. */
export const LOCKOUT_ATTEMPTS = 10;

/** And it stays locked until fifteen minutes after the first of them. */
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

export type LoginFailures = {
  failedLogins: number;
  firstFailedLoginAt: number | null;
};

/** Nothing held against this account from this bucket: what a successful sign-in restores. */
export const NO_FAILURES: LoginFailures = { failedLogins: 0, firstFailedLoginAt: null };

function withinWindow(failures: LoginFailures, now: number): boolean {
  return failures.firstFailedLoginAt !== null && now - failures.firstFailedLoginAt < LOCKOUT_WINDOW_MS;
}

/** Whether this account is closed to any password from this bucket just now. */
export function lockedOut(failures: LoginFailures, now: number): boolean {
  return failures.failedLogins >= LOCKOUT_ATTEMPTS && withinWindow(failures, now);
}

/**
 * The counters after one more wrong password. A failure outside the window opens
 * a new one, so an old attempt from a month ago is not half a lockout.
 */
export function afterFailure(failures: LoginFailures, now: number): LoginFailures {
  if (!withinWindow(failures, now)) return { failedLogins: 1, firstFailedLoginAt: now };
  return { failedLogins: failures.failedLogins + 1, firstFailedLoginAt: failures.firstFailedLoginAt };
}

/**
 * What the bucket is stored as: an HMAC of it rather than the address, so the
 * table holding the counts is not also a record of who tried to sign in. Keyed,
 * because an unkeyed hash of an IPv4 address is reversed by trying all of them.
 */
export async function loginBucket(callerKey: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(`login-bucket:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(callerKey)));
  return Array.from(mac.subarray(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

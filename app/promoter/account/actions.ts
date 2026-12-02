"use server";

import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { attempt, done, refuse, type ActionResult } from "@/lib/action-result";
import {
  ABSENT_PROMOTER_HASH,
  hashPassword,
  passwordLongEnough,
  verifyPassword,
} from "@/lib/auth";
import { ACCOUNT_COPY, ACTION_ERRORS } from "@/lib/copy";
import { getDb } from "@/lib/db";
import { withinLoginLimit } from "@/lib/rate-limit";
import { clearLoginFailures, countAttempt, currentPromoter, loginBucketFor, signIn } from "@/lib/session";

/**
 * The promoter changing their own password.
 *
 * Separate from app/promoter/actions.ts on purpose: everything in that file is
 * about a show, checks who owns one, and answers in the vocabulary of a card.
 * This is about the account itself and shares none of that.
 *
 * Three properties it has to keep.
 *
 * **The current password is required**, so a session somebody walked away from
 * cannot be turned into permanent access. Without it, an unlocked laptop is the
 * whole account rather than the fortnight the cookie has left on it.
 *
 * **It takes the same time whichever way it goes.** The new password is hashed
 * before the current one is judged, and both derivations always happen, so the
 * form cannot be used as a fast oracle for guessing the password of the account
 * already signed in. That matters here more than it looks: this page is reachable
 * from a session, and a session is exactly what a shared machine leaves behind.
 *
 * **It is the same door as the login form, and is held to the same count.** It
 * takes the current password, so a session left open on a shared machine was an
 * unlimited guessing oracle for it until this went behind the LOGIN_ATTEMPTS
 * limiter and the account's own lockout. A wrong current password here counts
 * against the account exactly as a wrong one at sign-in does, and a locked
 * account answers the same as a wrong password.
 *
 * **It bumps the session version**, which is the revocation. Every other cookie
 * naming this promoter is a generation behind from the next request onward, and
 * the browser doing the changing is handed a fresh one so it stays signed in —
 * a password change that logs you out of the page you are standing on reads as
 * a failure.
 */
export async function changePassword(
  _state: ActionResult | null,
  form: FormData,
): Promise<ActionResult> {
  return attempt(
    { event: "changePassword", route: "/promoter/account" },
    ACCOUNT_COPY.notChanged,
    async () => {
      const promoter = await currentPromoter();
      if (!promoter) return refuse(ACTION_ERRORS.signedOut);
      const h = await headers();
      if (!(await withinLoginLimit(h))) return refuse(ACCOUNT_COPY.tooMany);

      const current = String(form.get("current") ?? "");
      const next = String(form.get("next") ?? "");
      const confirm = String(form.get("confirm") ?? "");

      if (!current || !next) return refuse(ACCOUNT_COPY.needBoth);
      if (!passwordLongEnough(next)) return refuse(ACCOUNT_COPY.tooShort);
      // Asked twice because there is no email here: a typo in the only copy of a
      // new password costs a phone call to an operator and a reset link.
      if (next !== confirm) return refuse(ACCOUNT_COPY.mismatch);

      // Both derivations run whatever the answer turns out to be. A promoter row
      // with no hash on it — which only an operator can create — verifies
      // against the decoy for the same reason the login does.
      const db = await getDb();
      // Counted before it is checked, in one statement, for the reason the
      // login form does it that way (lib/session.ts).
      const allowed = await countAttempt(db, promoter.id, await loginBucketFor(h), Date.now());
      const [matches, passwordHash] = await Promise.all([
        verifyPassword(current, (allowed && promoter.passwordHash) || ABSENT_PROMOTER_HASH),
        hashPassword(next),
      ]);
      if (!allowed || !matches) return refuse(ACCOUNT_COPY.currentNotRecognised);

      const sessionVersion = promoter.sessionVersion + 1;
      await db
        .update(schema.promoters)
        .set({ passwordHash, sessionVersion })
        .where(eq(schema.promoters.id, promoter.id));
      // Every count against the account goes too: guesses at the old password
      // say nothing about the new one.
      await clearLoginFailures(db, promoter.id);

      await signIn(promoter.id, sessionVersion);
      return done({ message: ACCOUNT_COPY.changed });
    },
  );
}

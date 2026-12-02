import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import {
  addBout,
  createEvent,
  removeBout,
  setBoutOff,
  setPublished,
  updateBout,
  updateEvent,
  updateFighter,
} from "@/app/promoter/actions";
import { addSponsor } from "@/app/promoter/sponsor-actions";
import {
  markInviteSent,
  regenerateInvite,
  revokeInvite,
} from "@/app/promoter/invite-actions";
import { requestRender } from "@/app/promoter/render-actions";
import { login, logout } from "@/app/promoter/login/actions";
import type { ActionResult } from "@/lib/action-result";
import { hashPassword } from "@/lib/auth";
import { ACTION_ERRORS } from "@/lib/copy";
import { renderJobId } from "@/lib/renders";
import { currentPromoter } from "@/lib/session";
import { plantPromoters, plantShow, type PlantedShow } from "./fixtures";
import { cookiesCleared } from "./request";
import { redirectedTo } from "./next-navigation";
import { signInAs, testDatabase } from "./harness";

/**
 * The ownership boundary, from the outside.
 *
 * Every one of these is a server action: an endpoint anybody can post to with a
 * slug of their choosing. The slug is another promoter's show name and therefore
 * guessable, so what has to hold for all of them at once is that a promoter
 * signed in to their own account gets the same answer for somebody else's show
 * as for a show that does not exist, and that nothing on it moves.
 *
 * Table-driven on purpose. The rule is one function now — `loadOwnedCard` — but
 * the thing that has actually gone wrong here before is an action added later
 * that forgot to ask, and a list every action has to be in is what catches that.
 */

const platform = testDatabase();

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

/** Cage County holds the show. Budo is signed in and is not entitled to it. */
async function twoPromoters() {
  const db = platform().db;
  await plantPromoters(db, [
    { id: "pr_cage", name: "Cage County" },
    { id: "pr_budo", name: "Budo" },
  ]);
  const show = await plantShow(db, {
    promoterId: "pr_cage",
    slug: "cage-county-12",
    published: false,
    bouts: 3,
  });
  return { db, show };
}

/** Everything about a show that an action could move. */
async function snapshot(eventId: string): Promise<string> {
  const db = platform().db;
  const [events, bouts, invites, sponsors, jobs] = await db.batch([
    db.select().from(schema.events).where(eq(schema.events.id, eventId)),
    db.select().from(schema.bouts).where(eq(schema.bouts.eventId, eventId)),
    db.select().from(schema.invites).where(eq(schema.invites.eventId, eventId)),
    db.select().from(schema.sponsors),
    db.select().from(schema.renderJobs).where(eq(schema.renderJobs.eventId, eventId)),
  ]);
  const fighters = await db.select().from(schema.fighters);
  return JSON.stringify({ events, bouts, invites, sponsors, jobs, fighters });
}

const actions: { name: string; run: (show: PlantedShow) => Promise<ActionResult> }[] = [
  { name: "updateEvent", run: (show) => updateEvent(show.slug, form({ name: "Renamed" })) },
  { name: "setPublished", run: (show) => setPublished(show.slug, true) },
  {
    name: "addBout",
    run: (show) => addBout(show.slug, form({ redName: "Owen Pryce", blueName: "Dre Osei" })),
  },
  { name: "updateBout", run: (show) => updateBout(show.slug, 1, form({ rounds: "5" })) },
  { name: "setBoutOff", run: (show) => setBoutOff(show.slug, 1, true, "Weight") },
  { name: "removeBout", run: (show) => removeBout(show.slug, 1) },
  {
    name: "updateFighter",
    run: (show) => updateFighter(show.slug, show.fighterIds[0], form({ name: "Someone Else" })),
  },
  { name: "addSponsor", run: (show) => addSponsor(show.slug, form({ name: "Mouthguards.pro" })) },
  { name: "markInviteSent", run: (show) => markInviteSent(show.slug, show.fighterIds[0]) },
  { name: "regenerateInvite", run: (show) => regenerateInvite(show.slug, show.fighterIds[0]) },
  { name: "revokeInvite", run: (show) => revokeInvite(show.slug, show.fighterIds[0]) },
];

describe.each(actions)("$name", ({ run }) => {
  it("answers another promoter the way it answers a show that is not there", async () => {
    const { show } = await twoPromoters();
    await signInAs("pr_budo");
    const before = await snapshot(show.eventId);

    expect(await run(show)).toEqual({ ok: false, error: ACTION_ERRORS.noSuchShow });
    expect(await snapshot(show.eventId)).toBe(before);
  });

  it("tells a promoter whose session has run out, rather than reading as a crash", async () => {
    const { show } = await twoPromoters();
    const before = await snapshot(show.eventId);

    expect(await run(show)).toEqual({ ok: false, error: ACTION_ERRORS.signedOut });
    expect(await snapshot(show.eventId)).toBe(before);
  });

  it("goes through for the promoter who owns the show", async () => {
    const { show } = await twoPromoters();
    await signInAs("pr_cage");

    expect(await run(show)).toMatchObject({ ok: true });
  });
});

describe("requestRender", () => {
  it("refuses another promoter's card", async () => {
    const { show } = await twoPromoters();
    await signInAs("pr_budo");

    // The same sentence, and the same value rather than a throw, as every other
    // action here: the button that runs this greys out and comes back, so a
    // refusal it could not render was a refusal nobody saw.
    expect(await requestRender(show.slug, "all")).toEqual({
      ok: false,
      error: ACTION_ERRORS.noSuchShow,
    });
    expect(await platform().db.select().from(schema.renderJobs)).toEqual([]);
  });

  it("tells a promoter whose session has run out, rather than reading as a crash", async () => {
    const { show } = await twoPromoters();

    expect(await requestRender(show.slug, "all")).toEqual({
      ok: false,
      error: ACTION_ERRORS.signedOut,
    });
    expect(await platform().db.select().from(schema.renderJobs)).toEqual([]);
  });

  it("queues the card for the promoter who owns it", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");

    await requestRender(show.slug, "all");

    // Three bouts, two compositions each.
    expect(await db.select().from(schema.renderJobs)).toHaveLength(6);
  });
});

describe("what the owning promoter's actions actually do", () => {
  it("renames the show and leaves the fields the form did not carry", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");

    await updateEvent(show.slug, form({ name: "Cage County 12: Redemption", venue: "" }));

    const [event] = await db.select().from(schema.events).where(eq(schema.events.id, show.eventId));
    expect(event.name).toBe("Cage County 12: Redemption");
    expect(event.venue).toBe("Town Hall");
  });

  it("keeps the show's look for its confirmed clips, and keeps it when the form does not say", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");
    const style = async () =>
      (await db.select().from(schema.events).where(eq(schema.events.id, show.eventId)))[0]
        .confirmedStyle;

    expect(await style()).toBe("poster");
    await updateEvent(show.slug, form({ confirmedStyle: "broadcast" }));
    expect(await style()).toBe("broadcast");
    // A form that never showed the choice cannot reset it.
    await updateEvent(show.slug, form({ name: "Renamed" }));
    expect(await style()).toBe("broadcast");
    // Anything posted that is not one of the three is the default, not stored.
    await updateEvent(show.slug, form({ confirmedStyle: "<script>" }));
    expect(await style()).toBe("poster");
  });

  it("puts a new bout on top of the running order, with both corners and both links", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");

    await addBout(show.slug, form({ redName: "Owen Pryce", blueName: "Dre Osei" }));

    const bouts = await db
      .select()
      .from(schema.bouts)
      .where(eq(schema.bouts.eventId, show.eventId))
      .orderBy(schema.bouts.number);
    expect(bouts.map((bout) => bout.number)).toEqual([1, 2, 3, 4]);
    expect(bouts[3].redId).toBe("owen-pryce");

    const invites = await db
      .select()
      .from(schema.invites)
      .where(eq(schema.invites.eventId, show.eventId));
    expect(invites).toHaveLength(8);
    // Sealed, never in the clear, whichever door issued it.
    expect(invites.every((invite) => invite.token === null && invite.tokenDigest)).toBe(true);
  });

  it("closes the gap in the running order while the show is a draft", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");

    await removeBout(show.slug, 2);

    const bouts = await db
      .select()
      .from(schema.bouts)
      .where(eq(schema.bouts.eventId, show.eventId))
      .orderBy(schema.bouts.number);
    expect(bouts.map((bout) => bout.number)).toEqual([1, 2]);
  });

  it("pulls the link of a corner it leaves on no other bout", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");
    const [red, blue] = show.fighterIds;

    await removeBout(show.slug, 1);

    const invites = await db
      .select()
      .from(schema.invites)
      .where(eq(schema.invites.eventId, show.eventId));
    const revoked = invites.filter((invite) => invite.revokedAt !== null);
    expect(revoked.map((invite) => invite.fighterId).sort()).toEqual([red, blue].sort());
    // The rows are still there: a revoked invite records that the fighter was
    // asked, and the removal has to be visible afterwards.
    expect(invites).toHaveLength(6);
  });

  it("leaves the profile itself alone, because a bout removed in error is a click", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");
    const red = show.fighterIds[0];
    await db
      .update(schema.fighters)
      .set({ recordW: 4, recordL: 1, recordD: 0, hometown: "Falkirk" })
      .where(eq(schema.fighters.id, red));

    await removeBout(show.slug, 1);

    const [fighter] = await db.select().from(schema.fighters).where(eq(schema.fighters.id, red));
    // Clearing this is `npm run retention` and the fighter's own control, never
    // a promoter's mis-click. See section 6g.
    expect(fighter).toMatchObject({ recordW: 4, hometown: "Falkirk" });
  });

  it("leaves a fighter still on another bout of the same show their link", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");
    const red = show.fighterIds[0];
    // The same person matched twice on one card, which happens on a smoker.
    await db
      .update(schema.bouts)
      .set({ redId: red })
      .where(eq(schema.bouts.id, `bo_${show.slug}_3`));

    await removeBout(show.slug, 1);

    const invites = await db
      .select()
      .from(schema.invites)
      .where(eq(schema.invites.eventId, show.eventId));
    expect(invites.find((invite) => invite.fighterId === red)?.revokedAt).toBeNull();
    // Their opponent has nothing left on the card, so theirs goes.
    expect(invites.find((invite) => invite.fighterId === show.fighterIds[1])?.revokedAt).not.toBeNull();
  });

  it("does not ask for a video for the bout that has gone", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");
    await requestRender(show.slug, "all");

    await removeBout(show.slug, 3);

    const jobs = await db
      .select()
      .from(schema.renderJobs)
      .where(eq(schema.renderJobs.eventId, show.eventId));
    // Two rows a bout, because a bout is the tale of the tape and the promo.
    expect([...new Set(jobs.map((job) => job.boutNumber))].sort()).toEqual([1, 2]);
  });

  /**
   * The renumber used to move a bout's render rows to their new number and leave
   * their ids naming the old one. The next bout added at that number wanted the
   * same id, the insert failed on the primary key — not on the (event, bout,
   * template) key its ON CONFLICT names — and every render request in the batch
   * rolled back with it.
   */
  it("can add a bout after one was taken out of a draft, and queue its videos", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");
    await requestRender(show.slug, "all");

    await removeBout(show.slug, 2);
    await addBout(show.slug, form({ redName: "Owen Pryce", blueName: "Dre Osei" }));

    const jobs = await db
      .select()
      .from(schema.renderJobs)
      .where(eq(schema.renderJobs.eventId, show.eventId));
    expect(jobs).toHaveLength(6);
    for (const job of jobs) {
      expect(job.id).toBe(renderJobId(show.eventId, job.boutNumber, job.template as "tape"));
    }
    expect(jobs.filter((job) => job.boutNumber === 3).map((job) => job.status)).toEqual([
      "queued",
      "queued",
    ]);
  });

  it("skips the number instead once spectators are reading the card", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");
    await setPublished(show.slug, true);

    await removeBout(show.slug, 2);

    const bouts = await db
      .select()
      .from(schema.bouts)
      .where(eq(schema.bouts.eventId, show.eventId))
      .orderBy(schema.bouts.number);
    expect(bouts.map((bout) => bout.number)).toEqual([1, 3]);
  });

  it("refuses a sponsor from another promoter's book on a bout", async () => {
    const { db, show } = await twoPromoters();
    // A sponsor id is not a secret and the programme sets a sponsor's name in
    // its own typography, so an id typed into the form would have published one
    // promoter's client on another's card.
    await db.insert(schema.sponsors).values({
      id: "sp_budo",
      promoterId: "pr_budo",
      name: "Somebody else's client",
      createdAt: Date.now(),
    });

    await signInAs("pr_cage");
    expect(await updateBout(show.slug, 1, form({ sponsorId: "sp_budo" }))).toEqual({
      ok: false,
      error: ACTION_ERRORS.noSuchSponsor,
    });
  });
});

describe("addSponsor", () => {
  /**
   * A sponsor and its placement on the strip are one thing a promoter asked
   * for. As two statements, a placement that would not write left a sponsor in
   * the book that they had ticked onto the card and that was not on it, with
   * the tick already cleared — the same half-write as bug 24.
   */
  it("puts the sponsor and its place on the strip in together", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");

    expect(
      await addSponsor(show.slug, form({ name: "Mouthguards.pro", showSponsor: "on" })),
    ).toMatchObject({ ok: true });

    const [sponsor] = await db.select().from(schema.sponsors);
    const placements = await db.select().from(schema.eventSponsors);
    expect(placements).toEqual([
      { eventId: show.eventId, sponsorId: sponsor.id, position: 0 },
    ]);
  });

  it("leaves a sponsor off the strip where the tick was not on", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");

    await addSponsor(show.slug, form({ name: "FightIQ.win" }));

    expect(await db.select().from(schema.sponsors)).toHaveLength(1);
    expect(await db.select().from(schema.eventSponsors)).toEqual([]);
  });

  it("puts the second one after the first rather than on top of it", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");

    await addSponsor(show.slug, form({ name: "Mouthguards.pro", showSponsor: "on" }));
    await addSponsor(show.slug, form({ name: "FightIQ.win", showSponsor: "on" }));

    const placements = await db.select().from(schema.eventSponsors);
    expect(placements.map((row) => row.position).sort()).toEqual([0, 1]);
  });
  /** The link is an href on every public programme. */
  it("takes only a web address for the link, and refuses a script", async () => {
    const { db, show } = await twoPromoters();
    await signInAs("pr_cage");

    expect(
      await addSponsor(show.slug, form({ name: "Mouthguards.pro", url: "javascript:alert(document.cookie)" })),
    ).toEqual({ ok: false, error: ACTION_ERRORS.sponsorUrlNotWeb });
    expect(await db.select().from(schema.sponsors)).toEqual([]);

    await addSponsor(show.slug, form({ name: "Mouthguards.pro", url: "mouthguards.pro" }));
    const [sponsor] = await db.select().from(schema.sponsors);
    expect(sponsor.url).toBe("https://mouthguards.pro/");
  });
});

describe("createEvent", () => {
  it("refuses a caller with no session before it writes anything", async () => {
    await twoPromoters();

    expect(await createEvent(null, form({ name: "Budo 79", date: "2026-12-05" }))).toEqual({
      ok: false,
      error: ACTION_ERRORS.signedOut,
    });
    expect(await platform().db.select().from(schema.events)).toHaveLength(1);
  });

  it("creates a show nobody can read yet, and goes to it", async () => {
    const { db } = await twoPromoters();
    await signInAs("pr_budo");

    const went = await redirectedTo(() =>
      createEvent(null, form({ name: "Budo 79", date: "2026-12-05" })),
    );

    expect(went).toBe("/promoter/e/budo-79");
    const [event] = await db.select().from(schema.events).where(eq(schema.events.slug, "budo-79"));
    expect(event.promoterId).toBe("pr_budo");
    expect(event.published).toBe(false);
  });

  it("refuses a date that has the shape of one and does not exist", async () => {
    await twoPromoters();
    await signInAs("pr_budo");

    expect(await createEvent(null, form({ name: "Budo 80", date: "2026-02-31" }))).toEqual({
      ok: false,
      error: ACTION_ERRORS.showNeedsNameAndDate,
    });
  });

  it("refuses a name with no address in it", async () => {
    await twoPromoters();
    await signInAs("pr_budo");

    expect(await createEvent(null, form({ name: "!!!", date: "2026-12-05" }))).toEqual({
      ok: false,
      error: ACTION_ERRORS.showNameNeedsCharacters,
    });
  });

  it("suffixes the address rather than saying whose show is already at it", async () => {
    const { db } = await twoPromoters();
    await signInAs("pr_budo");

    // Cage County's show is at cage-county-12 and Budo cannot see it. Refusing
    // here would tell them it exists, which is the one fact every other answer
    // on this path is written to withhold.
    const went = await redirectedTo(() =>
      createEvent(null, form({ name: "Cage County 12", date: "2026-12-05" })),
    );

    expect(went).toBe("/promoter/e/cage-county-12-2");
    const [event] = await db
      .select()
      .from(schema.events)
      .where(eq(schema.events.slug, "cage-county-12-2"));
    expect(event.promoterId).toBe("pr_budo");
    expect(event.name).toBe("Cage County 12");
  });

  it("says so where the promoter already has a show at that address", async () => {
    await twoPromoters();
    await signInAs("pr_cage");

    expect(await createEvent(null, form({ name: "cage county 12", date: "2026-12-05" }))).toEqual({
      ok: false,
      error: ACTION_ERRORS.addressTaken,
    });
  });

  it("says so for a suffixed address of their own too, rather than making a third", async () => {
    await twoPromoters();
    await signInAs("pr_budo");
    // Budo's first "Cage County 12" landed at -2 because Cage County holds the
    // plain one. Typing the same name again is the same show twice, and they
    // can see the one they already have.
    await redirectedTo(() =>
      createEvent(null, form({ name: "Cage County 12", date: "2026-12-05" })),
    );

    expect(await createEvent(null, form({ name: "Cage County 12", date: "2027-01-09" }))).toEqual({
      ok: false,
      error: ACTION_ERRORS.addressTaken,
    });
  });

  /**
   * The address is worked out and then written, and the row it was worked out
   * against can arrive in between. The unique index on `events.slug` catches
   * that, and it used to surface as "the show could not be created" — a generic
   * fault, for a name that is either available one suffix along or is the
   * promoter's own show twice.
   *
   * Two creates in flight at once is exactly that window: both ask for the
   * address before either has written a row.
   */
  it("answers the loser of a race with the refusal, not with a fault", async () => {
    const { db } = await twoPromoters();
    await signInAs("pr_budo");

    const create = async (): Promise<string | ActionResult> => {
      let result: ActionResult = { ok: true };
      const went = await redirectedTo(async () => {
        result = await createEvent(null, form({ name: "Budo 79", date: "2026-12-05" }));
      });
      return went ?? result;
    };

    const outcomes = await Promise.all([create(), create()]);

    // One of the two went to the show, and the other was told it already has one
    // at that address rather than that the software fell over.
    expect(outcomes).toContain("/promoter/e/budo-79");
    expect(outcomes).toContainEqual({ ok: false, error: ACTION_ERRORS.addressTaken });

    // And exactly one row, at the address the winner was sent to: the loser
    // must not have been handed budo-79-2, which would be one show typed twice
    // under two addresses.
    const events = await db.select().from(schema.events).where(eq(schema.events.promoterId, "pr_budo"));
    expect(events.map((event) => event.slug)).toEqual(["budo-79"]);
  });

  it("still takes a differently named show that starts the same way", async () => {
    await twoPromoters();
    await signInAs("pr_cage");

    const went = await redirectedTo(() =>
      createEvent(null, form({ name: "Cage County 12 Rematch", date: "2027-01-09" })),
    );

    expect(went).toBe("/promoter/e/cage-county-12-rematch");
  });
});

/**
 * Where a sign-in is allowed to send somebody.
 *
 * `?next=` is carried on every link into the promoter's area, so it is the one
 * value on this form a stranger gets to choose, and a login page that will
 * forward to another host is how a convincing phishing link is built: the
 * address bar says eventiq.win right up until the password has been typed.
 *
 * The backslash is the case worth having a test for. It is not a slash, so the
 * obvious check lets it through, and then the browser resolves it as one — the
 * URL standard says a backslash is a slash for http and https — which makes
 * `/\evil.com` another origin by the time anything can look at it.
 */
describe("where signing in sends a promoter", () => {
  async function signInWith(next: string): Promise<string | null> {
    const db = platform().db;
    await plantPromoters(db, [{ id: "pr_cage", name: "Cage County" }]);
    await db
      .update(schema.promoters)
      .set({ passwordHash: await hashPassword(PASSWORD) })
      .where(eq(schema.promoters.id, "pr_cage"));

    return redirectedTo(() => login(null, form({ slug: "pr_cage", password: PASSWORD, next })));
  }

  const PASSWORD = "a-long-enough-password";

  it("goes where the link asked, when the link asked for somewhere here", async () => {
    expect(await signInWith("/promoter/e/cage-county-12/card")).toBe(
      "/promoter/e/cage-county-12/card",
    );
  });

  it.each([
    ["//evil.example", "protocol-relative"],
    ["/\\evil.example", "a backslash the browser reads as a slash"],
    ["/\\/evil.example", "both"],
    ["https://evil.example", "another origin outright"],
    ["javascript:alert(1)", "a scheme that is not a page at all"],
    ["/promoter\\@evil.example", "an authority hidden behind an at sign"],
  ])("refuses %s (%s) and goes to the promoter's own index", async (next) => {
    expect(await signInWith(next)).toBe("/promoter");
  });
});

/**
 * Signing out, from the outside.
 *
 * The first of these is what anybody would write and it passed throughout bug 44,
 * because a jar in a test forgets a cookie whenever it is asked to. A browser
 * does not: it matches the header expiring a cookie against the one it holds, and
 * under a `__Host-` name it refuses the header outright unless it is Secure and at
 * the root. So the second is the one that would have caught it — the promoter
 * stayed signed in on staging while every local run of this suite and of the
 * walkthrough said sign-out worked.
 */
describe("signing out", () => {
  it("leaves the caller holding nothing the gate accepts", async () => {
    await twoPromoters();
    await signInAs("pr_cage");
    expect(await currentPromoter()).not.toBeNull();

    expect(await redirectedTo(() => logout())).toBe("/");

    expect(await currentPromoter()).toBeNull();
  });

  it("expires the __Host- name with the attributes that name demands", async () => {
    await twoPromoters();
    await signInAs("pr_cage");
    await redirectedTo(() => logout());

    const prefixed = cookiesCleared().filter((cookie) => cookie.name.startsWith("__Host-"));
    expect(prefixed.length).toBeGreaterThan(0);
    for (const cookie of prefixed) {
      expect(cookie.secure).toBe(true);
      expect(cookie.path).toBe("/");
      // The third thing the prefix requires, and the one that is an absence.
      expect(cookie.domain).toBeUndefined();
    }
  });

  it("clears the plain name too, so neither side of the https line lingers", async () => {
    await twoPromoters();
    await signInAs("pr_cage");
    await redirectedTo(() => logout());

    expect(cookiesCleared().map((cookie) => cookie.name)).toContain("eventiq_session");
  });
});

describe("the numbers on a bout", () => {
  async function ownShow() {
    const db = platform().db;
    await plantPromoters(db, [{ id: "pr_cage", name: "Cage County" }]);
    const show = await plantShow(db, { promoterId: "pr_cage", slug: "cage-county-12", published: false });
    await signInAs("pr_cage");
    return { db, show };
  }

  async function bout(eventId: string, number: number) {
    const [row] = await platform()
      .db.select()
      .from(schema.bouts)
      .where(eq(schema.bouts.eventId, eventId));
    return number === row.number ? row : undefined;
  }

  it("takes a decimal comma rather than treating it as nothing", async () => {
    const { show } = await ownShow();
    expect(await updateBout(show.slug, 1, form({ weightKg: "70,5", rounds: "5" }))).toEqual({ ok: true });
    expect((await bout(show.eventId, 1))?.weightKg).toBe(70.5);
  });

  it("refuses a weight it cannot read and leaves the bout as it was", async () => {
    const { show } = await ownShow();
    expect(await updateBout(show.slug, 1, form({ weightKg: "seventy" }))).toEqual({
      ok: false,
      error: ACTION_ERRORS.boutWeightUnreadable,
    });
    expect((await bout(show.eventId, 1))?.weightKg).toBe(70);
  });

  it("refuses thirty rounds on an edit or a new bout", async () => {
    const { show } = await ownShow();
    expect(await updateBout(show.slug, 1, form({ rounds: "30" }))).toEqual({
      ok: false,
      error: ACTION_ERRORS.boutRoundsUnreadable,
    });
    expect(
      await addBout(show.slug, form({ redName: "Owen Pryce", blueName: "Dre Osei", roundMinutes: "60" })),
    ).toEqual({ ok: false, error: ACTION_ERRORS.boutMinutesUnreadable });
    expect((await bout(show.eventId, 1))?.rounds).toBe(3);
  });
});

describe("a fighter taken off the card", () => {
  it("can no longer be edited from it, though their invite row is still there", async () => {
    const db = platform().db;
    await plantPromoters(db, [{ id: "pr_cage", name: "Cage County" }]);
    const show = await plantShow(db, {
      promoterId: "pr_cage",
      slug: "cage-county-12",
      published: false,
      bouts: 2,
    });
    await signInAs("pr_cage");
    const gone = show.fighterIds[0];
    expect((await removeBout(show.slug, 1)).ok).toBe(true);

    expect(await updateFighter(show.slug, gone, form({ name: "Someone Else" }))).toEqual({
      ok: false,
      error: ACTION_ERRORS.notOnThisCard,
    });
    const [row] = await db.select().from(schema.fighters).where(eq(schema.fighters.id, gone));
    expect(row.name).toBe(gone);
  });
});

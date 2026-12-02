import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  ne,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import * as schema from "@/db/schema";
import { newId } from "@/lib/auth";
import { inviteSecret, type Db } from "@/lib/db";
import type { Card } from "@/lib/card";
import {
  digestToken,
  inviteLive,
  isSentChannel,
  newInviteToken,
  openToken,
} from "@/lib/invite-token";
import {
  CONFIRMED_TEMPLATE,
  TAPE_TEMPLATE,
  confirmedStyleOf,
  hasConfirmed,
  isPublishedTemplate,
  renderUrl,
  sponsorMark,
  type ConfirmedStyle,
  type Renders,
} from "@/lib/renders";
import { cutoutIssuesFrom, cutoutQualityFrom } from "@/lib/photo-quality";
import { nextFreeSlug, sameAddress, slugify } from "@/lib/slug";
import { webUrl } from "@/lib/web-url";
import type { ShowListing } from "@/lib/shows";
import type {
  AnalyticsKind,
  Billing,
  Bout,
  Corner,
  Discipline,
  FightEvent,
  Fighter,
  Invite,
  Sponsor,
  Stance,
} from "@/lib/types";

/**
 * The seam between rows and the shapes the rest of the app understands.
 *
 * Nothing outside this file knows what the tables look like, and nothing inside
 * it knows what the pages look like. That is what lets lib/tape.ts stay a pure
 * function of Fighter and Bout, which is what lets it keep its tests.
 *
 * The mapping is deliberately strict about absence. A null column becomes an
 * absent field, never a zero and never an empty string, because every surface in
 * this product treats "they did not say" differently from "they said none".
 */

type FighterRow = typeof schema.fighters.$inferSelect;
type BoutRow = typeof schema.bouts.$inferSelect;
type SponsorRow = typeof schema.sponsors.$inferSelect;
type EventRow = typeof schema.events.$inferSelect;
type PromoterRow = typeof schema.promoters.$inferSelect;
type InviteRow = typeof schema.invites.$inferSelect;

function optional<T>(value: T | null | undefined): T | undefined {
  return value ?? undefined;
}

/**
 * The one column here holding JSON, read for every fighter on every card.
 *
 * We wrote it, so it should always parse — but this runs six rows before
 * anything renders, so a value that does not costs the whole show its programme,
 * its dashboard and its renders rather than costing one fighter their tags. A
 * column that cannot be read is treated as a column nobody filled in, which is a
 * state every surface downstream already handles.
 */
function toStyleTags(value: string | null): string[] | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    const tags = Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : [];
    return tags.length ? tags : undefined;
  } catch {
    return undefined;
  }
}

export function toFighter(row: FighterRow, sponsorIds: string[]): Fighter {
  return {
    id: row.id,
    name: row.name,
    gym: row.gym,
    nickname: optional(row.nickname),
    hometown: optional(row.hometown),
    age: optional(row.age),
    heightCm: optional(row.heightCm),
    reachCm: optional(row.reachCm),
    stance: optional(row.stance) as Stance | undefined,
    photo: optional(row.photo),
    cutout: optional(row.cutout),
    cutoutQuality: cutoutQualityFrom(row.cutoutQuality),
    cutoutIssues: cutoutIssuesFrom(row.cutoutIssues),
    stylised: optional(row.stylised),
    tidied: optional(row.tidied),
    instagram: optional(row.instagram),
    // All three or none. A partly stored record would be a bug upstream, and
    // reading it as 0 would turn a fighter with fights into a debutant.
    record:
      row.recordW !== null && row.recordL !== null && row.recordD !== null
        ? { w: row.recordW, l: row.recordL, d: row.recordD }
        : undefined,
    finishes:
      row.finishKo !== null && row.finishSub !== null
        ? { ko: row.finishKo, sub: row.finishSub }
        : undefined,
    walkoutSong: row.walkoutTitle
      ? { title: row.walkoutTitle, artist: row.walkoutArtist ?? "Unknown" }
      : undefined,
    bio: optional(row.bio),
    styleTags: toStyleTags(row.styleTags),
    sponsorIds: sponsorIds.length ? sponsorIds : undefined,
  };
}

function toSponsor(row: SponsorRow): Sponsor {
  return {
    id: row.id,
    name: row.name,
    qualifier: optional(row.qualifier),
    // The promoter's own upload where there is one, the curated artwork
    // otherwise. Resolved here so the strip, the lockup and the tape all get the
    // same answer from the one place that reads the columns.
    mark: sponsorMark(row),
    // Checked again on the way out, so a row written before the check on the
    // way in cannot put a javascript: link on a programme.
    url: webUrl(row.url) ?? undefined,
  };
}

function toBout(row: BoutRow): Bout {
  return {
    number: row.number,
    discipline: row.discipline as Discipline,
    weightKg: row.weightKg,
    classLabel: optional(row.classLabel),
    titleLabel: optional(row.titleLabel),
    womens: row.womens || undefined,
    rounds: row.rounds,
    roundMinutes: row.roundMinutes,
    billing: optional(row.billing) as Billing | undefined,
    redId: row.redId,
    blueId: row.blueId,
    sponsorId: optional(row.sponsorId),
    cancelled: row.cancelled || undefined,
    cancelledNote: optional(row.cancelledNote),
  };
}

function toEvent(
  row: EventRow,
  promoter: PromoterRow,
  bouts: Bout[],
  showSponsorIds: string[],
): FightEvent {
  return {
    slug: row.slug,
    name: row.name,
    tagline: optional(row.tagline),
    date: row.date,
    doorsTime: row.doorsTime,
    firstBellTime: row.firstBellTime,
    venue: row.venue,
    city: row.city,
    sanctioning: optional(row.sanctioning),
    promoter: {
      name: promoter.name,
      mark: optional(promoter.mark),
      instagram: optional(promoter.instagram),
    },
    backdrop: optional(row.backdrop),
    showSponsorIds,
    bouts,
  };
}

/**
 * The token is passed in rather than read off the row, because getting it back
 * out of the row is an async decryption and this mapping is not. The caller that
 * has the key does that once for the whole card; everything else gets an invite
 * with no token on it, which is all any other surface needs.
 */
export function toInvite(row: InviteRow, token?: string): Invite {
  return {
    fighterId: row.fighterId,
    token,
    sentAt: optional(row.sentAt),
    sentChannel: isSentChannel(row.sentChannel) ? row.sentChannel : undefined,
    videoSentAt: optional(row.videoSentAt),
    lastOpenedAt: optional(row.lastOpenedAt),
    submittedAt: optional(row.submittedAt),
    expiresAt: optional(row.expiresAt),
    revokedAt: optional(row.revokedAt),
    withdrawnAt: optional(row.withdrawnAt),
  };
}

// ------------------------------------------------------------------- reads

export type LoadedCard = Card & {
  eventId: string;
  promoterId: string;
  published: boolean;
  /**
   * When each fighter's row was last written, by fighter id.
   *
   * Not part of `Fighter`, because nothing a page draws depends on it. It is
   * here because the render fingerprint does — carrying it on the card is what
   * lets the dashboard work out which videos are stale from the card it has
   * already loaded rather than by loading the same rows a second time.
   */
  fighterUpdatedAt: Record<string, number>;
  /**
   * The look this show's confirmed clips are made in. A setting rather than
   * something drawn, so it is here beside `published` and not on the event the
   * programme renders.
   */
  confirmedStyle: ConfirmedStyle;
};

/**
 * Everything one show needs, in two round trips.
 *
 * Two rather than six, and still a fixed number regardless of how many bouts are
 * on the card. D1 charges per row read and a fifteen-bout card touches thirty
 * fighters, so the difference between this and the obvious loop is the
 * difference between a page that is cheap and one that is not — and the
 * difference between six statements and two batches is six edge-to-database
 * waits against two, which is what the promoter's dashboard was spending.
 *
 * It cannot be one batch. Everything in the second batch is keyed on the show's
 * id or on the fighters its running order names, and neither is known until the
 * first batch has answered.
 */
export function loadCard(db: Db, slug: string): Promise<LoadedCard | null> {
  return cardWhere(db, eq(schema.events.slug, slug));
}

/**
 * The same card, addressed by row id rather than by slug.
 *
 * The queue and the dashboard both hold an event id and no slug, and a card
 * loaded twice through two code paths is two code paths that can disagree about
 * what a bout is made of.
 */
export function loadCardById(db: Db, eventId: string): Promise<LoadedCard | null> {
  return cardWhere(db, eq(schema.events.id, eventId));
}

async function cardWhere(db: Db, where: SQL): Promise<LoadedCard | null> {
  // The bouts are fetched beside the event rather than after it, by joining on
  // the same condition, because the fighter ids they carry are what the second
  // batch is keyed on.
  const [eventRows, boutRows] = await db.batch([
    db.select().from(schema.events).where(where).limit(1),
    db
      .select({ bout: schema.bouts })
      .from(schema.bouts)
      .innerJoin(schema.events, eq(schema.events.id, schema.bouts.eventId))
      .where(where)
      .orderBy(schema.bouts.number),
  ]);

  const eventRow = eventRows[0];
  if (!eventRow) return null;

  const bouts = boutRows.map((row) => row.bout);

  // The card's fighters, through the bouts rather than as a list of ids. D1
  // binds at most a hundred parameters to a statement, and an IN list of every
  // corner on the card is two a bout, so a fifty-bout card was refused outright
  // and the programme, the dashboard and the render queue all fell over with it.
  // Two subqueries bind the event id twice, whatever the size of the card.
  const onCard = (column: typeof schema.bouts.redId | typeof schema.bouts.blueId) =>
    db.select({ id: column }).from(schema.bouts).where(eq(schema.bouts.eventId, eventRow.id));

  const [promoterRows, eventSponsorRows, sponsorRows, fighterRows, fighterSponsorRows] =
    await db.batch([
      db
        .select()
        .from(schema.promoters)
        .where(eq(schema.promoters.id, eventRow.promoterId))
        .limit(1),
      db
        .select()
        .from(schema.eventSponsors)
        .where(eq(schema.eventSponsors.eventId, eventRow.id))
        .orderBy(schema.eventSponsors.position),
      // Every sponsor this promoter has, so bout sponsors, show sponsors and
      // fighter sponsors all resolve from one map. A promoter's book is a few
      // dozen rows.
      db.select().from(schema.sponsors).where(eq(schema.sponsors.promoterId, eventRow.promoterId)),
      db
        .select()
        .from(schema.fighters)
        .where(
          or(
            inArray(schema.fighters.id, onCard(schema.bouts.redId)),
            inArray(schema.fighters.id, onCard(schema.bouts.blueId)),
          ),
        ),
      db
        .select()
        .from(schema.fighterSponsors)
        .where(
          or(
            inArray(schema.fighterSponsors.fighterId, onCard(schema.bouts.redId)),
            inArray(schema.fighterSponsors.fighterId, onCard(schema.bouts.blueId)),
          ),
        )
        .orderBy(schema.fighterSponsors.position),
    ]);

  const promoterRow = promoterRows[0];
  if (!promoterRow) return null;

  const sponsorsByFighter = new Map<string, string[]>();
  for (const link of fighterSponsorRows) {
    const list = sponsorsByFighter.get(link.fighterId) ?? [];
    list.push(link.sponsorId);
    sponsorsByFighter.set(link.fighterId, list);
  }

  const fighters: Record<string, Fighter> = {};
  const fighterUpdatedAt: Record<string, number> = {};
  for (const row of fighterRows) {
    fighters[row.id] = toFighter(row, sponsorsByFighter.get(row.id) ?? []);
    fighterUpdatedAt[row.id] = row.updatedAt;
  }

  const sponsors: Record<string, Sponsor> = {};
  for (const row of sponsorRows) sponsors[row.id] = toSponsor(row);

  return {
    eventId: eventRow.id,
    promoterId: eventRow.promoterId,
    published: eventRow.published,
    confirmedStyle: confirmedStyleOf(eventRow.confirmedStyle),
    fighterUpdatedAt,
    event: toEvent(
      eventRow,
      promoterRow,
      bouts.map(toBout),
      eventSponsorRows.map((link) => link.sponsorId),
    ),
    fighters,
    sponsors,
  };
}

/**
 * The one show the shop window runs on: the pitch page, the sitemap, `/f/demo`
 * and the bare `/qr` route.
 *
 * It used to be "the published show with the furthest-out date", picked across
 * the whole instance. With one promoter that was a fair guess at which card was
 * being sold. With two it is a leak in the ordinary course of business: the
 * second promoter publishes a show dated later than the demo, and EventIQ's own
 * front page, its sitemap and its printable table card all swing onto their
 * event, their venue and their fighters, with nobody having done anything and
 * nothing on the page to say it has happened.
 *
 * So the demo is named rather than inferred, in `SHOWCASE_SLUG`. Unset, unknown
 * or unpublished all mean no showcase, and the pages make their argument without
 * a live card — which is the state a fresh instance is in anyway.
 *
 * **Published only**, rather than the `visibleTo` rule the public routes use.
 * This is a shop window and there is no viewer to ask about: a draft named here
 * must not become a public page by being named.
 */
export async function loadShowcase(
  db: Db,
  slug: string | null | undefined,
): Promise<LoadedCard | null> {
  if (!slug) return null;
  const card = await loadCard(db, slug);
  return card?.published ? card : null;
}

/**
 * Every published show on the instance, for the public list at `/shows`.
 *
 * Published only, and with no viewer anywhere in it. `loadVisibleCard` softens
 * the rule for the promoter who owns a draft because that is their own working
 * copy of one card; a list of what is on has no such reading — a draft on it
 * would be an unannounced show on an address anybody can open, which is the
 * hole section 6c records. So this is the same shape as `loadShowcase` and
 * `fighterAppearances`: the rule is in the where clause and there is nothing to
 * pass it that would change the answer. The gate is `publishedShows` in
 * lib/visibility.ts; nothing under app/ calls this directly.
 *
 * One query for the whole page. The bouts are counted in SQL rather than by
 * loading a card each, because the count is the only thing this page wants from
 * a running order and loading thirty shows would be sixty batches. `count` over
 * the left join counts bout rows, which is what the programme's own heading
 * counts, so the two cannot come to disagree.
 *
 * `events_published_date` is the index it runs on: published is the equality
 * half and the date is the order, which is also the order both halves of the
 * page want — one of them reversed in lib/shows.ts, where the boundary is
 * testable.
 */
export async function loadPublishedShows(db: Db): Promise<ShowListing[]> {
  const rows = await db
    .select({
      slug: schema.events.slug,
      name: schema.events.name,
      date: schema.events.date,
      venue: schema.events.venue,
      city: schema.events.city,
      promoter: schema.promoters.name,
      bouts: sql<number>`count(${schema.bouts.id})`,
    })
    .from(schema.events)
    .innerJoin(schema.promoters, eq(schema.promoters.id, schema.events.promoterId))
    .leftJoin(schema.bouts, eq(schema.bouts.eventId, schema.events.id))
    .where(eq(schema.events.published, true))
    .groupBy(schema.events.id)
    .orderBy(desc(schema.events.date));

  // D1 hands a count back as a number already, but the driver types it as
  // unknown-ish and a string count would sort and render as one.
  return rows.map((row) => ({ ...row, bouts: Number(row.bouts) }));
}

/**
 * Every fighter with a page at `/fighters/<id>`, which is every fighter on a
 * published bout.
 *
 * The same fact `loadFighterWithAppearances` refuses a page on, asked of the
 * whole table rather than of one id, because the sitemap has to list them and
 * nothing else knows which ids are real. Written as the same join so the two
 * cannot drift: an id here that answers 404 there would be a sitemap full of
 * missing pages, and an id missing here is a page nothing ever finds.
 *
 * Ids only. A sitemap wants addresses and a name would be a row of somebody's
 * roster leaving this file for no reason.
 */
export async function publicFighterIds(db: Db): Promise<string[]> {
  const rows = await db
    .selectDistinct({ id: schema.fighters.id })
    .from(schema.fighters)
    .innerJoin(
      schema.bouts,
      or(eq(schema.bouts.redId, schema.fighters.id), eq(schema.bouts.blueId, schema.fighters.id)),
    )
    .innerJoin(
      schema.events,
      and(eq(schema.events.id, schema.bouts.eventId), eq(schema.events.published, true)),
    );

  return rows.map((row) => row.id);
}

/**
 * Every invite on a card, with the links decrypted.
 *
 * The dashboard is the reason the token is encrypted rather than hashed, so this
 * is the one place that undoes it. The key is fetched once for the whole card
 * and only where a row actually needs it, so a card whose rows are still
 * plaintext — the window between the migration and the backfill — never asks for
 * a secret it does not need.
 */
export async function loadInvites(db: Db, eventId: string): Promise<Record<string, Invite>> {
  const rows = await db.select().from(schema.invites).where(eq(schema.invites.eventId, eventId));
  return invitesWithLinks(rows);
}

/**
 * The rows of a card's invites, keyed by fighter, with the links opened.
 *
 * One place for the decryption, because the dashboard reads these rows inside a
 * batch with everything else it needs, and a second mapping that forgot the
 * cipher column handed every fighter a link of nothing — which the chase list
 * shows as a Copy button that copies nothing.
 */
export async function invitesWithLinks(rows: InviteRow[]): Promise<Record<string, Invite>> {
  const secret = rows.some((row) => row.tokenCipher) ? await inviteSecret() : null;

  const invites: Record<string, Invite> = {};
  for (const row of rows) {
    // Only the sealed link. A plaintext column a row still holds is a link no
    // lookup opens any more (loadInviteByToken), so showing it would hand the
    // promoter one that goes nowhere; the row reads as unreadable instead, and
    // "New link" is the control beside it.
    const token = secret && row.tokenCipher ? await openToken(secret, row.tokenCipher) : null;
    invites[row.fighterId] = toInvite(row, token ?? undefined);
  }
  return invites;
}

/**
 * The row for a brand new invite, and the link to go with it.
 *
 * Every place that issues one goes through here — the card editor, the seed, the
 * dashboard's "New link" — so a token cannot come to be written in the clear by
 * somebody adding a fourth. The plaintext column is explicitly null rather than
 * left out, because leaving it out is what a row half-migrated looks like.
 */
export async function newInviteValues(
  eventId: string,
  fighterId: string,
  now: number,
): Promise<{ token: string; values: typeof schema.invites.$inferInsert }> {
  const { token, columns } = await newInviteToken(now, await inviteSecret());
  return {
    token,
    values: { id: newId("in"), eventId, fighterId, createdAt: now, ...columns },
  };
}

/**
 * An invite looked up by the token in the URL, with the show and the fighter it
 * belongs to. One query, because this runs on every keystroke's autosave.
 *
 * A revoked invite is not found. That is how "remove my details" revokes a link
 * without deleting the row that records the fighter asked: the token is the
 * whole of the authorisation, so a token that cannot be looked up is a link that
 * opens nothing, and the caller gets the same answer as for a made-up one.
 *
 * The match is on the digest and only the digest, so nothing compares a
 * presented token against a stored copy of itself — and the match is the unique
 * index on `token_digest` rather than a scan. The plaintext column used to be in
 * an `or` beside it for rows `scripts/migrate-invites.mjs` had not reached yet,
 * which made every lookup on every autosave a full scan of the table; the
 * backfill has sealed every row, so a link still held in the clear opens nothing
 * now and "New link" on the dashboard issues a sealed one.
 *
 * A revoked or expired invite comes back as null, which is the same answer as a
 * token nobody ever issued. The three are indistinguishable to the holder on
 * purpose: "that link has been cancelled" tells a stranger they have found a
 * real fighter.
 */
export async function loadInviteByToken(db: Db, token: string, now = Date.now()) {
  const digest = await digestToken(await inviteSecret(), token);
  const [row] = await db
    .select({
      invite: schema.invites,
      fighter: schema.fighters,
      event: schema.events,
    })
    .from(schema.invites)
    .innerJoin(schema.fighters, eq(schema.fighters.id, schema.invites.fighterId))
    .innerJoin(schema.events, eq(schema.events.id, schema.invites.eventId))
    .where(eq(schema.invites.tokenDigest, digest))
    .limit(1);

  if (!row) return null;
  return inviteLive(row.invite, now) ? row : null;
}

/**
 * Whether this token belongs to a link the fighter switched off themselves.
 *
 * A made-up token and a regenerated one answer alike, and deliberately so. This
 * is the one exception, and it gets its own rule rather than none: a fighter who
 * has just pressed "remove my details", or who opens the same link again a week
 * later, is told what happened to it instead of being shown the address-does-not-
 * exist page. It tells nobody anything they did not already have — the token is
 * thirty-two random bytes and holding one is holding the credential — and the
 * alternative is a fighter left wondering whether their request went through.
 */
export async function inviteWasRevoked(db: Db, token: string): Promise<boolean> {
  // By digest, the same as the lookup that opens the form: matching a different
  // column from that one made this page unreachable for every fighter whose
  // link had been sealed (bug 42).
  const digest = await digestToken(await inviteSecret(), token);
  const [row] = await db
    .select({ id: schema.invites.id })
    .from(schema.invites)
    .where(
      and(
        eq(schema.invites.tokenDigest, digest),
        isNotNull(schema.invites.revokedAt),
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * The address a new show will live at, or null where the promoter already has
 * one there.
 *
 * Slugs are unique across the whole instance and have to stay that way — the
 * programme lives at `/e/<slug>` on a printed QR code with no promoter segment
 * in it — so a name that makes an address somebody else has taken cannot simply
 * be written. It used to be refused, and the refusal was a membership oracle:
 * "there is already a show at that address" told a promoter that a rival has a
 * show of that name in the diary, which is precisely the fact every other
 * refusal on this path is written to withhold. So the disambiguation is in the
 * slug rather than in the message, and `nextFreeSlug` does it.
 *
 * Null is kept for the one collision a promoter can already see: their own. A
 * promoter typing the name of a show they have themselves is about to create it
 * twice, and handing them a second `cage-county-13-2` would be two shows with
 * one name and no way to tell which is which. That refusal discloses nothing,
 * because it is about a row they are already looking at — and `sameAddress` is
 * what keeps it to the numbered forms, so a promoter with a "Cage County 13
 * Rematch" in the diary is not refused a "Cage County 13".
 *
 * One query. `LIKE` is safe against the base without escaping because a slug is
 * only ever lower-case letters, digits and hyphens — there is no `%` or `_` in
 * one to be read as a wildcard.
 */
export async function uniqueSlug(
  db: Db,
  name: string,
  promoterId: string,
): Promise<{ slug: string } | null> {
  const base = slugify(name);

  const rows = await db
    .select({ slug: schema.events.slug, promoterId: schema.events.promoterId })
    .from(schema.events)
    .where(or(eq(schema.events.slug, base), like(schema.events.slug, `${base}-%`)));

  const alreadyTheirs = rows.some(
    (row) => row.promoterId === promoterId && sameAddress(base, row.slug),
  );
  if (alreadyTheirs) return null;

  return { slug: nextFreeSlug(base, rows.map((row) => row.slug)) };
}

/**
 * Just enough of a show to decide who may see something of it, without loading
 * the card. `/media` answers a request per photograph on a page, so the gate on
 * it has to cost one narrow query rather than six.
 */
export async function eventVisibility(db: Db, slug: string) {
  const [row] = await db
    .select({
      id: schema.events.id,
      published: schema.events.published,
      promoterId: schema.events.promoterId,
    })
    .from(schema.events)
    .where(eq(schema.events.slug, slug))
    .limit(1);
  return row ?? null;
}

/**
 * The render keys that could be a credential for these promoters' cards: the
 * unscoped ones, which are the runner's, and the ones scoped to a promoter here.
 *
 * Scope is the only thing filtered here. Whether a key has expired or been
 * revoked is decided in lib/visibility.ts alongside everything else about who
 * may see a card, because a rule written half in SQL and half in a function is a
 * rule with two places to forget it — and this is a handful of rows either way.
 */
export async function renderKeysFor(db: Db, promoterIds: readonly string[]) {
  const mine = promoterIds.length
    ? or(
        isNull(schema.renderKeys.promoterId),
        inArray(schema.renderKeys.promoterId, [...promoterIds]),
      )
    : isNull(schema.renderKeys.promoterId);

  return db
    .select({
      promoterId: schema.renderKeys.promoterId,
      digest: schema.renderKeys.digest,
      expiresAt: schema.renderKeys.expiresAt,
      revokedAt: schema.renderKeys.revokedAt,
    })
    .from(schema.renderKeys)
    .where(mine);
}

/**
 * Whether the bout, fighter and sponsor a count names are actually on this show.
 *
 * /api/track takes no credential, so without this the counts are a table anybody
 * can put a row in — and the counts are what a promoter hands a sponsor. The
 * checks are separate queries rather than one join because a programme open
 * names none of the three and runs none of them, and the tap that names all
 * three is one tap.
 */
export async function trackRefsBelong(
  db: Db,
  eventId: string,
  refs: { boutNumber: number | null; fighterId: string | null; sponsorId: string | null },
): Promise<boolean> {
  if (refs.boutNumber !== null) {
    const [bout] = await db
      .select({ redId: schema.bouts.redId, blueId: schema.bouts.blueId })
      .from(schema.bouts)
      .where(and(eq(schema.bouts.eventId, eventId), eq(schema.bouts.number, refs.boutNumber)))
      .limit(1);
    if (!bout) return false;
    // Named together, so they have to agree: a tap on a sponsor inside a bout
    // card carries the corner it was under.
    if (refs.fighterId !== null && refs.fighterId !== bout.redId && refs.fighterId !== bout.blueId) {
      return false;
    }
  } else if (refs.fighterId !== null && !(await fighterOnEvent(db, eventId, refs.fighterId))) {
    return false;
  }

  return refs.sponsorId === null || sponsorOnEvent(db, eventId, refs.sponsorId);
}

async function fighterOnEvent(db: Db, eventId: string, fighterId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.bouts.id })
    .from(schema.bouts)
    .where(
      and(
        eq(schema.bouts.eventId, eventId),
        or(eq(schema.bouts.redId, fighterId), eq(schema.bouts.blueId, fighterId)),
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * The three ways a sponsor is on a card, in the order a tap is likely to come
 * from: the show's own strip, one bout's placement, and a fighter's own backers.
 */
async function sponsorOnEvent(db: Db, eventId: string, sponsorId: string): Promise<boolean> {
  const [onStrip] = await db
    .select({ sponsorId: schema.eventSponsors.sponsorId })
    .from(schema.eventSponsors)
    .where(
      and(
        eq(schema.eventSponsors.eventId, eventId),
        eq(schema.eventSponsors.sponsorId, sponsorId),
      ),
    )
    .limit(1);
  if (onStrip) return true;

  const [onBout] = await db
    .select({ id: schema.bouts.id })
    .from(schema.bouts)
    .where(and(eq(schema.bouts.eventId, eventId), eq(schema.bouts.sponsorId, sponsorId)))
    .limit(1);
  if (onBout) return true;

  const [onFighter] = await db
    .select({ id: schema.bouts.id })
    .from(schema.fighterSponsors)
    .innerJoin(
      schema.bouts,
      or(
        eq(schema.bouts.redId, schema.fighterSponsors.fighterId),
        eq(schema.bouts.blueId, schema.fighterSponsors.fighterId),
      ),
    )
    .where(and(eq(schema.bouts.eventId, eventId), eq(schema.fighterSponsors.sponsorId, sponsorId)))
    .limit(1);
  return !!onFighter;
}

/**
 * The shows a stored photograph or cutout appears on, found by the path itself.
 *
 * The key cannot be read back for a fighter id: ids are slugs and carry hyphens,
 * so `fighters/owen-pryce-ab12.jpg` cannot be split into the two parts it was
 * built from without guessing. The path is what the fighter row stores, so the
 * path is what it is looked up by, and both columns are indexed for it.
 *
 * A fighter on two of the promoter's shows gets a row each, and one published
 * show is enough: the photograph is already on a page anybody can open.
 */
export async function eventsShowingPortrait(db: Db, path: string) {
  return db
    .select({ published: schema.events.published, promoterId: schema.events.promoterId })
    .from(schema.fighters)
    .innerJoin(
      schema.bouts,
      or(eq(schema.bouts.redId, schema.fighters.id), eq(schema.bouts.blueId, schema.fighters.id)),
    )
    .innerJoin(schema.events, eq(schema.events.id, schema.bouts.eventId))
    .where(
      or(
        eq(schema.fighters.photo, path),
        eq(schema.fighters.cutout, path),
        eq(schema.fighters.stylised, path),
        eq(schema.fighters.tidied, path),
      ),
    );
}

/**
 * Who owns one show, by its row id rather than its slug.
 *
 * The same narrow shape as `eventVisibility` and for the same reason: a poster
 * names the show it was pasted onto in its own key, and deciding who may read it
 * must not cost a whole card.
 */
export async function eventOwner(db: Db, eventId: string) {
  const [row] = await db
    .select({ published: schema.events.published, promoterId: schema.events.promoterId })
    .from(schema.events)
    .where(eq(schema.events.id, eventId))
    .limit(1);
  return row ?? null;
}

/**
 * Every show a promoter has, for an object that belongs to the promoter rather
 * than to one card — a sponsor's emblem, which is on the strip of every show
 * they place it on. One published show is enough, for the same reason it is
 * enough for a photograph: the emblem is already on a page anybody can open.
 */
export async function eventsOfPromoter(db: Db, promoterId: string) {
  return db
    .select({ published: schema.events.published, promoterId: schema.events.promoterId })
    .from(schema.events)
    .where(eq(schema.events.promoterId, promoterId));
}

/**
 * Whether this invite token belongs to the fighter this portrait is of.
 *
 * Matched on the digest, and only where the invite is still live: a link that
 * has been revoked stops opening the questionnaire, so it has to stop opening
 * the photographs on it too, or the credential outlives its own revocation.
 */
export async function inviteHoldsPortrait(
  db: Db,
  token: string,
  path: string,
  now = Date.now(),
): Promise<boolean> {
  const digest = await digestToken(await inviteSecret(), token);
  const [row] = await db
    .select({ expiresAt: schema.invites.expiresAt, revokedAt: schema.invites.revokedAt })
    .from(schema.invites)
    .innerJoin(schema.fighters, eq(schema.fighters.id, schema.invites.fighterId))
    .where(
      and(
        eq(schema.invites.tokenDigest, digest),
        or(
          eq(schema.fighters.photo, path),
          eq(schema.fighters.cutout, path),
          eq(schema.fighters.stylised, path),
        eq(schema.fighters.tidied, path),
        ),
      ),
    )
    .limit(1);
  return !!row && inviteLive(row, now);
}

/**
 * Whether this invite token belongs to a fighter on a show this promoter runs.
 *
 * The questionnaire draws the sponsors a fighter can pick and the preview of
 * their own card, both with the emblems on them. On a show nobody has published
 * yet the only credential the `sponsors/` rule had was the promoter's own
 * session — so a fighter following their link, and a promoter checking that
 * preview through one, got a gap where the artwork just uploaded should be. The
 * invite is the same credential that opens the page the emblem is on, and it is
 * held to the same liveness as everywhere else: a link that has been revoked
 * stops opening the pictures on the questionnaire too.
 *
 * Matched on the promoter, which is what the key names. Sponsors belong to a
 * promoter and all of them are already on the picker in front of every fighter
 * that promoter has invited, so narrowing this to the ones placed on one bout
 * would refuse an emblem the same page is drawing anyway.
 */
export async function inviteHoldsSponsorMark(
  db: Db,
  token: string,
  promoterId: string,
  now = Date.now(),
): Promise<boolean> {
  const digest = await digestToken(await inviteSecret(), token);
  const [row] = await db
    .select({ expiresAt: schema.invites.expiresAt, revokedAt: schema.invites.revokedAt })
    .from(schema.invites)
    .innerJoin(schema.events, eq(schema.events.id, schema.invites.eventId))
    .where(
      and(
        eq(schema.invites.tokenDigest, digest),
        eq(schema.events.promoterId, promoterId),
      ),
    )
    .limit(1);
  return !!row && inviteLive(row, now);
}

export async function loadPromoterEvents(db: Db, promoterId: string) {
  return db
    .select()
    .from(schema.events)
    .where(eq(schema.events.promoterId, promoterId))
    .orderBy(desc(schema.events.date));
}

/**
 * Bout number to the playable URLs of that bout, by template.
 *
 * Old keys and new ones both come back. The key is a column, never parsed — a
 * render published before templates existed is `bout-<n>-<hash8>.mp4` and one
 * published since is `bout-<n>-<template>-<hash8>.mp4`, and nothing here or on
 * /media can tell the difference or needs to.
 *
 * Deliberately says nothing about `status`. A bout being rendered again, or one
 * whose last attempt did not finish, still has the video it had before, and
 * taking it off a published programme because a laptop somewhere is busy would
 * be the worst way to fail. `currentR2Key` is written by a successful publish
 * and by nothing else, which is what makes that safe.
 */
export function rendersFrom(
  rows: readonly { boutNumber: number; template: string; currentR2Key: string | null }[],
): Renders {
  const renders: Renders = {};
  for (const row of rows) {
    // A row for a composition nothing publishes any more is not a video the
    // programme has anywhere to put, so it is left out here rather than handed
    // on to a caller that would have to ask the same question again.
    if (!row.currentR2Key || !isPublishedTemplate(row.template)) continue;
    renders[row.boutNumber] = {
      ...renders[row.boutNumber],
      [row.template]: renderUrl(row.currentR2Key),
    };
  }
  return renders;
}

/**
 * Each confirmed fighter's clip, by bout and then by fighter id: the URL of the
 * video a successful publish last wrote.
 *
 * Says nothing about whether the fighter is still confirmed. A clip is a video
 * of a particular person announcing a particular show, so the caller that is
 * about to offer one checks `hasConfirmed` against the invite as it stands — a
 * fighter who has withdrawn since must not have it played on their page.
 */
export function confirmedClipsFrom(
  rows: readonly {
    boutNumber: number;
    template: string;
    fighterId: string;
    currentR2Key: string | null;
  }[],
): Record<number, Record<string, string>> {
  const clips: Record<number, Record<string, string>> = {};
  for (const row of rows) {
    if (row.template !== CONFIRMED_TEMPLATE || !row.fighterId || !row.currentR2Key) continue;
    clips[row.boutNumber] = { ...clips[row.boutNumber], [row.fighterId]: renderUrl(row.currentR2Key) };
  }
  return clips;
}

/**
 * One fighter's confirmed clip on one show, or nothing: for their own page,
 * which wants this and not the card's thirty other rows.
 *
 * Nothing unless they are confirmed now, for the reason `confirmedClipsFrom`
 * gives — the check is in here so the page cannot be written without it.
 */
export async function loadConfirmedClip(
  db: Db,
  eventId: string,
  boutNumber: number,
  fighterId: string,
): Promise<string | undefined> {
  const [[job], [invite]] = await db.batch([
    db
      .select({ currentR2Key: schema.renderJobs.currentR2Key })
      .from(schema.renderJobs)
      .where(
        and(
          eq(schema.renderJobs.eventId, eventId),
          eq(schema.renderJobs.boutNumber, boutNumber),
          eq(schema.renderJobs.template, CONFIRMED_TEMPLATE),
          eq(schema.renderJobs.fighterId, fighterId),
        ),
      )
      .limit(1),
    db
      .select({
        submittedAt: schema.invites.submittedAt,
        revokedAt: schema.invites.revokedAt,
        withdrawnAt: schema.invites.withdrawnAt,
      })
      .from(schema.invites)
      .where(and(eq(schema.invites.eventId, eventId), eq(schema.invites.fighterId, fighterId)))
      .limit(1),
  ]);
  if (!job?.currentR2Key || !hasConfirmed(invite)) return undefined;
  return renderUrl(job.currentR2Key);
}

export async function loadRenders(db: Db, eventId: string): Promise<Renders> {
  return rendersFrom(
    await db
      .select({
        boutNumber: schema.renderJobs.boutNumber,
        template: schema.renderJobs.template,
        currentR2Key: schema.renderJobs.currentR2Key,
      })
      .from(schema.renderJobs)
      .where(eq(schema.renderJobs.eventId, eventId)),
  );
}

/**
 * Everything the promoter's dashboard reads beside the card, in one round trip.
 *
 * The first three have nothing to do with each other — who has sent their
 * profile in, what the renderer has been doing, and which show came before this
 * one — which is exactly why they belong in a batch. Asked one at a time they
 * were three waits on a page that already had too many.
 *
 * The render jobs come back whole rather than as two selects: the dashboard
 * wants the status and the error, and the video the programme plays is a column
 * on the same row, so `rendersFrom` reads it off these instead of asking again.
 *
 * The counting comes with them, for this show and for the last one. The last
 * show's looks like it cannot be in here, because it counts a show this same
 * batch is still in the middle of naming — so it is keyed on the same subquery
 * that names it. SQLite finds the show twice and the page waits once instead of
 * twice, which is the last dependent step the dashboard had. `previous` is null
 * when the promoter has not run a show before, and the page says so rather than
 * filling the space.
 *
 * Each show's counting is four statements rather than two, because a folded show
 * has its numbers in `analytics_daily` and its last two days in
 * `analytics_events`. It is still one wait: they go in the same batch as
 * everything else here, which is the whole reason these are handed back unrun.
 */
export async function loadDashboardRows(
  db: Db,
  eventId: string,
  promoterId: string,
  before: string,
) {
  const previousShow = db
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(and(eq(schema.events.promoterId, promoterId), sql`${schema.events.date} < ${before}`))
    .orderBy(desc(schema.events.date))
    .limit(1);

  const [
    inviteRows,
    jobRows,
    previousRows,
    kinds,
    taps,
    foldedKinds,
    foldedTaps,
    previousKinds,
    previousTaps,
    previousFoldedKinds,
    previousFoldedTaps,
    shares,
    foldedShares,
  ] = await db.batch([
    db.select().from(schema.invites).where(eq(schema.invites.eventId, eventId)),
    db.select().from(schema.renderJobs).where(eq(schema.renderJobs.eventId, eventId)),
    db
      .select()
      .from(schema.events)
      .where(and(eq(schema.events.promoterId, promoterId), sql`${schema.events.date} < ${before}`))
      .orderBy(desc(schema.events.date))
      .limit(1),
    ...analyticsStatements(db, eventId),
    ...analyticsStatements(db, previousShow),
    ...shareStatements(db, eventId),
  ]);

  const invites = await invitesWithLinks(inviteRows);

  return {
    invites,
    jobRows,
    analytics: analyticsFrom([...kinds, ...foldedKinds], [...taps, ...foldedTaps]),
    shares: sharesFrom(shares, foldedShares),
    previous: previousRows[0] ?? null,
    previousAnalytics: analyticsFrom(
      [...previousKinds, ...previousFoldedKinds],
      [...previousTaps, ...previousFoldedTaps],
    ),
  };
}

// --------------------------------------------------------------- analytics

export type AnalyticsTotals = Record<AnalyticsKind, number> & {
  /** Distinct sessions that opened the programme at all. */
  spectators: number;
};

const EMPTY_TOTALS: AnalyticsTotals = {
  programme_open: 0,
  bout_expand: 0,
  tape_play: 0,
  video_share: 0,
  sponsor_tap: 0,
  profile_view: 0,
  spectators: 0,
};

export type Analytics = { totals: AnalyticsTotals; taps: Record<string, number> };

type KindRow = { kind: string; count: number; sessions: number };
type TapRow = { sponsorId: string | null; count: number };

/**
 * The two aggregations a show's counts are read as — the five counts, and the
 * sponsor taps broken down, which is the line a sponsor actually asks about —
 * over both of the places those counts live.
 *
 * Two statements rather than one because a query cannot group by kind and by
 * sponsor at the same time, and four rather than two because the rows a show has
 * accumulated sit in `analytics_daily` once the fold has been past them and in
 * `analytics_events` until then. They are added together in `analyticsFrom`.
 *
 * The tail is read **whole** rather than from the fold's boundary. That is the
 * property that matters here: the fold moves rows out of one table and into the
 * other in a single batch, so there is no instant at which a row is in both and
 * none at which it is in neither, and a promoter watching the dashboard while
 * the cron runs sees no number move. Reading the tail from a time instead would
 * lose anything the fold had not reached yet.
 *
 * They are handed back unrun so that a caller with other work to do can put them
 * in the same batch as it. `eventId` is a `SQLWrapper` rather than a string for
 * exactly that: the dashboard's last-show panel keys them on the subquery that
 * finds the show, so naming it and counting it is one round trip.
 */
function analyticsStatements(db: Db, eventId: string | SQLWrapper) {
  return [
    db
      .select({
        kind: schema.analyticsEvents.kind,
        count: sql<number>`count(*)`,
        sessions: sql<number>`count(distinct ${schema.analyticsEvents.sessionId})`,
      })
      .from(schema.analyticsEvents)
      .where(eq(schema.analyticsEvents.eventId, eventId))
      .groupBy(schema.analyticsEvents.kind),
    db
      .select({ sponsorId: schema.analyticsEvents.sponsorId, count: sql<number>`count(*)` })
      .from(schema.analyticsEvents)
      .where(
        and(
          eq(schema.analyticsEvents.eventId, eventId),
          eq(schema.analyticsEvents.kind, "sponsor_tap"),
        ),
      )
      .groupBy(schema.analyticsEvents.sponsorId),
    db
      .select({
        kind: schema.analyticsDaily.kind,
        count: sql<number>`sum(${schema.analyticsDaily.count})`,
        // Distinct within a day, summed across days. See the note on the table:
        // a spectator counted twice is one who left a tab open across midnight.
        sessions: sql<number>`sum(${schema.analyticsDaily.distinctSessions})`,
      })
      .from(schema.analyticsDaily)
      .where(eq(schema.analyticsDaily.eventId, eventId))
      .groupBy(schema.analyticsDaily.kind),
    db
      .select({
        sponsorId: schema.analyticsDaily.sponsorId,
        count: sql<number>`sum(${schema.analyticsDaily.count})`,
      })
      .from(schema.analyticsDaily)
      .where(
        and(
          eq(schema.analyticsDaily.eventId, eventId),
          eq(schema.analyticsDaily.kind, "sponsor_tap"),
        ),
      )
      .groupBy(schema.analyticsDaily.sponsorId),
  ] as const;
}

/**
 * How many times each bout's video has been taken off the page to be posted.
 *
 * Its own pair of statements rather than a third aggregation inside
 * `analyticsStatements`, because this is the only count the dashboard wants
 * broken down by bout and the last-show panel has no use for it at all. Both
 * tables again, for the reason above: a show part way through a fold has some of
 * its rows in each and the two are added.
 *
 * It counts the tap, not the post. Nothing here can see what a fighter does with
 * a file after it leaves, and a number that implied otherwise would be the
 * invented figure the whole of section 9 exists to keep out.
 */
function shareStatements(db: Db, eventId: string) {
  return [
    db
      .select({
        boutNumber: schema.analyticsEvents.boutNumber,
        count: sql<number>`count(*)`,
      })
      .from(schema.analyticsEvents)
      .where(
        and(
          eq(schema.analyticsEvents.eventId, eventId),
          eq(schema.analyticsEvents.kind, "video_share"),
        ),
      )
      .groupBy(schema.analyticsEvents.boutNumber),
    db
      .select({
        boutNumber: schema.analyticsDaily.boutNumber,
        count: sql<number>`sum(${schema.analyticsDaily.count})`,
      })
      .from(schema.analyticsDaily)
      .where(
        and(
          eq(schema.analyticsDaily.eventId, eventId),
          eq(schema.analyticsDaily.kind, "video_share"),
        ),
      )
      .groupBy(schema.analyticsDaily.boutNumber),
  ] as const;
}

/**
 * Bout number to shares, added across the two tables.
 *
 * A bout with none is absent rather than zero, and the panel writes the zero
 * itself — so "nobody has shared this yet" is a sentence somebody chose rather
 * than a nought that fell out of a lookup. A row with no bout number is a share
 * of something that is not a bout and is dropped.
 */
export function sharesFrom(
  ...lists: readonly (readonly { boutNumber: number | null; count: number }[])[]
): Record<number, number> {
  const shares: Record<number, number> = {};
  for (const rows of lists) {
    for (const row of rows) {
      if (row.boutNumber == null) continue;
      shares[row.boutNumber] = (shares[row.boutNumber] ?? 0) + Number(row.count ?? 0);
    }
  }
  return shares;
}

/**
 * Real counts, or zeroes. There is no third option and there must never be one:
 * the whole reason this table exists is so the promoter can hand a sponsor a
 * number that is true, and a plausible-looking estimate would destroy that the
 * first time somebody checked it.
 *
 * Rows arrive from two tables now and are **added**, not assigned. That one word
 * is what makes the fold invisible: a kind that has some of its counting folded
 * and some of it still live appears in both lists, and the total is the same
 * number it was before anything moved.
 *
 * Exported because it is the whole of the combining, with no database in it, and
 * "the numbers do not change when the fold runs" is a claim worth a test rather
 * than an argument.
 */
export function analyticsFrom(
  kindRows: readonly KindRow[],
  sponsorRows: readonly TapRow[],
): Analytics {
  const totals: AnalyticsTotals = { ...EMPTY_TOTALS };
  for (const row of kindRows) {
    if (row.kind in totals) totals[row.kind as AnalyticsKind] += row.count;
    if (row.kind === "programme_open") totals.spectators += row.sessions;
  }

  const taps: Record<string, number> = {};
  for (const row of sponsorRows) {
    if (row.sponsorId) taps[row.sponsorId] = (taps[row.sponsorId] ?? 0) + row.count;
  }

  return { totals, taps };
}


// ------------------------------------------------- fighters across shows

/**
 * A fighter already here whose name matches one a promoter has just typed.
 *
 * Enough to recognise a person by and nothing more. Any show named on one is
 * the asking promoter's own, because these are only ever built out of that
 * promoter's own running orders — see `fightersNamed`.
 */
export type FighterMatch = {
  id: string;
  name: string;
  gym: string;
  record?: { w: number; l: number; d: number };
  /** The most recent of this promoter's shows the fighter was on. */
  lastShow?: { name: string; date: string };
};

/** The typed name as it is compared: trimmed, inner whitespace collapsed. */
export function matchableName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/**
 * The fighters of this promoter's own cards whose name matches one they have
 * just typed, most recent show first.
 *
 * Scoped to the promoter deliberately, and that is the tenancy decision in
 * section 19 item 11 rather than a convenience: the `fighters` table is global,
 * so an unscoped version of this query is one promoter reading another's roster
 * by guessing at names. Within one promoter's shows a namesake is a matching
 * problem; across promoters it is a data-sharing question that lands on the
 * consent wording, and until that says otherwise the answer is no.
 *
 * Case-insensitive, because a promoter working off a matchmaking sheet is not
 * typing the capitals the fighter used. The comparison is `lower(name)` against
 * an already-lowered argument, which is the expression `fighters_name_lower` is
 * built on.
 *
 * It reads through the running order rather than straight off `fighters`, so a
 * row belonging to somebody else's card is never a candidate, and a row orphaned
 * by a removed bout is not offered either — there is nobody who can say whose
 * that one is.
 */
export async function fightersNamed(
  db: Db,
  name: string,
  promoterId: string,
): Promise<FighterMatch[]> {
  const wanted = matchableName(name).toLowerCase();
  if (!wanted) return [];
  return (await fightersNamedAny(db, [name], promoterId)).get(wanted) ?? [];
}

/**
 * The same question asked about a whole matchmaking sheet at once.
 *
 * One query rather than one per corner, because the sheet import asks this about
 * thirty names in a single preview and thirty round trips to D1 is the
 * difference between a preview that appears and one a promoter waits for. The
 * rule is unchanged and deliberately not restated: both callers run through the
 * fold below, so the promoter scoping and the all-three-or-none record cannot
 * come to differ between the corner a promoter typed and the corner they pasted.
 *
 * Keyed by the lowered, whitespace-collapsed name, which is what the comparison
 * is made on — so a caller looks its answer up the same way the query found it.
 */
export async function fightersNamedAny(
  db: Db,
  names: readonly string[],
  promoterId: string,
): Promise<Map<string, FighterMatch[]>> {
  const wanted = [...new Set(names.map((name) => matchableName(name).toLowerCase()))].filter(Boolean);
  const found = new Map<string, FighterMatch[]>();
  if (!wanted.length) return found;

  const rows = await db
    .select({
      id: schema.fighters.id,
      name: schema.fighters.name,
      gym: schema.fighters.gym,
      recordW: schema.fighters.recordW,
      recordL: schema.fighters.recordL,
      recordD: schema.fighters.recordD,
      eventName: schema.events.name,
      date: schema.events.date,
    })
    .from(schema.fighters)
    .innerJoin(
      schema.bouts,
      or(eq(schema.bouts.redId, schema.fighters.id), eq(schema.bouts.blueId, schema.fighters.id)),
    )
    .innerJoin(schema.events, eq(schema.events.id, schema.bouts.eventId))
    .where(
      and(
        eq(schema.events.promoterId, promoterId),
        inArray(sql`lower(${schema.fighters.name})`, wanted),
      ),
    )
    .orderBy(desc(schema.events.date));

  // Folded here rather than grouped in SQL. A fighter on three of the promoter's
  // shows is three rows, the first of which is the latest; picking the event
  // *name* off a max(date) relies on a bare-column rule of SQLite's that reads
  // like a bug to anybody who meets it later.
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const key = matchableName(row.name).toLowerCase();
    const matches = found.get(key) ?? [];
    matches.push({
      id: row.id,
      name: row.name,
      gym: row.gym,
      // All three or none, exactly as `toFighter` reads them: a partial record
      // must not come back out of here as a 0-0-0 beside somebody's name.
      record:
        row.recordW !== null && row.recordL !== null && row.recordD !== null
          ? { w: row.recordW, l: row.recordL, d: row.recordD }
          : undefined,
      lastShow: { name: row.eventName, date: row.date },
    });
    found.set(key, matches);
  }
  return found;
}

/**
 * Fighters are shared across shows, so ids have to be unique globally rather
 * than within one card. A readable id keeps the profile URL something a fighter
 * will actually put in an Instagram bio, which is the whole point of it.
 *
 * `taken` carries the ids this same call has already settled on but not yet
 * written. Both corners go in one batch now, so the database cannot report the
 * first one while the second is being chosen — which is the card where two
 * namesakes are matched against each other.
 */
export async function uniqueFighterId(
  db: Db,
  name: string,
  taken: string[] = [],
): Promise<string> {
  const base = slugify(name) || "fighter";
  for (let n = 0; n < 20; n += 1) {
    const id = n === 0 ? base : `${base}-${n + 1}`;
    if (taken.includes(id)) continue;
    const [clash] = await db
      .select({ id: schema.fighters.id })
      .from(schema.fighters)
      .where(eq(schema.fighters.id, id))
      .limit(1);
    if (!clash) return id;
  }
  return newId(base);
}

/**
 * Whether somebody of this name has been on another promotion's card.
 *
 * A boolean and nothing else, and that is the whole design of it. It is enough
 * to say that the name is known here and that the way to settle it is to ask the
 * fighter from their own link; anything richer — the gym, the record, which
 * promotion — would be one promoter reading another's card through a name box.
 */
export async function nameOnAnotherPromotion(
  db: Db,
  name: string,
  promoterId: string,
): Promise<boolean> {
  const wanted = matchableName(name).toLowerCase();
  if (!wanted) return false;

  const [row] = await db
    .select({ id: schema.fighters.id })
    .from(schema.fighters)
    .innerJoin(
      schema.bouts,
      or(eq(schema.bouts.redId, schema.fighters.id), eq(schema.bouts.blueId, schema.fighters.id)),
    )
    .innerJoin(schema.events, eq(schema.events.id, schema.bouts.eventId))
    .where(
      and(
        ne(schema.events.promoterId, promoterId),
        sql`lower(${schema.fighters.name}) = ${wanted}`,
      ),
    )
    .limit(1);
  return !!row;
}

/** One show a fighter has been on, as their own page lists it. */
export type Appearance = {
  slug: string;
  eventName: string;
  date: string;
  boutNumber: number;
  corner: Corner;
  opponent: { id: string; name: string; gym: string };
  /** The tale of the tape, where one has been rendered and published. */
  video?: string;
  cancelled: boolean;
};

/**
 * Every published show this fighter has been on, newest first.
 *
 * Published only, rather than the `visibleTo` rule the programme pages use. A
 * fighter's page is a permanent address that outlives one card and is read by
 * strangers, so a promoter's draft appearing on it — even to that promoter —
 * would put an unannounced show on a page anybody can open. That is the hole
 * section 6c records, and there is no viewer here to soften it with.
 */
export async function fighterAppearances(db: Db, fighterId: string): Promise<Appearance[]> {
  const opponent = alias(schema.fighters, "opponent");

  const rows = await db
    .select({
      slug: schema.events.slug,
      eventName: schema.events.name,
      date: schema.events.date,
      boutNumber: schema.bouts.number,
      redId: schema.bouts.redId,
      cancelled: schema.bouts.cancelled,
      opponentId: opponent.id,
      opponentName: opponent.name,
      opponentGym: opponent.gym,
      currentR2Key: schema.renderJobs.currentR2Key,
    })
    .from(schema.bouts)
    .innerJoin(
      schema.events,
      and(eq(schema.events.id, schema.bouts.eventId), eq(schema.events.published, true)),
    )
    // The other corner, whichever one this fighter is not in.
    .innerJoin(
      opponent,
      sql`${opponent.id} = case when ${schema.bouts.redId} = ${fighterId} then ${schema.bouts.blueId} else ${schema.bouts.redId} end`,
    )
    // Named down to the one composition. A bout has a queue row per template
    // now, so joining on the show and the number alone brought a bout back once
    // per video it has — the same night listed twice on a fighter's page, one of
    // them playing the face-off under a link that says tale of the tape.
    .leftJoin(
      schema.renderJobs,
      and(
        eq(schema.renderJobs.eventId, schema.bouts.eventId),
        eq(schema.renderJobs.boutNumber, schema.bouts.number),
        eq(schema.renderJobs.template, TAPE_TEMPLATE),
      ),
    )
    .where(or(eq(schema.bouts.redId, fighterId), eq(schema.bouts.blueId, fighterId)))
    .orderBy(desc(schema.events.date));

  return rows.map((row) => ({
    slug: row.slug,
    eventName: row.eventName,
    date: row.date,
    boutNumber: row.boutNumber,
    corner: (row.redId === fighterId ? "red" : "blue") as Corner,
    opponent: { id: row.opponentId, name: row.opponentName, gym: row.opponentGym },
    // Only what a successful publish wrote, the same as `rendersFrom`: a bout
    // being rendered again still has the video the programme is playing.
    video: row.currentR2Key ? renderUrl(row.currentR2Key) : undefined,
    cancelled: row.cancelled,
  }));
}

/**
 * A fighter and the shows they have been on, addressed by id rather than through
 * a card.
 *
 * This is the one read here that starts at a fighter, so it carries its own rule
 * rather than inheriting one: the row comes back only where the fighter is on at
 * least one published bout, which is the same fact that makes their name public
 * in the first place. A fighter who has only ever been on a draft has no page
 * here, and is not told apart from one who does not exist.
 *
 * The gate itself is `loadPublicFighter` in lib/visibility.ts, beside everything
 * else that decides who may see what. Nothing under app/ calls this directly.
 */
export type FighterProfile = { fighter: Fighter; appearances: readonly Appearance[] };

export async function loadFighterWithAppearances(
  db: Db,
  fighterId: string,
): Promise<FighterProfile | null> {
  const [rows, appearances] = await Promise.all([
    db.select().from(schema.fighters).where(eq(schema.fighters.id, fighterId)).limit(1),
    fighterAppearances(db, fighterId),
  ]);

  const row = rows[0];
  if (!row || !appearances.length) return null;
  // No sponsor ids. A fighter's backers are a promoter's book and belong on the
  // card they were placed on; a page that spans promotions is not a place to
  // gather them into one strip.
  return { fighter: toFighter(row, []), appearances };
}

/**
 * The last show this fighter filled a form in for, other than this one.
 *
 * Evidence, not inference. It is a submitted invite on another event, because
 * that is the only thing that says the fighter themselves answered: a row with
 * details on it may have been typed by the promoter or pulled off a record page,
 * and greeting somebody with "confirm your details" over a profile they have
 * never seen is bug 9 in different clothes.
 */
export async function lastSubmittedShow(
  db: Db,
  fighterId: string,
  exceptEventId: string,
): Promise<{ name: string; date: string } | null> {
  const [row] = await db
    .select({ name: schema.events.name, date: schema.events.date })
    .from(schema.invites)
    .innerJoin(schema.events, eq(schema.events.id, schema.invites.eventId))
    .where(
      and(
        eq(schema.invites.fighterId, fighterId),
        isNotNull(schema.invites.submittedAt),
        ne(schema.invites.eventId, exceptEventId),
      ),
    )
    .orderBy(desc(schema.events.date))
    .limit(1);
  return row ?? null;
}

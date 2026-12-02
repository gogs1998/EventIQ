import { sql } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * The D1 schema.
 *
 * Two things shape it more than anything else.
 *
 * First, almost every column describing a fighter is nullable, because on a real
 * amateur card most of them are missing for most of the bill. That is the
 * central design constraint of the product rather than an edge case, so the
 * database has to be as relaxed about absence as the UI is. Nothing here has a
 * default that could be mistaken for an answer: a fighter with no record stored
 * is a fighter who has not told us, never a debutant.
 *
 * Second, fighters are their own table rather than rows hanging off a bout,
 * because the same person comes back for the promoter's next show and should get
 * "confirm your details" rather than a blank form. That is the retention hook,
 * and it only works if identity survives the event.
 *
 * Timestamps are stored as Unix milliseconds. SQLite has no date type and D1 has
 * no timezone, so a number avoids a class of string-comparison bug that is very
 * hard to see. Dates that are calendar facts rather than instants — the day of
 * the show — stay as ISO `YYYY-MM-DD` text, because that is what they are.
 */

export const promoters = sqliteTable("promoters", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  mark: text("mark"),
  instagram: text("instagram"),
  /** PBKDF2 verifier, `iterations:salt:hash` in base64. Never the password. */
  passwordHash: text("password_hash"),
  /**
   * Retired: the lockout used to be one count per account, which let anybody
   * who knew the slug keep the promoter out (lib/lockout.ts). It is counted per
   * account and address in `loginFailures` now, and nothing reads these. They
   * stay because migrations here only ever add.
   */
  failedLogins: integer("failed_logins").notNull().default(0),
  firstFailedLoginAt: integer("first_failed_login_at"),
  /**
   * Which generation of sessions this account still accepts. It is carried
   * inside the signed cookie, and `currentPromoter` refuses a cookie that does
   * not name the number on the row.
   *
   * The session was deliberately stateless — a signature can be checked without
   * a read — and it stays so for everything but this one column, which costs
   * nothing because the promoter row is read on every request anyway. What it
   * buys is the thing a stateless cookie cannot do: changing a password signs
   * out every other device at once, which is the point of changing it after a
   * laptop goes missing. Rotating SESSION_SECRET is still how everybody,
   * including the promoter doing the rotating, gets signed out.
   */
  sessionVersion: integer("session_version").notNull().default(0),
  createdAt: integer("created_at").notNull(),
});

/**
 * A one-time way back in for a promoter who has forgotten their password.
 *
 * There is no email and no SMS here, so nothing sends anything: an operator
 * mints a link with `npm run promoter -- reset-link` and hands it over by
 * whatever means they already use to talk to that promoter. That is the whole
 * design, and it is why the link is short-lived and single-use rather than
 * merely secret — it travels through a channel nobody here controls.
 *
 * Only the digest is stored. This row is what a copy of the database hands over,
 * and a stored token would be a working credential in it; the digest of 32
 * random bytes is not reversible and is all the check needs.
 */
export const passwordResets = sqliteTable(
  "password_resets",
  {
    id: text("id").primaryKey(),
    promoterId: text("promoter_id")
      .notNull()
      .references(() => promoters.id, { onDelete: "cascade" }),
    /** SHA-256 of the token, base64url. Never the token itself. */
    tokenDigest: text("token_digest").notNull(),
    /** Unix milliseconds, half an hour after it was minted. */
    expiresAt: integer("expires_at").notNull(),
    /** Stamped the moment it is spent, so a link forwarded twice works once. */
    usedAt: integer("used_at"),
    createdAt: integer("created_at").notNull(),
  },
  // The digest is the only thing the page can look a row up by, and it is unique
  // because two rows sharing one would be one link opening two accounts.
  (table) => [uniqueIndex("password_resets_token_digest").on(table.tokenDigest)],
);

/**
 * Failed sign-ins against one account from one address, in the window that
 * began at `firstFailedLoginAt`. Keyed on both, so guessing from one address
 * shuts that address out and nobody else: see lib/lockout.ts for why a count
 * per account alone was a way to keep the promoter out of their own dashboard.
 *
 * `bucket` is an HMAC of the caller's address bucket (lib/rate-limit.ts), not
 * the address, so the table is not a log of who tried to sign in. Rows are
 * cleared by a sign-in that works from that address and by a password change
 * or reset, and a row whose window has closed is pruned on the next attempt.
 */
export const loginFailures = sqliteTable(
  "login_failures",
  {
    promoterId: text("promoter_id")
      .notNull()
      .references(() => promoters.id, { onDelete: "cascade" }),
    bucket: text("bucket").notNull(),
    failedLogins: integer("failed_logins").notNull(),
    firstFailedLoginAt: integer("first_failed_login_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.promoterId, table.bucket] })],
);


/**
 * The keys the mp4 renderer presents instead of a session.
 *
 * There used to be one, `RENDER_KEY`, set with `wrangler secret put`, and it
 * read every card on the instance published or not. With one promoter that is
 * the right size of credential; with two it is a cross-tenant read, and the
 * machine holding it is a GitHub runner rather than the operator's laptop.
 *
 * So a key is a row. `promoterId` is the whole tenancy decision: null is the
 * runner, which renders whatever is queued and therefore has to reach every
 * promoter, and a slug-scoped key reaches one promoter's shows and answers 404
 * on everybody else's — which is what a promoter renders their own drafts with.
 *
 * Only the digest is stored, so a copy of the database is not a set of working
 * keys, and the key itself is printed once by scripts/render-key.mjs and never
 * again. Expiry and revocation are timestamps rather than a deletion, because
 * the question "what could read this card, and when did it stop" is worth being
 * able to answer after the fact.
 */
export const renderKeys = sqliteTable(
  "render_keys",
  {
    id: text("id").primaryKey(),
    /** Null means every promoter: that is the runner's key, and nothing else. */
    promoterId: text("promoter_id").references(() => promoters.id, { onDelete: "cascade" }),
    /** SHA-256 of the key, base64url. Never the key. */
    digest: text("digest").notNull(),
    /** Whose machine holds it, in words, so revoking the right one is possible. */
    label: text("label"),
    createdAt: integer("created_at").notNull(),
    /** Null never expires. A dated key is the one to hand to somebody else. */
    expiresAt: integer("expires_at"),
    revokedAt: integer("revoked_at"),
  },
  // Two rows must never carry the same digest: that would be two labels for one
  // credential, and only one of them would ever be revoked.
  (table) => [uniqueIndex("render_keys_digest").on(table.digest)],
);

export const events = sqliteTable(
  "events",
  {
    id: text("id").primaryKey(),
    promoterId: text("promoter_id")
      .notNull()
      .references(() => promoters.id, { onDelete: "cascade" }),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    tagline: text("tagline"),
    /** Calendar day of the show, ISO `YYYY-MM-DD`. */
    date: text("date").notNull(),
    doorsTime: text("doors_time").notNull(),
    firstBellTime: text("first_bell_time").notNull(),
    venue: text("venue").notNull(),
    city: text("city").notNull(),
    sanctioning: text("sanctioning"),
    backdrop: text("backdrop"),
    /** Unpublished events are visible to their promoter and nobody else. */
    published: integer("published", { mode: "boolean" }).notNull().default(false),
    /**
     * Which of the three looks a confirmed fighter's clip is made in:
     * `poster`, `stamp` or `broadcast` (CONFIRMED_STYLES in lib/renders.ts).
     * One per show, picked by the promoter, because the clips are the show's
     * announcements and a card whose fighters each posted a different look
     * would read as three shows. It is in the confirmed clips' fingerprint, so
     * changing it re-makes them and touches nothing else.
     */
    confirmedStyle: text("confirmed_style").notNull().default("poster"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    // Every promoter-scoped read starts here — their shows list, the ownership
    // check on every action, the previous-show panel — and with a second
    // promoter on the instance those stop being a scan of the only account.
    index("events_promoter").on(table.promoterId),
    // What the hourly renderer asks for: published shows dated from a couple of
    // days ago onwards. Published leads because it is the equality half.
    index("events_published_date").on(table.published, table.date),
  ],
);

export const sponsors = sqliteTable(
  "sponsors",
  {
    id: text("id").primaryKey(),
    promoterId: text("promoter_id")
      .notNull()
      .references(() => promoters.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    qualifier: text("qualifier"),
    /** Curated artwork under public/sponsors, produced by scripts/prepare-assets.mjs. */
    mark: text("mark"),
    /**
     * An emblem the promoter uploaded, as an object key in the media bucket.
     *
     * assets-src/ is not in the repository, so the curated marks cannot be
     * regenerated from a clean clone and a promoter adding a sponsor of their own
     * had no way to give it artwork at all. This is that way. It wins over `mark`
     * where both exist, and neither ever carries the sponsor's *name*: image
     * generators misspell text and a real business's name is set in the app's own
     * typography.
     */
    markKey: text("mark_key"),
    url: text("url"),
    createdAt: integer("created_at").notNull(),
  },
  // loadCard reads a promoter's whole book once per programme page, so this is
  // one indexed read per card rather than a scan of every sponsor on the
  // instance — which is one table a second promoter makes immediately bigger.
  (table) => [index("sponsors_promoter").on(table.promoterId)],
);

export const fighters = sqliteTable(
  "fighters",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    gym: text("gym").notNull(),
    nickname: text("nickname"),
    hometown: text("hometown"),
    age: integer("age"),
    heightCm: integer("height_cm"),
    reachCm: integer("reach_cm"),
    stance: text("stance"),
    photo: text("photo"),
    cutout: text("cutout"),
    /**
     * What the renderer thought of the cutout it made: "ok", "repaired" or
     * "poor", with the reasons as a JSON array beside it. Null is a cutout
     * nobody judged — the curated demo ones, and any made before this column —
     * and is read as usable, because it always was. A "poor" cutout is kept but
     * never shown; lib/portrait.ts shows the photograph instead. Written in the
     * same statement as the cutout and cleared with it.
     */
    cutoutQuality: text("cutout_quality"),
    cutoutIssues: text("cutout_issues"),
    /**
     * A poster-art portrait made from the photograph, opted into and then
     * approved by the fighter. Null is the ordinary state and the default: a
     * real photograph is what the programme shows unless somebody asked for this
     * and then looked at the result. See lib/portrait.ts for the precedence.
     */
    stylised: text("stylised"),
    /**
     * A tidied copy of the photograph — relit and cleaned by a model, the
     * fighter's face, build and skin tone unchanged — that the fighter asked
     * for, looked at and approved. Only offered when the cutout came out poor,
     * and only behind AI_PHOTO_REPAIR. `photo` is never overwritten: the original
     * stays on the row, and discarding this goes straight back to it. While it
     * is set it is what the renderer cuts out and what the card shows, and every
     * surface that shows it says it was tidied.
     */
    tidied: text("tidied"),
    instagram: text("instagram"),
    /**
     * Null across all three means the fighter has not given us a record, which is
     * different from 0-0-0 meaning a debut. Keeping them separate is the whole
     * point of isDebut and the database must not blur it.
     */
    recordW: integer("record_w"),
    recordL: integer("record_l"),
    recordD: integer("record_d"),
    finishKo: integer("finish_ko"),
    finishSub: integer("finish_sub"),
    walkoutTitle: text("walkout_title"),
    walkoutArtist: text("walkout_artist"),
    bio: text("bio"),
    /** JSON array. Free text chosen from a fixed list, so a table would not earn its keep. */
    styleTags: text("style_tags"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  // /media looks a stored object back up by the path on the fighter, because a
  // key cannot be read for an id that is itself hyphenated. That happens once
  // per photograph on a page, so it must not be a scan of the table.
  (table) => [
    index("fighters_photo").on(table.photo),
    index("fighters_cutout").on(table.cutout),
    index("fighters_stylised").on(table.stylised),
    index("fighters_tidied").on(table.tidied),
    // Matching a name a promoter has just typed against the people already
    // here. Over `lower(name)` rather than over the column, because two
    // people with one name in one sport is common and the match has to be
    // case-insensitive to be worth offering — and an index on the column
    // itself is one SQLite cannot use for that comparison.
    index("fighters_name_lower").on(sql`lower(${table.name})`),
  ],
);

export const bouts = sqliteTable(
  "bouts",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    /** Running order position. 1 is the opener; the highest number is the main event. */
    number: integer("number").notNull(),
    discipline: text("discipline").notNull(),
    /**
     * Catchweights are agreed at the half kilo, so this is a real and 61.5 has
     * to survive to the page. The column on disk is still the `integer` the
     * first migration declared: SQLite types are affinities, and INTEGER
     * affinity only converts a real when it can do so losslessly, so 61.5 goes
     * in and comes back as 61.5. Rebuilding the table to change the word would
     * mean DROP TABLE bouts on a live show, and the migration drizzle generates
     * for it wraps that in PRAGMA foreign_keys=OFF, which D1 does not support.
     */
    weightKg: real("weight_kg").notNull(),
    classLabel: text("class_label"),
    titleLabel: text("title_label"),
    womens: integer("womens", { mode: "boolean" }).notNull().default(false),
    rounds: integer("rounds").notNull(),
    roundMinutes: integer("round_minutes").notNull(),
    billing: text("billing"),
    redId: text("red_id")
      .notNull()
      .references(() => fighters.id),
    blueId: text("blue_id")
      .notNull()
      .references(() => fighters.id),
    /** Bout sponsorship is a line promoters already sell, so it lives on the bout. */
    sponsorId: text("sponsor_id").references(() => sponsors.id, { onDelete: "set null" }),
    /**
     * The bout is off. Withdrawals happen on every amateur card — weight, injury,
     * a no-show — and deleting the row is the wrong remedy: it destroys the
     * sponsor placement that was sold and the analytics rows keyed on the number,
     * and it renumbers a card several hundred people are reading. So the bout
     * keeps its place and is shown as withdrawn.
     */
    cancelled: integer("cancelled", { mode: "boolean" }).notNull().default(false),
    /** Why, in the promoter's own words. Short, because it is set beside a bout number. */
    cancelledNote: text("cancelled_note"),
  },
  (table) => [
    uniqueIndex("bouts_event_number").on(table.eventId, table.number),
    // Deleting a sponsor checks every bout for a reference to it, and without
    // this that check is a scan of every bout on the instance.
    index("bouts_sponsor").on(table.sponsorId),
    // A fighter's own page asks the opposite question from every other read
    // here — not "who is on this show" but "which shows has this person been
    // on" — and it is asked on a public page a fighter puts in an Instagram
    // bio. Without these it is a scan of every bout on the instance per view.
    // Two indexes rather than one composite, because a corner is either column
    // and SQLite will not use a composite index for an OR over its parts.
    index("bouts_red").on(table.redId),
    index("bouts_blue").on(table.blueId),
  ],
);

export const eventSponsors = sqliteTable(
  "event_sponsors",
  {
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    sponsorId: text("sponsor_id")
      .notNull()
      .references(() => sponsors.id, { onDelete: "cascade" }),
    /** The strip is ordered and the order was sold, so it is stored rather than derived. */
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.eventId, table.sponsorId] }),
    // The key leads on the show, so asking which shows carry a sponsor — which
    // a sponsor's delete does to honour the foreign key — needs its own.
    index("event_sponsors_sponsor").on(table.sponsorId),
  ],
);

export const fighterSponsors = sqliteTable(
  "fighter_sponsors",
  {
    fighterId: text("fighter_id")
      .notNull()
      .references(() => fighters.id, { onDelete: "cascade" }),
    sponsorId: text("sponsor_id")
      .notNull()
      .references(() => sponsors.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.fighterId, table.sponsorId] }),
    index("fighter_sponsors_sponsor").on(table.sponsorId),
  ],
);

/**
 * A fighter's way in. There is no fighter account: the token in the URL is the
 * credential, which is the only thing that gets a form filled in by someone who
 * is not going to create a password for a programme entry.
 *
 * The three timestamps are the promoter's nudge signal and they mean different
 * things. Never sent is the promoter's own job. Sent and never opened is a wrong
 * number or an ignored message. Opened and not submitted is the warmest lead on
 * the list, and it is only worth anything because it is recorded when it really
 * happens rather than guessed from how full the profile looks.
 *
 * The token itself is not kept in the clear. It cannot be hashed either: the
 * dashboard has to show a promoter the link on demand, which is the whole chase
 * workflow. So the row carries two derivations of it — an HMAC digest, which is
 * what a lookup matches on, and an AES-GCM ciphertext, which is what the
 * dashboard decrypts to display. Both come from one secret, and neither is
 * readable from a copy of the database alone. See lib/invite-token.ts.
 */
export const invites = sqliteTable(
  "invites",
  {
    id: text("id").primaryKey(),
    /**
     * The plaintext token, nullable because nothing writes one any more. Rows
     * from before it stopped being the stored credential still hold theirs until
     * `scripts/migrate-invites.mjs` has run over them, and every lookup accepts
     * either state so the migration and the deploy do not have to be simultaneous.
     */
    token: text("token"),
    /** HMAC-SHA256 of the token. What a lookup matches, so it is indexed. */
    tokenDigest: text("token_digest"),
    /** AES-GCM of the token, so the dashboard can still show the link. */
    tokenCipher: text("token_cipher"),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    fighterId: text("fighter_id")
      .notNull()
      .references(() => fighters.id, { onDelete: "cascade" }),
    sentAt: integer("sent_at"),
    /** whatsapp | sms | copied. How it went out, which the chase list reports. */
    sentChannel: text("sent_channel"),
    /**
     * When the promoter handed this fighter their own bout's promo.
     *
     * A later errand than the invite and a different one: the invite asks for
     * something, this gives something back. Recorded for the same reason
     * `sentAt` is — so the dashboard can tell "nobody has been told there is a
     * video" from "they were told and did nothing with it" — and never inferred
     * from a render finishing, because a video being made is not a video being
     * sent.
     */
    videoSentAt: integer("video_sent_at"),
    lastOpenedAt: integer("last_opened_at"),
    submittedAt: integer("submitted_at"),
    /**
     * When the fighter ticked the box, and which wording was on the screen when
     * they did. Both or neither: a timestamp with no version is a consent
     * nobody can produce the text of, which is the same as not having one.
     *
     * It sits on the invite rather than on the fighter because consent is given
     * for a show. A returning fighter on somebody's next card is asked again,
     * which is the honest answer to "does this profile follow me onto another
     * promoter's programme" — see HANDOVER section 19 item 11.
     */
    consentedAt: integer("consented_at"),
    consentVersion: text("consent_version"),
    /**
     * When the link stops working. Pushed out again on every open, because a
     * fighter halfway through the form is the last person who should be shut out
     * of it. Null on a row written before this column existed, which is read as
     * no expiry rather than as an expired one.
     */
    expiresAt: integer("expires_at"),
    /**
     * When the link was switched off — by the promoter's "Revoke link", or by the
     * fighter asking for their details to be taken down. The row stays, because
     * deleting it would delete the record that they asked; the token stops
     * working the moment this is set, and a revoked or expired link 404s.
     */
    revokedAt: integer("revoked_at"),
    /**
     * When the fighter asked for their details to be taken down, as opposed to
     * the promoter pulling the link. Removal also clears the consent, so this is
     * what is left to say that it happened — and what stops "New link" quietly
     * handing back a link with the old answers and the old consent behind it.
     * Kept after a new link is issued, as the record that they asked.
     */
    withdrawnAt: integer("withdrawn_at"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("invites_event_fighter").on(table.eventId, table.fighterId),
    uniqueIndex("invites_token_digest").on(table.tokenDigest),
    // The unique index above leads on the show, and a fighter's own invites
    // across shows — the retention sweep, a returning fighter, a fighter's
    // delete — are asked by fighter.
    index("invites_fighter").on(table.fighterId),
  ],
);

/**
 * Video rendering runs outside Workers, so this table is the whole interface
 * between the app and the renderer: the app queues a request, a runner claims
 * it, and the app reads back the key. See scripts/render-tape.mjs.
 *
 * The row holds two things that used to be one, and keeping them apart is the
 * point of the shape. `status`, `error`, `attempts` and `leaseUntil` describe
 * the *job* — what a runner is doing about this bout. `currentR2Key` and
 * `currentHash` describe the *video* — what the programme plays. A render that
 * is running, or one that has just failed, must never take a working video off a
 * published card, and now it cannot: nothing but a successful publish touches
 * those two columns.
 */
export const renderJobs = sqliteTable(
  "render_jobs",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    boutNumber: integer("bout_number").notNull(),
    /**
     * Which composition this row is about — `tape` or `faceoff`, the two in
     * PUBLISHED_TEMPLATES in lib/renders.ts, or `confirmed`, one fighter's
     * announcement in whichever look the show's `confirmedStyle` names.
     *
     * A bout has more than one video now, so the row that used to be "the bout"
     * is "the bout in one composition". It is in the unique key below and in the
     * fingerprint, because the template is the single largest thing on screen:
     * a row that did not carry it would let a face-off publish over the tale of
     * the tape and read as current afterwards.
     *
     * Defaulted to `tape` so every row written before this column existed says
     * what it already was.
     */
    template: text("template").notNull().default("tape"),
    /**
     * Which fighter the video is about, for a composition about one person —
     * the confirmed clip — and the empty string for a bout's own videos, which
     * are about both.
     *
     * The fighter rather than the corner, because the danger with a one-person
     * clip is putting it on the wrong person: a promoter who swaps the red
     * corner's fighter leaves a row keyed "red" holding a video of somebody who
     * is no longer on the bout, and the page that plays it would have no way of
     * telling. Keyed by fighter, the swapped-out row simply matches nobody.
     *
     * Empty rather than null, because it is in the unique key below and SQLite
     * treats every null as distinct from every other — a null here would let a
     * bout hold any number of tape rows and the upsert would never conflict.
     * Not a foreign key for the same reason. A fighter who withdraws has their
     * rows deleted by the withdrawal itself (app/f/[token]/consent-actions.ts).
     */
    fighterId: text("fighter_id").notNull().default(""),
    /** queued | running | done | failed. The job, not the video. */
    status: text("status").notNull(),
    error: text("error"),
    /**
     * Fingerprint of the bout the current attempt is for, so a queued job
     * records what it was queued about.
     */
    inputHash: text("input_hash"),
    /**
     * The video the programme plays, and the fingerprint it was made from.
     * Written only by a successful publish. Comparing `currentHash` with the
     * bout as it stands now is what "stale" means.
     */
    currentR2Key: text("current_r2_key"),
    currentHash: text("current_hash"),
    /**
     * While a runner holds this bout, when its claim lapses. One UPDATE takes
     * the lease, so two runners cannot render the same bout, and a runner that
     * dies releases it by running out of time rather than by tidying up.
     */
    leaseUntil: integer("lease_until"),
    /** Attempts since it was last asked for. Enqueuing it again resets this. */
    attempts: integer("attempts").notNull().default(0),
    requestedAt: integer("requested_at").notNull(),
    finishedAt: integer("finished_at"),
  },
  (table) => [
    uniqueIndex("render_jobs_event_bout_template_fighter").on(
      table.eventId,
      table.boutNumber,
      table.template,
      table.fighterId,
    ),
  ],
);

/**
 * One row per interaction. Deliberately append-only and unaggregated: the value
 * to a promoter is a report they can send a sponsor, and the questions a sponsor
 * asks are not known in advance.
 *
 * There is no user identifier here and none is wanted. `sessionId` is a random
 * value the server issued in a counting token for one visit (lib/track-token.ts),
 * so that opens can be counted per spectator rather than per reload, and it is
 * not stored anywhere else.
 */
export const analyticsEvents = sqliteTable(
  "analytics_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    /** programme_open | bout_expand | tape_play | video_share | sponsor_tap | profile_view */
    kind: text("kind").notNull(),
    boutNumber: integer("bout_number"),
    fighterId: text("fighter_id"),
    sponsorId: text("sponsor_id"),
    sessionId: text("session_id"),
    /**
     * The session, the kind and what it names, in one string (trackDedupeKey):
     * one row per session per thing done, enforced by the unique index below.
     * Null on rows from before counting tokens, which a unique index lets be.
     */
    dedupeKey: text("dedupe_key"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("analytics_event_kind").on(table.eventId, table.kind),
    uniqueIndex("analytics_event_dedupe").on(table.dedupeKey),
    // The ceiling on rows per session counts by this.
    index("analytics_event_session").on(table.sessionId),
    /**
     * The same show, in the order the rows arrived.
     *
     * The table only ever grows and is only ever read for one show, so the index
     * above answers the dashboard's two aggregations. Nothing yet reads by time
     * — and everything that comes next does: a report over the hours of a show,
     * and the rollup that will eventually stand in front of these full scans.
     * Adding it now costs a migration on a quiet afternoon rather than one on a
     * table with a season of a promoter's counting in it.
     */
    index("analytics_event_recent").on(table.eventId, table.createdAt),
  ],
);

/**
 * The same counting, folded by day once it has stopped moving.
 *
 * `analytics_events` grows for ever and is read by scanning a show's whole slice
 * of it. That is the right answer for one show and the wrong one for a
 * promoter's third season, and the fold is what stands in front of it:
 * scripts/rollup-analytics.mjs sums every row older than the window into a row
 * per day and deletes what it summed. So a show's counts live in two places at
 * once — the folded days here, and whatever is still in `analytics_events` —
 * and the dashboard adds them together. It has to add *everything* that is left
 * rather than only the recent tail, because that is what makes the fold
 * invisible: rows move from one table to the other and no total changes.
 *
 * The grouping columns are the same ones a row carries, so nothing a promoter
 * can ask today stops being answerable — taps per sponsor, expands per bout,
 * views per fighter. What is lost is the *hour* and the individual session, and
 * both are deliberate: the report is a day's figures, and a session id that
 * outlived the visit it was made for would be the identifier this table has
 * never had.
 *
 * Rows are appended rather than merged, because a unique index over columns that
 * are mostly null does not do what it looks like it does in SQLite — NULLs are
 * distinct there, so an upsert would silently duplicate. Summing on read is
 * correct whichever way the rows arrive.
 *
 * `distinctSessions` is distinct sessions *within one day's group*, and summing
 * it across days is what "spectators" then means. A session is a sessionStorage
 * value that lasts one visit, so the only way to be counted twice is a tab left
 * open across midnight UTC. That is the one figure here that is an
 * approximation, and the day is the boundary the fold already had.
 */
export const analyticsDaily = sqliteTable(
  "analytics_daily",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    /**
     * Calendar day in UTC, ISO `YYYY-MM-DD`, which is what a day is here for the
     * same reason `events.date` is text: it is a calendar fact rather than an
     * instant. UTC rather than the show's own evening because D1 has no
     * timezone and a fold that guessed one would be wrong for half the year.
     */
    day: text("day").notNull(),
    /** programme_open | bout_expand | tape_play | video_share | sponsor_tap | profile_view */
    kind: text("kind").notNull(),
    boutNumber: integer("bout_number"),
    fighterId: text("fighter_id"),
    sponsorId: text("sponsor_id"),
    count: integer("count").notNull(),
    distinctSessions: integer("distinct_sessions").notNull(),
  },
  (table) => [
    // The dashboard's two aggregations, exactly as they are on the table this
    // stands in front of. Reading a folded show must not become the scan the
    // fold was written to remove.
    index("analytics_daily_event_kind").on(table.eventId, table.kind),
  ],
);

/**
 * Fetched record pages, keyed by canonical URL.
 *
 * Caching is not an optimisation here, it is the good manners that keep this
 * defensible: one fighter's link should cost the source site one request no
 * matter how many times the form is reopened.
 */
export const importCache = sqliteTable(
  "import_cache",
  {
    url: text("url").primaryKey(),
    source: text("source").notNull(),
    /** JSON ImportedTape, or null when the page parsed to nothing useful. */
    payload: text("payload"),
    /**
     * Who caused the last fetch of this page — `promoter:<id>` from the card
     * editor, `event:<id>` from a fighter's questionnaire. The hourly ceiling is
     * counted off this table, and counting it across everybody meant one busy
     * promoter could pause every other promoter's lookups. See lib/record-import.
     */
    scope: text("scope"),
    fetchedAt: integer("fetched_at").notNull(),
  },
  // The importer counts the last hour's fetches before it makes another one and
  // prunes anything older than a month on the way past, so both questions have to
  // stay cheap however many rows have accumulated. The count is per scope now,
  // which is a different index from the prune's.
  (table) => [
    index("import_cache_fetched_at").on(table.fetchedAt),
    index("import_cache_scope").on(table.scope, table.fetchedAt),
  ],
);

import { describe, expect, it } from "vitest";
import {
  ACCOUNT_COPY,
  ACTION_ERRORS,
  ADD_BOUT,
  addTheseBouts,
  APP_ERROR,
  boutCountLabel,
  boutsOffLabel,
  chaseHeading,
  chaseNote,
  confirmedReadyMessage,
  countdown,
  CONFIRMED_CLIP,
  CONFIRMED_SETTING,
  CONFIRMED_STRINGS,
  CONSENT_COPY_STRINGS,
  EMPTY_CARD_EDITOR,
  EMPTY_DASHBOARD,
  EMPTY_PROGRAMME,
  EMPTY_SPONSORS,
  fewerLossesEdge,
  FIGHTER_IMPORT,
  FIGHTER_MATCH,
  FIGHTER_PROFILE,
  FIRST_SHOW,
  GALLERY,
  GETTING_STARTED,
  howLongAgo,
  INVITE_CHANNEL,
  INVITE_SHARE,
  INVITE_STATE,
  listedBoutCount,
  LOGIN_COPY,
  NO_SHOWCASE,
  NOT_FOUND,
  NOTHING_SENT,
  PAGE_ERROR,
  HERO,
  PITCH,
  PREVIOUS_SHOWS,
  PRIVACY,
  PROGRAMME_NOT_FOUND,
  programmeLinkNote,
  RECORD_IMPORT,
  REMOVAL,
  RENDER_AGAIN,
  RENDER_SECTION,
  RENDER_STATE_COPY,
  renderStateCopy,
  renderCountLabel,
  RESET_COPY,
  RETURNING_FIGHTER,
  shareCountLabel,
  SHEET_ADDED,
  SHEET_IMPORT,
  SHOW_NOT_FOUND,
  SHOWS,
  SHOWS_LINK,
  SHOWS_META,
  slotsAvailableNote,
  sponsorNote,
  sponsorTapNote,
  PHOTO_GUIDE,
  PHOTO_GUIDE_STRINGS,
  PHOTO_QUALITY,
  PHOTO_QUALITY_STRINGS,
  TIDY,
  TIDY_STRINGS,
  photoIssueLine,
  STYLISED,
  tableCardNote,
  tapeForEveryBout,
  UNDER_AGE,
  VIDEO_SHARE,
  videoReadyMessage,
  videoSentNote,
  winsEdge,
  WITHDRAWN,
  REPORT_COPY,
} from "@/lib/copy";
import { PASSWORD_MIN_LENGTH } from "@/lib/auth";
import { CONSENT_TEXT, MINIMUM_AGE } from "@/lib/consent";

/**
 * A show can be published before its running order goes in, so every one of
 * these is a sentence a real promoter can reach on their first afternoon with
 * the product. The crash that used to happen there is fixed; what these cover is
 * the copy, which went on interpolating the count and told the reader there was
 * "a tale of the tape for all 0 bouts" and to tap one of them.
 *
 * The rule is that no zero-bout string may state a count of bouts or fighters,
 * and none of them may invite the reader to do something to a bout that is not
 * there.
 */

const EMPTY_STRINGS = [
  programmeLinkNote(0),
  tapeForEveryBout(0),
  chaseNote(0, 0),
  sponsorNote(0, 0),
  tableCardNote(0),
  sponsorTapNote(0),
  boutCountLabel(0),
  EMPTY_PROGRAMME.heading,
  EMPTY_PROGRAMME.body,
  EMPTY_PROGRAMME.promoter,
  EMPTY_DASHBOARD.heading,
  EMPTY_DASHBOARD.body,
  EMPTY_CARD_EDITOR,
  NO_SHOWCASE.heading,
  NO_SHOWCASE.body,
  NO_SHOWCASE.action,
  // The first-run copy is every bit as much a zero-bout string as the rest: a
  // promoter reads all of it on an account and a card with nothing on either.
  FIRST_SHOW.heading,
  FIRST_SHOW.lead,
  GETTING_STARTED.heading,
  GETTING_STARTED.note,
  ...Object.values(GETTING_STARTED.steps).flatMap((s) => [s.label, s.body, s.action]),
  NOTHING_SENT,
  EMPTY_SPONSORS,
  RENDER_SECTION.empty,
  slotsAvailableNote(0),
];

const WITHDRAWN_STRINGS = Object.values(WITHDRAWN);

const IMPORT_STRINGS = Object.values(RECORD_IMPORT);

const RENDER_STRINGS = [
  RENDER_SECTION.heading,
  RENDER_SECTION.body,
  RENDER_AGAIN,
  ...Object.values(RENDER_STATE_COPY).flatMap((state) => [state.label, state.note]),
];

describe("the zero-bout copy", () => {
  it("never counts nothing", () => {
    for (const line of EMPTY_STRINGS) {
      expect(line).not.toMatch(/\b0\b/);
      expect(line).not.toMatch(/\bno\s+0\b/i);
    }
  });

  it("never asks the reader to tap a bout that is not there", () => {
    for (const line of EMPTY_STRINGS) {
      expect(line.toLowerCase()).not.toContain("tap any bout");
    }
  });

  /** The same three rules the nudge message is held to. */
  it("keeps the established tone", () => {
    for (const line of EMPTY_STRINGS) {
      expect(line).not.toMatch(/\bpaper\b|\bprint(ed|s)? programme/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      // American spellings and exclamation marks both read as somebody else's product.
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
    }
  });

  it("reads as a sentence, not as a placeholder", () => {
    for (const line of EMPTY_STRINGS) {
      expect(line.trim()).toBe(line);
      expect(line.length).toBeGreaterThan(10);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });
});

describe("boutCountLabel", () => {
  it("says what is there", () => {
    expect(boutCountLabel(15)).toBe("15 bouts");
    expect(boutCountLabel(1)).toBe("1 bout");
  });

  it("says there is nothing there rather than heading a running order 0 BOUTS", () => {
    expect(boutCountLabel(0)).toBe("No bouts yet");
    expect(boutCountLabel(-1)).toBe("No bouts yet");
  });
});

describe("programmeLinkNote", () => {
  it("invites the tap only where there is something to tap", () => {
    expect(programmeLinkNote(15)).toContain("Tap any bout");
    expect(programmeLinkNote(0)).toBe("The running order is not up yet.");
  });
});

describe("tapeForEveryBout", () => {
  it("counts the bouts on a card that has them", () => {
    expect(tapeForEveryBout(15)).toBe("a tale of the tape for all 15 bouts");
  });

  it("drops the count rather than promising nothing", () => {
    expect(tapeForEveryBout(0)).toBe("a tale of the tape for every bout on it");
  });
});

/**
 * The countdown on the promoter's own screens.
 *
 * `daysUntilShow` goes negative the morning after — a promoter's last show stays
 * on their list and the showcase is whatever was named — and three screens
 * printed it straight, so a card that had run read "-27" over "DAYS TO GO". The
 * video's own countdown had refused to do this since it was written
 * (`daysToGoLabel` in lib/promo.ts); the app's screens had been left out of it.
 */
describe("countdown", () => {
  it("counts the days while there are days", () => {
    expect(countdown(14)).toEqual({ value: "14", label: "Days to go" });
    expect(countdown(1)).toEqual({ value: "1", label: "Day to go" });
  });

  it("names the day rather than counting nought of them", () => {
    expect(countdown(0)).toEqual({ value: "Today", label: "Show day" });
  });

  it("counts forwards from a show that has run, rather than backwards to it", () => {
    expect(countdown(-1)).toEqual({ value: "1", label: "Day ago" });
    expect(countdown(-27)).toEqual({ value: "27", label: "Days ago" });
  });

  it("never prints a minus sign or a nought", () => {
    for (const days of [-90, -2, -1, 0, 1, 2, 90]) {
      const { value, label } = countdown(days);
      expect(value).not.toMatch(/-/);
      expect(value).not.toBe("0");
      expect(label).not.toMatch(/\b0\b|-/);
      expect(label.trim()).toBe(label);
    }
  });
});

describe("chaseHeading", () => {
  it("counts the days out while there are days out", () => {
    expect(chaseHeading(14)).toBe("14 days out, you know exactly who has not sent theirs");
  });

  it("makes the argument without a figure once there is no figure to make it with", () => {
    for (const days of [1, 0, -1, -40]) {
      expect(chaseHeading(days)).not.toMatch(/-\d|\b0\b/);
      expect(chaseHeading(days)).toContain("who has not sent theirs");
    }
  });

  /** The same rule the nudge is held to: it is about the promoter's own view. */
  it("never uses a gendered pronoun", () => {
    for (const days of [14, 1, 0, -1]) {
      expect(chaseHeading(days)).not.toMatch(/\b(he|she|him|her|hers|his)\b/i);
    }
  });
});

describe("chaseNote", () => {
  it("counts who is outstanding out of who is on the card", () => {
    expect(chaseNote(21, 30)).toContain("21 of the 30 fighters");
  });

  it("does not report nobody out of nobody", () => {
    expect(chaseNote(0, 0)).not.toMatch(/\d/);
    expect(chaseNote(0, 0)).toContain("no running order");
  });
});

describe("sponsorNote", () => {
  it("splits sold from unsold", () => {
    expect(sponsorNote(4, 15)).toBe("4 of the 15 bout slots sold, 11 still available");
  });

  it("describes the slot rather than counting it on an empty card", () => {
    expect(sponsorNote(0, 0)).toContain("ready to sell");
    expect(sponsorNote(0, 0)).not.toMatch(/\d/);
  });
});

describe("tableCardNote", () => {
  it("counts the bouts on the printed card where it can", () => {
    expect(tableCardNote(15)).toContain("All 15 bouts.");
  });

  /**
   * The card is printed today and read at the venue, so with no running order in
   * yet it promises the whole card rather than counting what is on it now.
   */
  it("promises the running order rather than counting it", () => {
    expect(tableCardNote(0)).toContain("The whole running order.");
    expect(tableCardNote(0)).toContain("tale of the tape");
  });
});

describe("sponsorTapNote", () => {
  it("agrees with itself about one sponsor and several", () => {
    expect(sponsorTapNote(1)).toBe("Across 1 sponsor");
    expect(sponsorTapNote(4)).toBe("Across 4 sponsors");
  });

  it("says nothing has been tapped rather than counting across none", () => {
    expect(sponsorTapNote(0)).toBe("No sponsor has been tapped yet");
  });
});

/**
 * The record row's edge is read out with both fighters standing in the room, so
 * it says the size of the gap and nothing about the fighter on the other side of
 * it. The row only asks for one where there genuinely is one, so neither of
 * these is ever handed a nought.
 */
describe("the record edge", () => {
  it("agrees with itself about one and several", () => {
    expect(winsEdge(1)).toBe("+1 win");
    expect(winsEdge(7)).toBe("+7 wins");
    expect(fewerLossesEdge(1)).toBe("1 fewer loss");
    expect(fewerLossesEdge(2)).toBe("2 fewer losses");
  });

  it("states the gap without characterising the other fighter", () => {
    for (const line of [winsEdge(3), fewerLossesEdge(3)]) {
      expect(line).not.toMatch(/loser|worse|weak|only|just|!/i);
      expect(line).not.toMatch(/organiz|customiz|color\b/i);
      expect(line.trim()).toBe(line);
    }
  });
});

/**
 * `/f/demo` already handled this well — "Nothing to preview yet … has no bouts
 * on it yet, so there is no fighter to open the form as." The two empty states
 * added here are held to the same register: what the state is, and what fills
 * it.
 */
describe("the empty states", () => {
  it("says what would be there and what puts it there", () => {
    expect(EMPTY_PROGRAMME.body).toContain("running order");
    expect(EMPTY_PROGRAMME.body).toContain("tale of the tape");
    expect(EMPTY_DASHBOARD.body).toContain("running order");
    expect(EMPTY_DASHBOARD.body).toContain("invite link");
    // The sentence that stands in for the list points at the form that fills
    // it, which is directly under it once the event details above are shut.
    expect(EMPTY_CARD_EDITOR).toContain("first bout");
    expect(EMPTY_CARD_EDITOR).toContain("below");
    expect(EMPTY_SPONSORS).toContain("Add one");
    expect(RENDER_SECTION.empty).toContain("photographs");
  });

  it("does not tell a spectator whose fault the empty card is", () => {
    expect(EMPTY_PROGRAMME.body).not.toMatch(/promoter|they have not|has not been/i);
  });
});

/**
 * A promoter's first five minutes.
 *
 * Accounts are made by an operator, so nobody arrives here having chosen to and
 * nobody has been walked through it. These are the only sentences in the product
 * that tell somebody what to do next, which makes them the ones most likely to
 * drift into promising how long it takes or into counting a card that has
 * nothing on it. They are in EMPTY_STRINGS above for exactly that reason; what
 * is here is that each one says its own step and stays in its own order.
 */
describe("the first-run copy", () => {
  it("names the form the promoter is looking at, not the step after it", () => {
    expect(FIRST_SHOW.lead).toMatch(/name and a date/);
    // The line it replaced sent a promoter with no show to put a running order
    // into a form that asks for a venue and a door time.
    expect(FIRST_SHOW.lead).not.toMatch(/running order in below|put a running order in/i);
  });

  it("keeps the three steps in the order they have to happen in", () => {
    const { bouts, invites, publish } = GETTING_STARTED.steps;
    expect(bouts.body).toMatch(/invite link/);
    expect(invites.body).toMatch(/chase list/);
    expect(publish.body).toMatch(/programme/);
    // Each step's action is a verb the promoter is about to do, not a
    // description of what the software will do for them.
    for (const step of [bouts, invites, publish]) {
      expect(step.action.length).toBeLessThan(30);
      expect(step.action).not.toMatch(/we |our |automatic/i);
    }
  });

  it("says why the strip will not be there next month", () => {
    expect(GETTING_STARTED.note).toMatch(/published/i);
  });

  /** It is the ordinary state of a card entered this morning, not a lapse. */
  it("reports the unsent state without making it a failing", () => {
    expect(NOTHING_SENT).not.toMatch(/still|yet to|overdue|behind|chase them/i);
    expect(NOTHING_SENT).toMatch(/send one/i);
  });
});

/**
 * The pitch page's first screen.
 *
 * These are the sentences that get repeated in a meeting, which makes them the
 * ones where an unverifiable claim does the most damage — the fabricated "last
 * show" figures were the most dangerous thing in the demo for exactly that
 * reason. Each of the three differences has to be something the reader can go
 * and check on this instance, and none of them may promise a duration, invent a
 * figure or characterise a competitor.
 */
describe("the pitch", () => {
  const PITCH_STRINGS = [
    PITCH.free,
    PITCH.signIn,
    PITCH.howToGetAnAccount,
    ...PITCH.differences.flatMap((d) => [d.label, d.body]),
    ...Object.values(HERO),
  ];

  it("says the price plainly and does not argue with itself about it", () => {
    expect(PITCH.free).toMatch(/free for promoters/i);
    expect(PITCH.free.length).toBeLessThan(120);
    expect(PITCH.free).not.toMatch(/only|just|as little|from £|trial|limited/i);
  });

  it("names the three differences rather than describing a digital programme", () => {
    const [own, video, sponsors] = PITCH.differences;
    expect(own.body).toMatch(/their own|they sent/i);
    expect(video.body).toMatch(/each bout|every bout/i);
    expect(sponsors.body).toMatch(/count/i);
  });

  /**
   * There is no self-serve signup, so the page has to say who makes an account.
   * It must not name an address: an invented one is worse than sending somebody
   * back to the person who showed them this, and there is no contact route in
   * the repository for it to point at.
   */
  /**
   * The first phone screen holds one headline, one line, the price and two
   * buttons. A line that grows into a paragraph pushes the buttons below the
   * fold, which is what the page was rebuilt to stop.
   */
  it("keeps the first screen to a headline, one line, the price and two ways in", () => {
    expect(HERO.headline.length).toBeLessThan(48);
    expect(HERO.line.length).toBeLessThan(130);
    expect(HERO.line).toMatch(/whole card/i);
    expect(HERO.line).toMatch(/every bout/i);
    expect(HERO.free).toMatch(/^free for promoters$/i);
    for (const button of [HERO.live, HERO.watch, PITCH.signIn]) {
      expect(button.length).toBeLessThan(24);
    }
  });

  it("says how to get an account without inventing somewhere to write to", () => {
    expect(PITCH.howToGetAnAccount).toMatch(/no sign-up form/i);
    expect(PITCH.howToGetAnAccount).not.toMatch(/@|mailto:|https?:/i);
  });

  it("keeps the established tone and claims nothing it cannot show", () => {
    for (const line of PITCH_STRINGS) {
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
      expect(line).not.toMatch(/\b(he|she|him|her|his)\b/i);
      // No figure that is not counted from a real card, and no competitor.
      expect(line).not.toMatch(/\d+\s*%|\bmyfightcard\b|\brivals?\b/i);
      expect(line.trim()).toBe(line);
    }
  });
});

/**
 * The sign-in form, read by somebody using the product for the first time with
 * two things from an operator and no idea which goes in the first box. It is
 * also the one page in the promoter's side that anybody can open, so nothing on
 * it may name a real promoter.
 */
describe("the sign-in copy", () => {
  it("says what goes in the first box", () => {
    expect(LOGIN_COPY.slugHint).toMatch(/short name/i);
    expect(LOGIN_COPY.slugHint).toMatch(/set up|given/i);
  });

  it("prompts with nothing that is a real promoter on the instance", () => {
    expect(LOGIN_COPY.slugPlaceholder).not.toMatch(/cage|county/i);
  });

  /** There is no reset form to link to, so it says who mints one. */
  it("gives somebody locked out a route that exists", () => {
    expect(LOGIN_COPY.lockedOut).toMatch(/set the account up/i);
    expect(LOGIN_COPY.lockedOut).not.toMatch(/forgot|click here|link below/i);
  });

  it("does not blame the reader for being locked out", () => {
    for (const line of Object.values(LOGIN_COPY)) {
      expect(line).not.toMatch(/\b(he|she|him|her|his)\b/i);
      expect(line).not.toMatch(/\bfault\b|\byou forgot\b|\binvalid\b/i);
    }
  });
});

describe("slotsAvailableNote", () => {
  it("agrees with itself about one slot and several", () => {
    expect(slotsAvailableNote(1)).toBe("1 slot still available");
    expect(slotsAvailableNote(11)).toBe("11 slots still available");
  });

  /** A sold-out card is the good news, so it is not reported as nought left. */
  it("says the card is sold out rather than counting no slots", () => {
    expect(slotsAvailableNote(0)).toBe("Every slot on the card is sold");
    expect(slotsAvailableNote(0)).not.toMatch(/\d/);
  });
});

/**
 * The shop window with nothing in it. This stopped being a fresh-database
 * curiosity when the demo became one named show: an instance with SHOWCASE_SLUG
 * unset, or pointed at a show that is still a draft, has a pitch to make and no
 * card to open, and the pitch is still true without one.
 */
describe("the pitch with no showcase", () => {
  it("says what is missing and what would fill it", () => {
    expect(NO_SHOWCASE.body).toContain("SHOWCASE_SLUG");
    expect(NO_SHOWCASE.body).toContain("published show");
    expect(NO_SHOWCASE.action).toContain("sign in");
  });

  /**
   * It is read by whoever is standing the instance up, and there is no promoter
   * yet to have got anything wrong. It reports a state.
   */
  it("does not read as a fault", () => {
    for (const line of [NO_SHOWCASE.heading, NO_SHOWCASE.body, NO_SHOWCASE.action]) {
      expect(line).not.toMatch(/\bfault\b|\berror\b|\bmissing show\b|\bnobody has\b/i);
      expect(line).not.toMatch(/\b(he|she|him|her|his)\b/i);
    }
  });

  /** It replaces the card, not the argument, so it must not restate the pitch. */
  it("keeps to what it is for", () => {
    expect(NO_SHOWCASE.body.length).toBeLessThan(300);
    expect(NO_SHOWCASE.heading).not.toMatch(/EventIQ/);
  });
});

/**
 * The error copy, held to the same rules and to two more.
 *
 * An error message is where "never shame a promoter or a fighter" is hardest to
 * keep, because the shortest way to say what happened is usually to say what
 * somebody did. It is also the copy nobody reads by eye: a promoter sees these
 * on a bad afternoon and a fighter sees them once, in a car park, and neither of
 * them is going to report that the wording was off.
 *
 * The gendered-pronoun rule is the same one the nudge message is held to
 * (HANDOVER bug 10). It caught "has already sent his" on a card with four
 * women's bouts, and an error message naming a fighter is exactly where it would
 * come back.
 */

const ERROR_STRINGS = [
  PAGE_ERROR.heading,
  PAGE_ERROR.body,
  PAGE_ERROR.retry,
  APP_ERROR.heading,
  APP_ERROR.body,
  APP_ERROR.retry,
  NOT_FOUND.heading,
  NOT_FOUND.body,
  NOT_FOUND.action,
  PROGRAMME_NOT_FOUND.heading,
  PROGRAMME_NOT_FOUND.body,
  SHOW_NOT_FOUND.heading,
  SHOW_NOT_FOUND.body,
  SHOW_NOT_FOUND.action,
  ...Object.values(ACTION_ERRORS),
];

describe("the error copy", () => {
  it("never uses a gendered pronoun", () => {
    for (const line of ERROR_STRINGS) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
    }
  });

  /**
   * Nothing here may hand the reader the blame. "You" is allowed — "you have
   * been signed out" is the plainest way to say it — but not attached to a
   * verdict on what they did.
   */
  it("never tells the reader whose fault it is", () => {
    for (const line of ERROR_STRINGS) {
      expect(line).not.toMatch(/\bfault\b|\bblame\b|\bsorry\b/i);
      expect(line).not.toMatch(/\byou (broke|failed|forgot|should)\b/i);
      expect(line).not.toMatch(/\binvalid\b|\billegal\b|\bincorrect\b|\bbad\b|\bmust not\b/i);
    }
  });

  /** The same three rules the nudge message and the zero-bout strings are held to. */
  it("keeps the established tone", () => {
    for (const line of ERROR_STRINGS) {
      expect(line).not.toMatch(/\bpaper\b|\bprint(ed|s)? programme/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
    }
  });

  /**
   * The underlying failure never reaches the screen. A promoter can do nothing
   * with "D1_ERROR", and naming a table or a binding on a page a spectator can
   * reach tells them about the inside of the application.
   */
  it("never names what actually broke", () => {
    for (const line of ERROR_STRINGS) {
      expect(line).not.toMatch(/D1|R2|SQL|sqlite|drizzle|token|cookie|binding|500|stack/i);
    }
  });

  it("reads as a sentence, not as a placeholder", () => {
    for (const line of ERROR_STRINGS) {
      expect(line.trim()).toBe(line);
      expect(line.length).toBeGreaterThan(4);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });
});

describe("the boundaries and the not-found pages", () => {
  it("say what to do next rather than only what happened", () => {
    expect(PAGE_ERROR.retry).toContain("Try again");
    expect(APP_ERROR.retry).toContain("Reload");
    expect(NOT_FOUND.action).toContain("Back");
    expect(SHOW_NOT_FOUND.action).toContain("Back");
  });

  /**
   * The programme's version has no way back, deliberately: a spectator holding a
   * link to an unpublished show has nowhere of ours to be sent, and sending them
   * to EventIQ's own pages from the promoter's programme is the branding rule in
   * lib/masthead.ts read backwards.
   */
  it("does not tell a spectator the promoter has done something wrong", () => {
    expect(PROGRAMME_NOT_FOUND.body).not.toMatch(/promoter has|they have not|has not been/i);
    expect(PROGRAMME_NOT_FOUND.body).toContain("not be published yet");
    expect(PROGRAMME_NOT_FOUND).not.toHaveProperty("action");
  });
});

describe("the action refusals", () => {
  /**
   * A show that is not this promoter's and one that does not exist answer with
   * the same sentence, so guessing another promoter's slug tells you nothing.
   * That property is in the action; this is the half of it that is copy.
   */
  it("says nothing about a show the promoter cannot see", () => {
    expect(ACTION_ERRORS.noSuchShow).not.toMatch(/another|someone else|belongs to|exist/i);
  });

  it("tells a signed-out promoter what to do about it", () => {
    expect(ACTION_ERRORS.signedOut).toContain("Sign in again");
  });

  /** The rule these exist to explain, said as a reason rather than as a refusal. */
  it("explains why a show name has to make an address", () => {
    expect(ACTION_ERRORS.showNameNeedsCharacters).toContain("because");
    expect(ACTION_ERRORS.showNameNeedsCharacters).toContain("address");
  });

  /** A fighter's typing is never in doubt, whatever the save did. */
  it("promises the fighter their answers are still there", () => {
    expect(ACTION_ERRORS.profileNotSaved).toContain("still on the page");
    expect(ACTION_ERRORS.profileNotSubmitted).toContain("still here");
    expect(ACTION_ERRORS.autosaveOffline).toContain("try again as you type");
  });
});

/**
 * The withdrawal copy.
 *
 * Withdrawals happen on every amateur card and none of them are the product's
 * business, so these lines are held to the same rules as everything else plus
 * one of their own: nothing here may read as a fault, and nothing may name or
 * characterise the fighter who came off. A promoter marking a bout off on the
 * morning of the show is doing the right thing, and the screen should not make
 * it feel like an admission.
 */
describe("the withdrawal copy", () => {
  it("keeps the established tone", () => {
    for (const line of WITHDRAWN_STRINGS) {
      expect(line).not.toMatch(/\bpaper\b|\bprint(ed|s)? programme/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
      expect(line.trim()).toBe(line);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });

  it("never uses a gendered pronoun or blames anybody", () => {
    for (const line of WITHDRAWN_STRINGS) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
      expect(line).not.toMatch(/\bfault\b|\bblame\b|\bsorry\b|\bcancelled\b/i);
      expect(line).not.toMatch(/pulled out|dropped out|no.show|let (you|us) down/i);
    }
  });

  /**
   * The reason a promoter would otherwise delete the bout, said out loud: the
   * sponsor placement was sold and the bout's figures are keyed on its number.
   */
  it("says what a withdrawal keeps", () => {
    expect(WITHDRAWN.editorNote).toContain("number");
    expect(WITHDRAWN.editorNote).toContain("sponsor");
    expect(WITHDRAWN.editorNote).toContain("can go back on");
  });

  /** The rest of the card is fine, and a spectator should be told that plainly. */
  it("tells a spectator the rest of the card is unchanged", () => {
    expect(WITHDRAWN.note).toContain("rest of the running order");
  });
});

/**
 * The card editor's record importer.
 *
 * This is the promoter filling in the fighters who never replied, which makes it
 * the copy most likely to slip into saying so. The rule the whole product keeps
 * is that a blank profile is a state and not a fault, and it applies to what is
 * said *about* a fighter as much as to what is said to one.
 */
describe("the record importer copy", () => {
  it("keeps the established tone", () => {
    for (const line of IMPORT_STRINGS) {
      expect(line).not.toMatch(/\bpaper\b|\bprint(ed|s)? programme/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
      expect(line.trim()).toBe(line);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });

  it("never says a fighter has not answered", () => {
    for (const line of IMPORT_STRINGS) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
      expect(line).not.toMatch(/ignor|never repl|has not sent|lazy|chase them/i);
    }
  });

  /**
   * The one thing it must not do is present an imported number as a fact.
   * Amateur records go stale, and a programme that misstates one in front of a
   * room that knows better is worse than one that says nothing.
   */
  it("says the numbers are the promoter's to confirm", () => {
    expect(RECORD_IMPORT.caution).toMatch(/out of date/i);
    expect(RECORD_IMPORT.caution).toMatch(/confirm/i);
    expect(RECORD_IMPORT.blurb).toMatch(/before anything is saved/i);
  });

  /** Anything a person typed wins, and the box says so before it is pressed. */
  it("promises to fill only what is empty", () => {
    expect(RECORD_IMPORT.blurb).toMatch(/only the boxes that are still empty/i);
    expect(RECORD_IMPORT.kept).toMatch(/already on the card/i);
  });

  /** A bad link is told what a good one looks like, never just that it failed. */
  it("shows what a working link looks like", () => {
    expect(RECORD_IMPORT.notAProfile).toContain("sherdog.com/fighter/");
  });
});

/**
 * The same importer on the fighter's own form.
 *
 * These were typed into components/Questionnaire.tsx rather than kept here, and
 * the one sentence nothing could test was the one that said "we'll pull your
 * record across" — the product speaks to a fighter as itself nowhere else on
 * that page, and there is no "we" for a fighter to have met.
 */
describe("the fighter's record importer copy", () => {
  const FIGHTER_IMPORT_STRINGS = Object.values(FIGHTER_IMPORT).filter(
    (value): value is string => typeof value === "string",
  );

  it("keeps the established tone", () => {
    for (const line of FIGHTER_IMPORT_STRINGS) {
      expect(line).not.toMatch(/\bpaper\b|\bprint(ed|s)? programme/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
      expect(line.trim()).toBe(line);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });

  /** There is no "we" here. The fighter is talking to a form, not to a company. */
  it("never speaks as us", () => {
    for (const line of FIGHTER_IMPORT_STRINGS) {
      expect(line).not.toMatch(/\bwe'?(ll|ve|re)?\b|\bour\b|\bus\b/i);
    }
  });

  /** A record off somebody else's page is never presented as settled. */
  it("says the numbers are the fighter's to confirm", () => {
    expect(FIGHTER_IMPORT.check).toMatch(/check it/i);
    expect(FIGHTER_IMPORT.caution).toMatch(/out of date/i);
    expect(FIGHTER_IMPORT.blurb).toMatch(/stays as you left it/i);
  });

  /** The box is a convenience, so a refusal points back at the boxes below it. */
  it("shows what a working link looks like and where to go without one", () => {
    expect(FIGHTER_IMPORT.notAProfile).toContain("sherdog.com/fighter/");
    expect(FIGHTER_IMPORT.notAProfile).toMatch(/boxes below/i);
  });

  it("names the profile it found, and says so where the page had no name on it", () => {
    expect(FIGHTER_IMPORT.found("Owen Pryce", "Sherdog")).toBe("Found Owen Pryce on Sherdog");
    expect(FIGHTER_IMPORT.found(undefined, "Sherdog")).toBe("Found a profile on Sherdog");
  });
});

/**
 * The gallery on the pitch page, which is five pictures of the demo and three
 * links into the card on display.
 *
 * The addresses used to be written against the demo's own slug, so on an
 * instance naming a different show — or none — the invitation to tap was three
 * links to a 404. The sentence is the half of that which is copy: no tap where
 * there is nothing to tap, the same rule `programmeLinkNote` keeps.
 */
describe("the gallery copy", () => {
  it("invites the tap only where there is somewhere for it to go", () => {
    expect(GALLERY.linked).toMatch(/tap any of them/i);
    expect(GALLERY.unlinked).not.toMatch(/tap|open|link/i);
  });

  it("says the pictures are of the real thing either way", () => {
    for (const line of [GALLERY.linked, GALLERY.unlinked]) {
      expect(line).toMatch(/not mockups/i);
      expect(line).not.toMatch(/\b0\b|undefined|!/);
    }
  });
});

/**
 * A clipboard the browser would not let us write to.
 *
 * Both of these say what to do instead, because a copy control is the one thing
 * in the product with nothing of its own to look at afterwards — which is how
 * bug 36 stayed invisible — and "that did not work" on its own leaves a promoter
 * with a message they still have to get into WhatsApp somehow.
 */
describe("the clipboard refusals", () => {
  it("says where the thing that would not copy still is", () => {
    expect(INVITE_SHARE.notCopied).toMatch(/link is in the box/i);
    expect(INVITE_SHARE.nudgeNotCopied).toMatch(/message is on the button/i);
    for (const line of [INVITE_SHARE.notCopied, INVITE_SHARE.nudgeNotCopied]) {
      expect(line).not.toMatch(/error|failed|!|browser settings/i);
    }
  });
});

/**
 * The two sentences over the add-bout form.
 *
 * A bout has two corners, and everywhere else in the product says so. The line
 * over an empty card said "both fighters", which is the same thing right up
 * until the same person is matched twice on one card.
 */
describe("the add-bout copy", () => {
  it("says corners, the way the rest of the product does", () => {
    for (const line of [ADD_BOUT.first, ADD_BOUT.another]) {
      expect(line).toMatch(/both corners/i);
      expect(line).not.toMatch(/both fighters/i);
      expect(line).toMatch(/invite link/i);
    }
  });

  it("tells a promoter with an empty card the least they have to type", () => {
    expect(ADD_BOUT.first).toMatch(/two names/i);
    expect(ADD_BOUT.first).toMatch(/later/i);
  });
});

/**
 * The sign-in page, which is the one screen a promoter sees before anything of
 * theirs is on it. Both of these were typed into the page.
 */
describe("the sign-in copy", () => {
  it("names what is behind the form rather than selling it", () => {
    expect(LOGIN_COPY.heading).toBe("Promoter sign in");
    expect(LOGIN_COPY.lead).toMatch(/chase list/i);
    expect(LOGIN_COPY.lead).not.toMatch(/!|best|easy|simply|just\b/i);
  });

  it("describes the sign-in page to a search result, not the pitch", () => {
    expect(LOGIN_COPY.description).toMatch(/sign in/i);
    expect(LOGIN_COPY.description).not.toMatch(/!|free|best|easy/i);
  });
});

describe("boutsOffLabel", () => {
  it("counts what has come off", () => {
    expect(boutsOffLabel(1)).toBe("1 off");
    expect(boutsOffLabel(3)).toBe("3 off");
  });

  /**
   * The zero-bout rule, in the one place it would be easiest to forget: most
   * cards lose nobody, and "0 off" on a card where nothing has happened is a
   * withdrawal on the promoter's screen that has not happened.
   */
  it("says nothing at all where nothing has come off", () => {
    expect(boutsOffLabel(0)).toBeNull();
    expect(boutsOffLabel(-1)).toBeNull();
  });
});

describe("the video panel", () => {
  it("keeps the established tone", () => {
    for (const line of RENDER_STRINGS) {
      expect(line).not.toMatch(/\bpaper\b|\bprint(ed|s)? programme/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
      expect(line.trim()).toBe(line);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });

  /**
   * Every state here is either a machine's schedule or a machine's failure, and
   * a promoter can do nothing about either. The one that would be easiest to get
   * wrong is the one where a render stopped: "your video failed" is a sentence
   * about somebody's fault, and it is not theirs.
   */
  it("never puts a machine's trouble on the promoter", () => {
    for (const line of RENDER_STRINGS) {
      expect(line).not.toMatch(/\byou(r)?\b/i);
      expect(line).not.toMatch(/error|broken|invalid|wrong/i);
    }
  });

  /** Nothing here can promise when a laptop or an hourly job will get to it. */
  it("does not promise when anything will be ready", () => {
    for (const line of RENDER_STRINGS) {
      expect(line).not.toMatch(/\bsoon\b|\bshortly\b|\bjust\b|\bquick(ly)?\b/i);
    }
  });

  /**
   * The thing a promoter most needs to know, and the reason the schema separates
   * the job from the video: a bout in trouble is still playing what it was
   * playing.
   */
  it("says the programme keeps the video it has", () => {
    expect(RENDER_STATE_COPY.failed.note).toMatch(/still there/i);
    expect(RENDER_STATE_COPY.stale.note).toMatch(/still plays/i);
    expect(RENDER_SECTION.body).toMatch(/stays there/i);
  });

  it("counts the videos that are of the card as it stands", () => {
    expect(renderCountLabel(4, 15)).toBe("4 of 15 up to date");
    expect(renderCountLabel(0, 0)).toBe("No bouts yet");
  });

  /**
   * A bout that is off never reaches the queue, so the panel must not report it
   * as a video somebody has yet to get round to. It is the same withdrawal the
   * programme and the card editor name, so it wears the same word, and it says
   * what would bring the bout back rather than anything about why it went.
   */
  it("says a withdrawn bout is off rather than calling its video unmade", () => {
    const withdrawn = RENDER_STATE_COPY.withdrawn;
    expect(withdrawn.label).toBe(WITHDRAWN.label);
    expect(withdrawn.note).not.toBe(RENDER_STATE_COPY.missing.note);
    expect(withdrawn.note).toMatch(/back on/i);
    expect(withdrawn.note).not.toMatch(/cancel|withdrew|because/i);
  });

  /**
   * A bout a machine already has is reported as such and not as something to
   * ask for again — the dashboard offers no "Render again" on those two — so
   * neither line may read as an instruction to press it.
   */
  it("reports a bout in flight rather than asking for it again", () => {
    for (const state of [RENDER_STATE_COPY.queued, RENDER_STATE_COPY.running]) {
      expect(state.note.toLowerCase()).not.toContain(RENDER_AGAIN.toLowerCase());
      expect(state.note).not.toMatch(/\bagain\b|\bask\b|\brequest\b/i);
    }
  });

  /**
   * "Render again" on a draft queued a row the hourly run never takes, because
   * it renders published shows only, and the panel said "Waiting its turn"
   * about a turn that was not coming.
   */
  it("says a queued video on a draft waits for the show to be published", () => {
    expect(renderStateCopy("queued", true)).toBe(RENDER_STATE_COPY.queued);
    const draft = renderStateCopy("queued", false);
    expect(draft.note).toMatch(/published/i);
    expect(draft.note).not.toMatch(/turn|minutes?|hours?|soon/i);
    expect(draft.note).not.toMatch(/\bagain\b|\bask\b|\brequest\b/i);
    // Every other state reads the same on a draft as on a published show.
    expect(renderStateCopy("current", false)).toBe(RENDER_STATE_COPY.current);
    expect(renderStateCopy("failed", false)).toBe(RENDER_STATE_COPY.failed);
  });
});

/**
 * The account copy: changing a password, and setting one from a link an operator
 * minted. Held to every rule the error copy is held to, with one carve-out that
 * is written down rather than left as a gap.
 *
 * The carve-out is duration. Nothing else in the product may say how long
 * anything takes, because those were promises about a machine or about the
 * promoter's afternoon and none of them were ours to make. How long a reset link
 * lasts is different in kind: it is a fact about a credential the reader is
 * holding, and there is no other way for them to find it out.
 */

/** The only two lines allowed to name a duration, and the reason is above. */
const DURATION_ALLOWED = [RESET_COPY.life, RESET_COPY.deadBody];

const ACCOUNT_STRINGS = [...Object.values(ACCOUNT_COPY), ...Object.values(RESET_COPY)];

describe("the account copy", () => {
  it("never uses a gendered pronoun", () => {
    for (const line of ACCOUNT_STRINGS) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
    }
  });

  /**
   * Forgetting a password is not a lapse and a wrong one is a typo before it is
   * anything else. This is the copy where "never shame the promoter" is easiest
   * to drop, because the shortest way to say what happened is to say what they
   * did.
   */
  it("never tells the promoter whose fault it is", () => {
    for (const line of ACCOUNT_STRINGS) {
      expect(line).not.toMatch(/\bfault\b|\bblame\b|\bsorry\b/i);
      expect(line).not.toMatch(/\byou (broke|failed|forgot|should)\b/i);
      expect(line).not.toMatch(/\binvalid\b|\billegal\b|\bincorrect\b|\bbad\b|\bmust not\b/i);
      expect(line).not.toMatch(/\bweak\b|\btoo simple\b|\bnot strong\b/i);
    }
  });

  it("keeps the established tone", () => {
    for (const line of ACCOUNT_STRINGS) {
      expect(line).not.toMatch(/\bpaper\b|\bprint(ed|s)? programme/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
      expect(line.trim()).toBe(line);
      expect(line.length).toBeGreaterThan(4);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });

  it("states a duration only where it is a fact the reader needs", () => {
    for (const line of ACCOUNT_STRINGS) {
      if (DURATION_ALLOWED.includes(line)) continue;
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
    }
    for (const line of DURATION_ALLOWED) expect(line).toContain("half an hour");
  });

  /** The same rule as the rest: what went wrong never names the inside of this. */
  it("never names what actually broke", () => {
    for (const line of ACCOUNT_STRINGS) {
      expect(line).not.toMatch(/D1|R2|SQL|sqlite|drizzle|token|cookie|binding|500|stack|hash/i);
    }
  });
});

describe("what the password rules say", () => {
  /**
   * A policy that says twelve and enforces ten is a refusal the promoter cannot
   * act on, and the two live in different files. This is the join.
   */
  it("agrees with the length the action enforces", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(ACCOUNT_COPY.hint).toContain("Twelve characters");
    expect(ACCOUNT_COPY.tooShort).toContain("twelve characters");
  });

  it("says length is all that is asked, rather than implying hidden rules", () => {
    expect(ACCOUNT_COPY.hint).toMatch(/nothing else is asked/i);
  });
});

describe("what the age rules say", () => {
  /**
   * The same join, for the other number a form refuses on. Both of these
   * sentences had "18" typed into them while the gate reads `MINIMUM_AGE`, so
   * moving the constant would have refused a fighter at one age and told them
   * another — a refusal they cannot act on, which is what the password test
   * above exists to prevent for the other number.
   */
  it("says the age the gate actually refuses at", () => {
    for (const sentence of [ACTION_ERRORS.underAge, UNDER_AGE.body, CONSENT_TEXT.age.hint]) {
      expect(sentence).toContain(`aged ${MINIMUM_AGE} and over`);
    }
  });
});

describe("what changing a password says it does", () => {
  /**
   * The revocation is the reason the column exists, and a promoter who does not
   * know it happened will not understand why their phone is asking them to sign
   * in again. Both pages have to say so.
   */
  it("tells the promoter the other devices are signed out", () => {
    expect(ACCOUNT_COPY.body).toMatch(/signs out everywhere else/i);
    expect(ACCOUNT_COPY.changed).toMatch(/signed out/i);
    expect(RESET_COPY.body).toMatch(/signs out everywhere/i);
  });

  /** And that the browser they are standing in front of is not one of them. */
  it("says this browser stays signed in", () => {
    expect(ACCOUNT_COPY.body).toContain("This browser stays signed in");
  });

  /**
   * A link that expired and one somebody has already spent answer alike, because
   * the holder does the same thing about either: ask for another.
   */
  it("says what to do about a link that will not open", () => {
    expect(RESET_COPY.deadBody).toMatch(/make another|another/i);
    expect(RESET_COPY.deadBody).not.toMatch(/expired at|already used by/i);
  });
});

/**
 * The consent, removal and privacy copy.
 *
 * Held to the same rules as everything else, and to two more that only matter
 * here. Asking for your details back is not a failing, so nothing may read as
 * though it were; and generated artwork is never a picture of anybody, so
 * nothing may call it one. The second is the sponsor-artwork rule — a real
 * business's name is never set by a model — applied to a face.
 */
describe("the consent and privacy copy", () => {
  it("keeps the established tone", () => {
    for (const line of CONSENT_COPY_STRINGS) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
      expect(line).not.toMatch(/\bfault\b|\bblame\b|\bsorry\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line.trim()).toBe(line);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });

  it("never suggests that asking for your details back is a problem", () => {
    for (const line of CONSENT_COPY_STRINGS) {
      expect(line).not.toMatch(/are you sure|permanent(ly)?|cannot be undone|warning|careful/i);
      expect(line).not.toMatch(/\bregret\b|\bunfortunately\b|\bonly if\b/i);
    }
  });

  /** A notice that claims a review it has not had is worse than no notice. */
  it("claims no legal review", () => {
    for (const line of CONSENT_COPY_STRINGS) {
      expect(line).not.toMatch(/lawyer|solicitor|reviewed by|legally|guarantee|compliant|GDPR/i);
    }
  });

  it("does not put the words controller or processor in front of a fighter", () => {
    for (const line of CONSENT_COPY_STRINGS) {
      expect(line).not.toMatch(/\bdata controller\b|\bdata processor\b|\bdata subject\b/i);
    }
  });
});

describe("the removal control", () => {
  /**
   * Two presses, and the second one says what it does rather than answering a
   * question. It also has to say what stays: a fighter told "everything" who
   * then finds their name on the running order has been told something untrue.
   */
  it("says what goes and what stays", () => {
    expect(REMOVAL.body).toContain("photograph");
    expect(REMOVAL.stays.toLowerCase()).toContain("name");
    expect(REMOVAL.stays.toLowerCase()).toContain("gym");
    expect(REMOVAL.confirm).not.toBe(REMOVAL.start);
    expect(REMOVAL.cancel.toLowerCase()).toContain("keep");
  });

  it("tells a fighter what is true afterwards", () => {
    expect(REMOVAL.done.body).toMatch(/no longer opens/i);
    expect(REMOVAL.done.body).toMatch(/new one/i);
  });
});

describe("the stylised portrait copy", () => {
  /**
   * The whole point of the wording. Real photographs are the default, the result
   * is artwork, and nothing is published before the fighter has looked at it.
   */
  it("never presents the result as a picture of anybody", () => {
    const all = Object.values(STYLISED).join(" ").toLowerCase();
    expect(all).toContain("artwork");
    expect(all).toContain("rather than a photograph");
    expect(all).toContain("optional");
    expect(STYLISED.preview.toLowerCase()).toContain("nothing is published");
  });

  it("says the photograph is what happens otherwise", () => {
    expect(STYLISED.hint.toLowerCase()).toContain("photograph you sent");
    expect(STYLISED.discarded.toLowerCase()).toContain("photograph");
  });
});

describe("the privacy notice", () => {
  it("covers what a fighter needs to know before they tick anything", () => {
    const all = [PRIVACY.intro, ...PRIVACY.sections.map((s) => s.body)].join(" ").toLowerCase();
    for (const want of [
      "promoter",
      "photograph",
      "programme",
      "video",
      "sponsors",
      "180 days",
      "removed",
    ]) {
      expect(all).toContain(want);
    }
  });

  it("says who decides and who only stores it", () => {
    const responsible = PRIVACY.sections[0];
    expect(responsible.body).toMatch(/promoter/i);
    expect(responsible.body).toMatch(/EventIQ/);
  });

  it("points every request at somebody a fighter can actually reach", () => {
    const asking = PRIVACY.sections[PRIVACY.sections.length - 1];
    expect(asking.heading.toLowerCase()).toContain("how to ask");
    expect(asking.body).toMatch(/promoter/i);
  });

  it("does not promise the fighter anything it has no way of doing", () => {
    expect(UNDER_AGE.body).toMatch(/parent or guardian/i);
    expect(UNDER_AGE.body).not.toMatch(/we will|we can/i);
  });
});

/**
 * The share controls and what the dashboard says about a link that will not
 * open. Held to the same rules as everything else here, and to one of its own:
 * nothing on this list may say anything about the fighter. A promoter reading
 * "they have not opened it" beside a Send button is being handed a verdict on
 * somebody who may simply not have been sent it yet.
 */
const INVITE_STRINGS = [
  INVITE_SHARE.note,
  INVITE_SHARE.whatsapp,
  INVITE_SHARE.sms,
  INVITE_SHARE.copy,
  INVITE_SHARE.regenerate,
  INVITE_SHARE.regenerateHint,
  INVITE_SHARE.revoke,
  INVITE_SHARE.revokeHint,
  ...Object.values(INVITE_STATE),
  ...Object.values(INVITE_CHANNEL).filter(Boolean),
];

describe("the invite copy", () => {
  it("never uses a gendered pronoun", () => {
    for (const line of INVITE_STRINGS) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
    }
  });

  it("keeps the established tone", () => {
    for (const line of INVITE_STRINGS) {
      expect(line).not.toMatch(/\bpaper\b|\bprint(ed|s)? programme/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
    }
  });

  /** Nothing here is a remark about the fighter, and nothing blames the promoter. */
  it("says what the control does and nothing about anybody", () => {
    for (const line of INVITE_STRINGS) {
      expect(line).not.toMatch(/\bfault\b|\bblame\b|\bignor(ed|ing)\b|\blazy\b/i);
      expect(line).not.toMatch(/\binvalid\b|\billegal\b|\bincorrect\b|\bbad\b/i);
    }
  });

  it("reads as a sentence, not as a placeholder", () => {
    for (const line of INVITE_STRINGS) {
      expect(line.trim()).toBe(line);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });

  /**
   * A promoter who cannot tell "New link" from "Revoke link" will press the
   * wrong one, and one of them leaves a fighter with no way in at all.
   */
  it("distinguishes issuing a new link from stopping this one", () => {
    expect(INVITE_SHARE.regenerateHint).toMatch(/new link/i);
    expect(INVITE_SHARE.revokeHint).toMatch(/without/i);
    expect(INVITE_SHARE.revokeHint).not.toMatch(/issues a new/i);
  });
});

/**
 * A fighter who has been here before: the matching panel, the questionnaire's
 * second time round, and the list of shows on a fighter's own page.
 *
 * These carry two risks the rest of the copy does not. The panel is read while
 * a promoter is about to do something irreversible to two people's profiles, so
 * it has to say what each choice does rather than which one is likely; and the
 * returning fighter's heading is the one sentence in the product that mentions
 * something somebody did months ago, which is exactly where "you still haven't"
 * creeps in.
 */
const RETURNING_STRINGS = [
  FIGHTER_MATCH.heading("Owen Pryce"),
  FIGHTER_MATCH.body,
  FIGHTER_MATCH.same,
  FIGHTER_MATCH.different,
  FIGHTER_MATCH.noShow,
  FIGHTER_MATCH.noRecord,
  FIGHTER_MATCH.lastShow("Cage County 11", "16 May"),
  FIGHTER_MATCH.elsewhere,
  FIGHTER_MATCH.looking,
  RETURNING_FIGHTER.heading("Owen Pryce", "Cage County 12"),
  RETURNING_FIGHTER.body("Cage County 11"),
  RETURNING_FIGHTER.photo,
  PREVIOUS_SHOWS.heading,
  PREVIOUS_SHOWS.withdrawn,
  PREVIOUS_SHOWS.video,
  PREVIOUS_SHOWS.profile,
  FIGHTER_PROFILE.current("Cage County 12"),
  FIGHTER_PROFILE.intro(1),
  FIGHTER_PROFILE.intro(4),
  ACTION_ERRORS.cornerNeedsAnAnswer,
  ACTION_ERRORS.matchOutOfDate,
  ACTION_ERRORS.cornerAlreadyOnCard,
  ACTION_ERRORS.bothCornersOneFighter,
];

describe("the returning-fighter copy", () => {
  it("never uses a gendered pronoun", () => {
    for (const line of RETURNING_STRINGS) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
    }
  });

  it("keeps the established tone", () => {
    for (const line of RETURNING_STRINGS) {
      expect(line).not.toMatch(/\bpaper\b|\bprint(ed|s)? programme/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
      expect(line.trim()).toBe(line);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });

  /**
   * Nobody is at fault for having a common name, and a promoter about to make
   * this choice is not being warned about a mistake they have not made.
   */
  it("asks the question without characterising anybody", () => {
    for (const line of RETURNING_STRINGS) {
      expect(line).not.toMatch(/duplicate|mistake|wrong|careful|warning|fault|blame/i);
      expect(line).not.toMatch(/\bmerge\b/i);
    }
  });

  /** Both choices are stated, because the panel is a question and not a nudge. */
  it("says what each choice does", () => {
    expect(FIGHTER_MATCH.body).toMatch(/same fighter/i);
    expect(FIGHTER_MATCH.body).toMatch(/different person/i);
    expect(FIGHTER_MATCH.body).toMatch(/confirm/i);
  });

  /**
   * The cross-promotion note is the whole of the tenancy decision said out loud:
   * a name, and nothing else. It must not offer to show anything, and it must
   * point at the fighter's own link as the way to settle it.
   */
  it("says a name is known elsewhere and offers nothing of that card", () => {
    expect(FIGHTER_MATCH.elsewhere).toMatch(/another promotion/i);
    expect(FIGHTER_MATCH.elsewhere).toMatch(/confirm/i);
    expect(FIGHTER_MATCH.elsewhere).not.toMatch(/\bview\b|\bsee their\b|\bshow you\b/i);
  });

  /** A record nobody has given is never a 0-0-0 beside a name. */
  it("does not invent a record for a fighter who has not given one", () => {
    expect(FIGHTER_MATCH.noRecord).not.toMatch(/\d/);
    expect(FIGHTER_MATCH.noRecord).toMatch(/no record/i);
  });

  /** It is a confirmation, and it says where what is in the boxes came from. */
  it("asks a returning fighter to confirm rather than to start again", () => {
    expect(RETURNING_FIGHTER.heading("Owen Pryce", "Cage County 12")).toMatch(/confirm/i);
    expect(RETURNING_FIGHTER.heading("Owen Pryce", "Cage County 12")).toContain("Cage County 12");
    expect(RETURNING_FIGHTER.body("Cage County 11")).toContain("Cage County 11");
    expect(RETURNING_FIGHTER.body("Cage County 11")).toMatch(/photograph/i);
  });

  /** A fighter's page never carries a result, so the words never suggest one. */
  it("lists shows rather than results", () => {
    for (const line of RETURNING_STRINGS) {
      expect(line).not.toMatch(/\b(won|lost|beat|defeat|victor|winner|loser)\b/i);
    }
    expect(PREVIOUS_SHOWS.heading).toMatch(/shows/i);
  });

  it("counts one show as one and several as several", () => {
    expect(FIGHTER_PROFILE.intro(1)).toMatch(/^One show/);
    expect(FIGHTER_PROFILE.intro(4)).toMatch(/^4 shows/);
  });
});

/**
 * The words on the way out of the programme.
 *
 * This is the copy most likely to acquire a claim, because the thing it is about
 * — a fighter posting their own video — is the growth the product wants, and the
 * shortest way to ask for it is to promise something about it. Nothing here may:
 * the product cannot see a view, a follower or a repost, and the fabricated
 * "last show" figures were the most dangerous thing the demo ever contained for
 * exactly that reason.
 */
describe("the video share copy", () => {
  const MESSAGE = videoReadyMessage({
    firstName: "Chloe",
    eventName: "Cage County 12",
    boutLabel: "Bout 4",
    pageUrl: "https://eventiq.win/e/cage-county-12/f/chloe-baines",
    programmeUrl: "https://eventiq.win/e/cage-county-12",
  });

  const LINES = [...Object.values(VIDEO_SHARE), MESSAGE];

  it("names the fighter and hands over both links", () => {
    expect(MESSAGE).toContain("Chloe");
    expect(MESSAGE).toContain("Cage County 12");
    expect(MESSAGE).toContain("/e/cage-county-12/f/chloe-baines");
    expect(MESSAGE.endsWith("programme: https://eventiq.win/e/cage-county-12")).toBe(true);
  });

  /**
   * A link to the mp4 named one render, and the next render of the bout
   * supersedes it. The page always plays the current one.
   */
  it("hands over pages rather than a file the next render replaces", () => {
    expect(MESSAGE).not.toContain(".mp4");
    expect(MESSAGE).not.toContain("/media/");
  });

  /** No duration, and nothing about what posting it will do for anybody. */
  it("does not promise a result or a length", () => {
    expect(MESSAGE).not.toMatch(/\b(seconds?|minutes?)\b/i);
    expect(MESSAGE).not.toMatch(/\bwill (get|bring|help)\b/i);
  });

  it("never uses a gendered pronoun", () => {
    for (const line of LINES) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
    }
  });

  /** Reach, views, followers, virality: none of it is a thing this can see. */
  it("claims nothing about what happens after the file leaves", () => {
    for (const line of LINES) {
      expect(line).not.toMatch(/\b(views?|reach|followers?|viral|engagement|audience)\b/i);
      expect(line).not.toMatch(/\d+\s*%|thousands?|millions?/i);
    }
  });

  it("is plain rather than breathless", () => {
    for (const line of LINES) {
      expect(line).not.toMatch(/!|\b(amazing|incredible|smash|blow up|epic|stunning)\b/i);
      expect(line).not.toMatch(/organiz|customiz|color\b/i);
      expect(line.trim()).toBe(line);
    }
  });
});

describe("shareCountLabel", () => {
  it("agrees with itself about one share and several", () => {
    expect(shareCountLabel(1)).toBe("Shared 1 time");
    expect(shareCountLabel(4)).toBe("Shared 4 times");
  });

  /**
   * The zero-bout rule, applied to a count nobody has reached yet: a nought
   * stated as a number reads as a measurement of failure, and this one is the
   * ordinary state of a video made an hour ago.
   */
  it("says nobody has yet rather than counting no shares", () => {
    expect(shareCountLabel(0)).toBe("Not shared yet");
    expect(shareCountLabel(0)).not.toMatch(/\d/);
  });
});

describe("videoSentNote", () => {
  it("says nothing at all where nothing has been sent", () => {
    expect(videoSentNote(null)).toBeNull();
    expect(videoSentNote(undefined)).toBeNull();
  });

  /**
   * Against a `now` the test names rather than the wall clock, which is what
   * every other derivation here is held to: a case right on the day boundary
   * would otherwise pass or fail depending on when the suite ran.
   */
  it("counts the days rather than printing a timestamp", () => {
    const now = Date.UTC(2026, 8, 19, 12);
    const day = 86_400_000;
    expect(videoSentNote(now, now)).toBe("Sent today");
    expect(videoSentNote(now - day, now)).toBe("Sent yesterday");
    expect(videoSentNote(now - 3 * day, now)).toBe("Sent 3 days ago");
  });

  /**
   * The chase row and this one sit on the same dashboard and had a phrasing
   * each, so the same elapsed time read as "Sent yesterday" in one and "Sent 1
   * day ago" in the other. One function says it now.
   */
  it("says it the way the chase row beside it says it", () => {
    const now = Date.UTC(2026, 8, 19, 12);
    const day = 86_400_000;
    for (const ago of [0, day, 3 * day, 40 * day]) {
      expect(videoSentNote(now - ago, now)).toBe(`Sent ${howLongAgo(now - ago, now)}`);
    }
  });
});

/**
 * The public shows list.
 *
 * It is the one page that speaks about every promoter at once, which makes it
 * the easiest place in the product to write a sentence nobody can check. The
 * rules it is held to here are the two that would cost something: nothing about
 * attendance, reach or engagement, and no count of a card that has none.
 */
describe("the shows list", () => {
  const SHOWS_STRINGS = [
    SHOWS.heading,
    SHOWS.lead,
    SHOWS.upcoming,
    SHOWS.past,
    SHOWS.cities,
    SHOWS.everyCity,
    SHOWS.everyWhen,
    SHOWS.open,
    SHOWS.older,
    SHOWS.newer,
    SHOWS.empty.heading,
    SHOWS.empty.body,
    SHOWS.nothingHere,
    SHOWS.noneUpcoming,
    SHOWS.nonePast,
    SHOWS_LINK,
    SHOWS_META.title,
    SHOWS_META.description,
    SHOWS_META.cityTitle("Grangemouth"),
    SHOWS_META.cityDescription("Grangemouth"),
  ];

  /** The dangerous sentence on this page is one about how well a show did. */
  it("says nothing about attendance, reach or engagement", () => {
    for (const line of SHOWS_STRINGS) {
      expect(line).not.toMatch(
        /\b(attendance|attendees|sold out|sell-?out|crowd|audience|views?|viewers?|reach|engagement|scans?|impressions?|followers?)\b/i,
      );
      // No number at all outside a city name: every count on this page comes
      // off a row, and a number written into the copy is a number nobody can
      // check against anything.
      expect(line).not.toMatch(/\d/);
    }
  });

  it("keeps the established tone", () => {
    for (const line of SHOWS_STRINGS) {
      expect(line).not.toMatch(/\bpaper\b|\bprint(ed|s)? programme/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
      expect(line).not.toMatch(/\b(he|she|him|her|his)\b/i);
      // The laddy register belongs inside a programme, not on a marketing page.
      expect(line).not.toMatch(/\b(war|scrap|banger|smash|brutal|savage)\b/i);
    }
  });

  it("reads as sentences rather than as placeholders", () => {
    for (const line of SHOWS_STRINGS) {
      expect(line.trim()).toBe(line);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });

  /** A filter that matches nothing is a state, never the reader's mistake. */
  it("does not blame the reader for a filter that matches nothing", () => {
    expect(SHOWS.nothingHere).not.toMatch(/\byou\b/i);
    expect(SHOWS.nothingHere).not.toMatch(/\bwrong\b|\binvalid\b|\bbad\b/i);
  });

  it("names the city it is filtered to in its own title", () => {
    expect(SHOWS_META.cityTitle("Falkirk")).toContain("Falkirk");
    expect(SHOWS_META.cityDescription("Falkirk")).toContain("Falkirk");
  });
});

/**
 * A published card with nothing on the running order yet is ordinary use, and on
 * a list of other promoters' shows the honest thing is to say nothing rather
 * than to announce what is missing.
 */
describe("listedBoutCount", () => {
  it("counts a card that has bouts", () => {
    expect(listedBoutCount(15)).toBe("15 bouts");
    expect(listedBoutCount(1)).toBe("1 bout");
  });

  it("says nothing at all about a card with none", () => {
    expect(listedBoutCount(0)).toBeNull();
    expect(listedBoutCount(-1)).toBeNull();
  });
});

/**
 * The pasted sheet.
 *
 * Two of these matter more than the rest. The count in the button and in the
 * confirmation has to agree with itself about one bout and about none, which is
 * the rule every count-bearing string here is held to. And the poster copy has
 * to say out loud whose photograph a crop is and who is asked about it — a
 * promoter supplying a picture on a fighter's behalf is exactly the case section
 * 6g is about, and copy that glossed over it would be the product quietly
 * treating a promoter's upload as the fighter's consent.
 */
describe("the sheet import copy", () => {
  it("agrees with itself about one bout and several", () => {
    expect(addTheseBouts(1)).toBe("Add this bout");
    expect(addTheseBouts(6)).toBe("Add these 6 bouts");
    expect(SHEET_ADDED(1)).toContain("One bout is on the card");
    expect(SHEET_ADDED(6)).toContain("6 bouts are on the card");
  });

  it("says what the bouts brought with them, which is the part nothing else shows", () => {
    expect(SHEET_ADDED(6)).toContain("invite link");
  });

  it("offers nothing to press where there is nothing to add", () => {
    expect(addTheseBouts(0)).toBe(SHEET_IMPORT.empty);
    expect(SHEET_ADDED(0)).toBe(SHEET_IMPORT.empty);
    expect(SHEET_IMPORT.empty).not.toMatch(/\b0\b/);
  });

  it("names the poster crop as the promoter's own and the consent as the fighter's", () => {
    expect(SHEET_IMPORT.postersBody).toMatch(/on their behalf/i);
    expect(SHEET_IMPORT.postersBody).toMatch(/agree/i);
    // The fighter can take it off, and the sentence says so rather than leaving
    // it to be discovered on the form.
    expect(SHEET_IMPORT.postersBody).toMatch(/replace it or take it down/i);
  });

  it("asks which way round the sheet is rather than telling the promoter", () => {
    expect(SHEET_IMPORT.orderLabel).toMatch(/\?$/);
    expect(SHEET_IMPORT.orderFirst).toContain("bout one");
    expect(SHEET_IMPORT.orderMain).toContain("main event");
  });

  /** A line that would not read is a line, never a thing the promoter got wrong. */
  it("reports a line it could not read without making it a failing", () => {
    const lines = [
      SHEET_IMPORT.problemsHeading,
      SHEET_IMPORT.problemsNote,
      ...Object.values(SHEET_IMPORT.problemReason),
    ];
    for (const line of lines) {
      expect(line).not.toMatch(/\berror\b|\binvalid\b|\bbad\b|\bfailed\b|\bwrong\b/i);
      expect(line).not.toMatch(/\byou (did|typed|pasted)\b/i);
    }
    expect(SHEET_IMPORT.problemsNote).toMatch(/still in the box/i);
  });

  /** What was defaulted is named as something nobody said, never as a reading. */
  it("says a defaulted field was not on the sheet", () => {
    expect(SHEET_IMPORT.assumedLabel).toMatch(/not on the sheet/i);
    expect(SHEET_IMPORT.assumedNote).toMatch(/standing in/i);
    expect(Object.keys(SHEET_IMPORT.assumedField).sort()).toEqual([
      "discipline",
      "rounds",
      "weight",
    ]);
  });

  it("keeps the established tone throughout", () => {
    const lines = [
      SHEET_IMPORT.heading,
      SHEET_IMPORT.body,
      SHEET_IMPORT.read,
      SHEET_IMPORT.again,
      SHEET_IMPORT.orderLabel,
      SHEET_IMPORT.orderFirst,
      SHEET_IMPORT.orderMain,
      SHEET_IMPORT.previewHeading,
      SHEET_IMPORT.previewNote,
      SHEET_IMPORT.empty,
      SHEET_IMPORT.problemsHeading,
      SHEET_IMPORT.problemsNote,
      SHEET_IMPORT.postersHeading,
      SHEET_IMPORT.postersBody,
      SHEET_IMPORT.postersAssign,
      ...Object.values(SHEET_IMPORT.problemReason),
      SHEET_ADDED(6),
      addTheseBouts(6),
    ];
    for (const line of lines) {
      expect(line).not.toMatch(/\b(he|she|him|her|his|hers)\b/i);
      expect(line).not.toMatch(/\bpaper\b|\bprint(ed|s)? programme/i);
      // No promise about how long a paste takes, which is the claim this feature
      // would most obviously be sold on and the one nobody can stand behind.
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|!/i);
      expect(line.trim()).toBe(line);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });
});

describe("the photo guidance", () => {
  /**
   * Read before anything is sent, by a fighter who has done nothing wrong. It
   * says what works and never what a fighter got wrong.
   */
  it("keeps the established tone", () => {
    for (const line of PHOTO_GUIDE_STRINGS) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
      expect(line).not.toMatch(/\bfault\b|\bblame\b|\bsorry\b|\bbad\b|\bwrong\b|\bpoor\b|\bmistake/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have|don'?t|never/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|optimiz|!/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line.trim()).toBe(line);
    }
  });

  it("says the four things that make a cutout work, in one line", () => {
    const line = PHOTO_GUIDE.headline.toLowerCase();
    for (const word of ["just you", "waist", "light", "wall"]) expect(line).toContain(word);
  });

  it("frames the harder photos as harder for the software rather than wrong", () => {
    expect(PHOTO_GUIDE.avoid.toLowerCase()).toContain("harder");
  });
});

describe("the photo-quality copy", () => {
  /**
   * Read by a fighter about a photograph they sent, and by a promoter about a
   * fighter. Both say what the software could not do, never what anybody did.
   */
  it("keeps the established tone and never puts it on the fighter", () => {
    for (const line of PHOTO_QUALITY_STRINGS) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
      expect(line).not.toMatch(/\bfault\b|\bblame\b|\bsorry\b|\bbad\b|\bwrong\b|\bpoor\b|\bmistake|\bblurry\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have|your photo (is|was) (too|not)/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|optimiz|!/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line.trim()).toBe(line);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });

  it("tells the promoter the card is fine meanwhile", () => {
    expect(PHOTO_QUALITY.meanwhile.toLowerCase()).toContain("uses the photograph");
  });

  it("says each reason once, and nothing where there is none", () => {
    expect(photoIssueLine(["head-only", "faint-body"])).toBe("Hard to separate from the background.");
    expect(photoIssueLine(["multiple-people", "dark"])).toBe("More than one person in the frame. Low light.");
    expect(photoIssueLine(undefined)).toBe("");
  });
});

describe("the tidied photo copy", () => {
  /**
   * The mirror of the stylised portrait's rule. That one is never called a
   * photograph; this one is never called untouched, and always says the
   * original is kept.
   */
  it("never presents an edited photo as the one the fighter took", () => {
    const all = TIDY_STRINGS.join(" ").toLowerCase();
    expect(all).toContain("optional");
    expect(all).toContain("edited copy");
    expect(all).not.toMatch(/\buntouched\b|\boriginal photo as taken\b|\bunedited\b/);
    expect(TIDY.hint.toLowerCase()).toContain("the photo you sent is kept");
    expect(TIDY.preview.toLowerCase()).toContain("nothing is published");
    expect(TIDY.onCard.toLowerCase()).toContain("tidied");
    expect(TIDY.approved.toLowerCase()).toContain("labelled");
    // The preview is a comparison, and says the original survives a "no".
    expect(TIDY.before.toLowerCase()).toContain("the photo you sent");
    expect(TIDY.preview.toLowerCase()).toContain("kept either way");
  });

  it("names the model, so nobody consents to something they could not have guessed", () => {
    expect(TIDY.consent.toLowerCase()).toContain("ai image model");
  });

  it("keeps the established tone", () => {
    for (const line of TIDY_STRINGS) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
      expect(line).not.toMatch(/\bfault\b|\bblame\b|\bsorry\b|\bbad\b|\bwrong\b|\bpoor\b|\bfix\b/i);
      expect(line).not.toMatch(/you haven'?t|hasn'?t|you have not|failed|should have/i);
      expect(line).not.toMatch(/organiz|customiz|color\b|optimiz|!/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line.trim()).toBe(line);
    }
  });
});

describe("the confirmed clip copy", () => {
  /**
   * The setting is on a promoter's form and the message goes to a fighter, so
   * both are in the product's own register: plain, and claiming nothing.
   */
  it("keeps the established tone", () => {
    for (const line of CONFIRMED_STRINGS) {
      expect(line).not.toMatch(/\b(he|she|him|her|hers|his|himself|herself)\b/i);
      expect(line).not.toMatch(/\bfault\b|\bblame\b|\bsorry\b|\bfailed\b|\bmissed\b|\bstill (has|have) not\b/i);
      expect(line).not.toMatch(/organiz|customiz|\bcolor\b|optimiz|!/i);
      expect(line).not.toMatch(/(amazing|incredible|epic|stunning|beast|smash|war\b)/i);
      expect(line).not.toMatch(/\b(views?|reach|followers?|viral|engagement)\b/i);
      expect(line).not.toMatch(/\b(seconds?|minutes?|hours?)\b/i);
      expect(line.trim()).toBe(line);
      expect(line).not.toMatch(/undefined|NaN|TODO/);
    }
  });

  it("names a look for each of the three styles, and says what changing it does", () => {
    expect(Object.keys(CONFIRMED_SETTING.styles).sort()).toEqual(["broadcast", "poster", "stamp"]);
    expect(CONFIRMED_SETTING.hint.toLowerCase()).toContain("stays up until");
  });

  it("hands over pages rather than a file the next render replaces", () => {
    const message = confirmedReadyMessage({
      firstName: "Chloe",
      eventName: "Cage County 12",
      pageUrl: "https://eventiq.win/e/cage-county-12/f/chloe-baines",
      programmeUrl: "https://eventiq.win/e/cage-county-12",
    });
    expect(message).toContain("/e/cage-county-12/f/chloe-baines");
    expect(message).not.toContain(".mp4");
    expect(message).not.toContain("/media/");
    expect(CONFIRMED_CLIP.title("Chloe Baines", "Cage County 12")).toBe(
      "Chloe Baines is on the card for Cage County 12",
    );
  });
});

describe("what the dashboard says its numbers are", () => {
  it("says what a count is, and claims nothing it cannot back", () => {
    expect(REPORT_COPY.counted).toMatch(/once per visit/);
    expect(REPORT_COPY.counted).toMatch(/not estimated|Nothing here is estimated/);
    expect(REPORT_COPY.counted).not.toMatch(/[0-9]/);
    expect(REPORT_COPY.counted).not.toMatch(/\b(he|she|him|her|his|hers)\b/i);
    expect(REPORT_COPY.counted).not.toMatch(/!/);
  });
});

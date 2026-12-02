/**
 * Walks the whole product against a running server and a real database.
 *
 *   npm run e2e                              # against http://localhost:3000
 *   npm run e2e -- --base http://localhost:8788 --shots .stills/e2e
 *   npm run e2e -- --headed                  # watch it happen
 *
 * The unit tests cover the derivation layer, which is pure and easy to test.
 * This covers the part that is not: sessions, server actions, D1 writes, R2
 * uploads and the invite token, none of which can be exercised without a browser
 * and a database. It is the only thing that would catch a form that posts to the
 * wrong action or a cookie that never gets set.
 *
 * It writes to whatever database the server is pointed at, so run it against
 * local bindings. It expects the demo card seeded (`npm run db:reset`) and picks
 * up the promoter password from .dev.vars, the same file the server reads.
 *
 * **Nothing in here waits on a stopwatch.** Every step used to end in a sleep
 * long enough to cover the slowest machine anybody had run it on, which is two
 * failures in one: the run took minutes it did not need, and a machine slower
 * than that one reported the product broken. Each wait is now the condition the
 * step is actually waiting for — the sentence appearing, the count moving, the
 * photograph coming back out of the bucket, React taking a field over. The one
 * exception is the sign-in redirect, which is a wait on a second navigation and
 * stays one: a promoter with a single show is sent on from /promoter to it, and
 * reading the address mid-hop left every later step with no slug (bug 34).
 *
 * **It is meant to be run twice without a re-seed.** A run leaves a fighter
 * consented, submitted and photographed, so every step that would otherwise only
 * pass against a fresh seed says which of the two states it found rather than
 * failing on the second run: consent already given, a profile already on the
 * card, a photograph that has to *change* rather than merely be there.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import puppeteer from "puppeteer-core";
// Node strips the types on the way in. The header the capture page takes
// instead of a session is named once, where the route reads it.
import { RENDER_KEY_HEADER } from "../lib/auth.ts";
import { chromeOrThrow } from "./chrome.mjs";
import { devVars } from "./dev-vars.mjs";
import { deniedCount } from "./denylist.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const flag = (name) => process.argv.includes(`--${name}`);

const BASE = arg("base", "http://localhost:3000");
// Not /tmp: two of the three platforms these scripts run on have not got one,
// and the screenshots are the first thing anybody opens when a step fails.
const OUT = arg("shots", path.join(tmpdir(), "eventiq-e2e"));
const PROMOTER = arg("promoter", "cage-county");
const PASSWORD =
  arg("password") ?? devVars().SEED_PROMOTER_PASSWORD ?? process.env.SEED_PROMOTER_PASSWORD ?? "cagecounty";

await mkdir(OUT, { recursive: true });

const browser = await puppeteer.launch({
  // A full-page screenshot of the dashboard on a slow machine can outlast the
  // default; the suite is for finding bugs in the product, not in the laptop.
  protocolTimeout: 300000,
  executablePath: chromeOrThrow("No Chrome found, and the whole of this is a browser."),
  // --headed is for the step that fails in a way the screenshot does not
  // explain. It wants a display, so it stays something you ask for.
  headless: !flag("headed"),
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"],
});

/**
 * Thrown by a step that could not be run here for a reason outside this
 * application — a third-party site that is down, a card with no rendered video
 * on it. It is reported and counted, never passed off as an ok, and it is only
 * for causes the step has checked are not ours: anything else stays a failure.
 */
class Skip extends Error {}

let failures = 0;
const skipped = [];
const step = async (name, fn) => {
  process.stdout.write(`${name.padEnd(48)}`);
  try {
    const result = await fn();
    console.log(`ok${typeof result === "string" ? ` — ${result}` : ""}`);
    return result;
  } catch (error) {
    if (error instanceof Skip) {
      skipped.push(name);
      console.log(`SKIPPED: ${error.message}`);
      return null;
    }
    failures += 1;
    console.log(`FAILED: ${error.message}`);
    return null;
  }
};

/**
 * A two-byte range request, and what came back. Node's fetch rather than the
 * page's, so no session cookie rides along: these are the requests a stranger's
 * phone makes.
 */
async function firstTwoBytes(url) {
  const res = await fetch(url, { headers: { range: "bytes=0-1" } });
  const body = new Uint8Array(await res.arrayBuffer());
  return {
    status: res.status,
    range: res.headers.get("content-range"),
    type: res.headers.get("content-type"),
    length: res.headers.get("content-length"),
    workers: res.headers.has("x-opennext"),
    bytes: body.byteLength,
  };
}

/** An iPhone will not play a video from a server that answers Range with a 200 (bug 47). */
function expectPartial(what, got) {
  if (got.status !== 206) throw new Error(`${what} answered a range with ${got.status}, wanted 206`);
  if (!/^bytes 0-1\/\d+$/.test(got.range ?? "")) throw new Error(`${what} Content-Range was ${got.range}`);
  if (got.bytes !== 2) throw new Error(`${what} sent ${got.bytes} bytes for a two-byte range`);
  // Safari also wants the 206 to say how long it is. Only worker.mjs puts the
  // length back after Next.js deletes it (bug 55), so `next dev` is not held to it.
  if (got.workers && got.length !== "2") {
    throw new Error(`${what} Content-Length was ${got.length}, wanted 2`);
  }
  return `${got.range}, Content-Length ${got.length ?? "absent (not the Workers runtime)"}`;
}

/**
 * Sets a controlled input the way a user would, rather than the way puppeteer
 * would. React ignores a value written straight onto the element, so this goes
 * through the prototype setter and fires the event React is listening for.
 */
const fill = (page, selector, value) =>
  page.evaluate(
    (s, v) => {
      const el = document.querySelector(s);
      if (!el) throw new Error(`no ${s}`);
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    selector,
    value,
  );

/**
 * A checkbox the way a user would tick it. The prototype setter above is for a
 * value; React listens for the click on one of these.
 */
const check = (page, selector) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) throw new Error(`no ${s}`);
    if (!el.checked) el.click();
  }, selector);

const present = (page, selector) => page.evaluate((s) => !!document.querySelector(s), selector);

const clickText = (page, text) =>
  page.evaluate((t) => {
    const button = [...document.querySelectorAll("button")].find((b) =>
      b.textContent.toLowerCase().includes(t.toLowerCase()),
    );
    if (!button) throw new Error(`no button saying "${t}"`);
    button.click();
  }, text);

/**
 * The control is there *and* React has taken it over.
 *
 * Every page here is server-rendered first, so a field or a button sits in the
 * document for a while before anything is listening to it: typing into one saves
 * nothing and clicking one does nothing at all, and both read as a broken
 * product. React writes its own props onto each element as it hydrates, and that
 * is the condition all the pre-click sleeps in here were standing in for.
 */
const ready = (page, selector, timeout = 60000) =>
  page.waitForFunction(
    (s) => {
      const el = document.querySelector(s);
      return !!el && Object.keys(el).some((k) => k.startsWith("__reactProps$"));
    },
    { timeout },
    selector,
  );

/** The same, for a button found by what it says. */
const readyText = (page, text, timeout = 60000) =>
  page.waitForFunction(
    (t) => {
      const el = [...document.querySelectorAll("button")].find((b) =>
        b.textContent.toLowerCase().includes(t),
      );
      return !!el && Object.keys(el).some((k) => k.startsWith("__reactProps$"));
    },
    { timeout },
    text.toLowerCase(),
  );

/** Press a button once it can actually be pressed. */
const press = async (page, text) => {
  await readyText(page, text);
  await clickText(page, text);
};

/** Waits on the page saying something rather than on a stopwatch. */
const says = (page, want, timeout = 30000) =>
  page.waitForFunction(
    (t) => document.body.innerText.toLowerCase().includes(t),
    { timeout },
    want.toLowerCase(),
  );

const stopsSaying = (page, text, timeout = 60000) =>
  page.waitForFunction(
    (t) => !document.body.innerText.toLowerCase().includes(t),
    { timeout },
    text.toLowerCase(),
  );

/** A wait that fails in the step's own words rather than in puppeteer's. */
const orElse = (waiting, message) =>
  waiting.catch(() => {
    throw new Error(message);
  });

/**
 * Rendered text, lowercased. The design sets most labels in CSS uppercase, so
 * innerText shouts and the source does not; comparing either way round without
 * this is how a passing assertion turns into a false failure.
 */
const textOf = async (page) => (await page.evaluate(() => document.body.innerText)).toLowerCase();
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });

// --------------------------------------------------------------- the promoter

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 1000 });
page.on("pageerror", (e) => console.log("\n  page error:", e.message));

await step("promoter area is not public", async () => {
  await page.goto(`${BASE}/promoter`, { waitUntil: "networkidle0" });
  if (!page.url().includes("/promoter/login")) throw new Error(`landed on ${page.url()}`);
});

await step("a wrong password is refused", async () => {
  await ready(page, 'input[name="slug"]');
  await fill(page, 'input[name="slug"]', PROMOTER);
  await fill(page, 'input[name="password"]', "definitely-not-the-password");
  await press(page, "Sign in");
  await orElse(says(page, "not recognised"), "no error shown");
  if (!page.url().includes("/login")) throw new Error("signed in with a wrong password");
});

await step("the right password signs in", async () => {
  await page.goto(`${BASE}/promoter/login`, { waitUntil: "networkidle0" });
  await ready(page, 'input[name="slug"]');
  await fill(page, 'input[name="slug"]', PROMOTER);
  await fill(page, 'input[name="password"]', PASSWORD);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle0", timeout: 30000 }).catch(() => {}),
    press(page, "Sign in"),
  ]);
  await page
    .waitForFunction(() => !location.pathname.includes("/login"), { timeout: 30000 })
    .catch(() => {});
  if (page.url().includes("/login")) throw new Error(`still on login`);
  // A promoter with one show is sent on from /promoter to it, and the show page
  // is the slowest on the site to build. Reading the address during that second
  // hop reported "/promoter" and every later step then had no slug to work with.
  if (page.url().replace(BASE, "") === "/promoter") {
    await page.waitForFunction(() => !location.pathname.endsWith("/promoter"), { timeout: 60000 }).catch(() => {});
    await page.waitForNetworkIdle({ timeout: 60000 }).catch(() => {});
  }
  return page.url().replace(BASE, "");
});

const slug = await step("the dashboard is the real card", async () => {
  const body = await textOf(page);
  for (const want of ["who to chase", "bout sponsors sold", "this show so far", "last show"]) {
    if (!body.includes(want)) throw new Error(`missing "${want}"`);
  }
  await shot(page, "01-dashboard");
  return page.url().split("/promoter/e/")[1]?.split("/")[0];
});

await step("a show with no history says so instead of inventing", async () => {
  const body = await textOf(page);
  if (!body.includes("first show on here") && !body.includes("no previous show")) {
    throw new Error("the last-show panel claims history this promoter has not got");
  }
});

/** Whoever is top of the chase list, with the score the dashboard shows for them. */
const target = await step("the chase list carries a working invite link", async () => {
  await readyText(page, "copy link");
  // The row's own text is read in the same pass as the press, because pressing
  // the control renames it to "Copied" for a second and a search for it
  // afterwards finds nothing.
  const row = await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.textContent.trim().toLowerCase() === "copy link",
    );
    if (!button) return null;
    window.__copied = null;
    navigator.clipboard.writeText = async (v) => {
      window.__copied = v;
    };
    button.click();
    return { text: button.closest("li, div[class*='border']")?.innerText ?? "" };
  });
  if (!row) throw new Error("nothing copied");
  await orElse(
    page.waitForFunction(() => window.__copied !== null, { timeout: 15000 }),
    "nothing copied",
  );
  const link = await page.evaluate(() => window.__copied);
  if (!/\/f\/[\w-]{20,}$/.test(link)) throw new Error(`not a token link: ${link}`);
  return { invite: link.replace(BASE, ""), score: Number(row.text.match(/(\d+)%/)?.[1] ?? -1) };
});
const invite = target?.invite;

/**
 * The capture page the mp4 renderer screenshots carries the event, the venue,
 * the date and both fighters, and it cannot go behind the publish check because
 * rendering a card before it is published is the point of it. It takes a key of
 * its own instead, so a stranger gets the same 404 as for a slug that does not
 * exist. A fresh browser context is a caller with no cookie.
 */
await step("the render page is shut to a stranger", async () => {
  const context = await browser.createBrowserContext();
  try {
    const stranger = await context.newPage();
    const response = await stranger.goto(`${BASE}/render/${slug}/1`, {
      waitUntil: "domcontentloaded",
    });
    if (response.status() !== 404) throw new Error(`got ${response.status()}, wanted 404`);
  } finally {
    await context.close();
  }
});

/**
 * The other half: the key has to work, or the renderer stops and nothing here
 * would say so. Skipped rather than failed where the key is not to hand, since
 * against production it has to be exported and there is no reading it back out
 * of the Worker.
 */
await step("the render key opens it, and a wrong one does not", async () => {
  // Named, because the shell wins over the file and a key exported for a render
  // against production is the wrong key for a local run — which arrives as "the
  // right key got 404" and reads like a broken route.
  const source = process.env.RENDER_KEY ? "the environment" : ".dev.vars";
  const key = process.env.RENDER_KEY || devVars().RENDER_KEY;
  if (!key) return "skipped: no RENDER_KEY in the environment or .dev.vars";

  const context = await browser.createBrowserContext();
  try {
    const renderer = await context.newPage();
    await renderer.setExtraHTTPHeaders({ [RENDER_KEY_HEADER]: key });
    const good = await renderer.goto(`${BASE}/render/${slug}/1`, {
      waitUntil: "domcontentloaded",
    });
    if (good.status() !== 200) {
      throw new Error(
        `the key from ${source} got ${good.status()}, wanted 200 — it is not the key ${BASE} holds`,
      );
    }

    await renderer.setExtraHTTPHeaders({ [RENDER_KEY_HEADER]: `${key}-wrong` });
    const bad = await renderer.goto(`${BASE}/render/${slug}/1`, {
      waitUntil: "domcontentloaded",
    });
    if (bad.status() !== 404) throw new Error(`a wrong key got ${bad.status()}, wanted 404`);
  } finally {
    await context.close();
  }
});

await step("the promoter can open their own render page", async () => {
  const response = await page.goto(`${BASE}/render/${slug}/1`, {
    waitUntil: "domcontentloaded",
  });
  if (response.status() !== 200) throw new Error(`got ${response.status()}, wanted 200`);
});

await step("the card editor lists the running order", async () => {
  await page.goto(`${BASE}/promoter/e/${slug}/card`, { waitUntil: "networkidle0" });
  const body = await textOf(page);
  if (!body.includes("running order")) throw new Error("no running order");
  await shot(page, "02-card-editor");
});

const boutCount = async (p) => Number((await textOf(p)).match(/(\d+) bouts/)?.[1] ?? NaN);

await step("adding a bout writes both fighters", async () => {
  const before = await boutCount(page);
  await ready(page, 'input[name="redName"]');
  await fill(page, 'input[name="redName"]', "Test Redcorner");
  await fill(page, 'input[name="redGym"]', "Testing Gym");
  await fill(page, 'input[name="blueName"]', "Test Bluecorner");
  await fill(page, 'input[name="blueGym"]', "Other Gym");
  await press(page, "Add the bout");
  // The heading states the count, so the count moving is the write landing.
  await page
    .waitForFunction(
      (want) => Number(document.body.innerText.toLowerCase().match(/(\d+) bouts/)?.[1]) === want,
      { timeout: 60000 },
      before + 1,
    )
    .catch(() => {});
  const after = await boutCount(page);
  if (after !== before + 1) throw new Error(`bouts went ${before} to ${after}`);
  return `${before} to ${after}`;
});

await step("it shows up on the public programme", async () => {
  await page.goto(`${BASE}/e/${slug}`, { waitUntil: "networkidle0" });
  // The running order is surnames only, the way a programme prints it.
  if (!(await textOf(page)).includes("redcorner")) throw new Error("not on the card");
});

await step("removing it takes it off again", async () => {
  await page.goto(`${BASE}/promoter/e/${slug}/card`, { waitUntil: "networkidle0" });
  page.on("dialog", (d) => d.accept());
  await press(page, "Test Redcorner");
  await orElse(readyText(page, "Remove this bout", 30000), "the row would not open");
  await clickText(page, "Remove this bout");
  await stopsSaying(page, "test redcorner").catch(() => {});
  if ((await textOf(page)).includes("test redcorner")) throw new Error("still there");
  return `back to ${await boutCount(page)} bouts`;
});

// ---------------------------------------------------------------- the fighter

const fighter = await browser.newPage();
await fighter.setViewport({ width: 430, height: 932 });
fighter.on("pageerror", (e) => console.log("\n  fighter page error:", e.message));

await step("the invite link opens their questionnaire", async () => {
  if (!invite) throw new Error("no invite link from the dashboard");
  await fighter.goto(`${BASE}${invite}`, { waitUntil: "networkidle0" });
  const body = await textOf(fighter);
  // The copy uses a typographic apostrophe, so match either.
  const line = body.split("\n").find((l) => /you.re on bout/.test(l));
  if (!line) throw new Error(`unexpected page: ${body.slice(0, 120)}`);
  await shot(fighter, "03-questionnaire");
  return line;
});

const NICKNAME = 'input[placeholder="The Welsh Dragon"]';

/**
 * Consent is the first thing on the form and nothing else exists until it is
 * given, so the suite has to satisfy the same gate a fighter does. It is also
 * the only place that would catch the gate falling open: a form that still
 * showed its fields with the box unticked would pass every other step here.
 */
await step("the form asks before it asks for anything else", async () => {
  await orElse(says(fighter, "before you fill this in"), "no notice on the form");

  // A fighter who agreed on a previous run comes back to an open form, which is
  // the point of storing it. The gate itself is only exercisable against a fresh
  // seed, so say which of the two this run was rather than failing the second.
  if (await present(fighter, NICKNAME)) {
    if (!(await textOf(fighter)).includes("you agreed to this")) {
      throw new Error("open with no consent on it");
    }
    // On a fresh invite the tick is what hands the form over to React. Here
    // there is no tick, so without this the typing in the next step lands on
    // the inputs the server drew and nothing is saved, because nothing heard it.
    await ready(fighter, NICKNAME);
    return "already agreed on this invite";
  }

  // Under eighteen closes it again, and offers no tick at all.
  await ready(fighter, "#consent-age");
  await fill(fighter, "#consent-age", "16");
  await orElse(
    fighter.waitForFunction(() => !document.querySelector("#consent"), { timeout: 15000 }),
    "a fighter under 18 was offered the tick",
  );
  if (!(await textOf(fighter)).includes("parent or guardian")) {
    throw new Error("nothing said what happens for a fighter under 18");
  }

  await fill(fighter, "#consent-age", "24");
  await orElse(fighter.waitForSelector("#consent", { timeout: 15000 }), "no tick at eighteen or over");
  await check(fighter, "#consent");
  await orElse(
    fighter.waitForSelector(NICKNAME, { timeout: 60000 }),
    "the form did not open after the tick",
  );
  return "gated, then open";
});

await step("typing saves without a save button", async () => {
  await ready(fighter, NICKNAME);
  await fill(fighter, NICKNAME, "The Verifier");
  await fill(fighter, 'input[placeholder="@owenpryce"]', "theverifier");
  await fill(fighter, 'input[placeholder="Wrexham"]', "Runcorn");
  // Stamped, because on a second run against the same database the other three
  // boxes already hold exactly these values, and a value set to what it already
  // is does not reach React as a change — so nothing would be saved and the
  // step would report the form broken when it was the test that was.
  await fill(
    fighter,
    "textarea",
    `Two years in the gym and the whole street has bought tickets. (run ${Date.now()})`,
  );
  // The form's own status line, which is the only thing that knows.
  await orElse(says(fighter, "saved", 60000), "never reported a save");
});

await step("the save survives a reload", async () => {
  await fighter.reload({ waitUntil: "networkidle0" });
  await fighter.waitForSelector(NICKNAME, { timeout: 30000 });
  const value = await fighter.evaluate(
    () => document.querySelector('input[placeholder="The Welsh Dragon"]').value,
  );
  if (value !== "The Verifier") throw new Error(`came back as "${value}"`);
});

const photo = `${OUT}/photo.jpg`;
await step("a photograph goes to the bucket and back", async () => {
  const made = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error",
    "-f", "lavfi", "-i", "color=c=0x203040:s=1200x1600",
    "-frames:v", "1", photo,
  ]);
  if (made.error || !existsSync(photo)) {
    throw new Error("ffmpeg is not on PATH, and this step needs one to make a photograph to send");
  }
  const input = await fighter.$('input[type="file"]');
  if (!input) throw new Error("no file input");

  // What is on the page already, so a second run waits for a *new* photograph
  // rather than finding the one the last run left there and calling it done.
  const before = await fighter.evaluate(
    () => [...document.querySelectorAll("img")].find((i) => i.src.includes("/media/"))?.src ?? null,
  );
  await input.uploadFile(photo);
  await orElse(
    fighter.waitForFunction(
      (was) => {
        const img = [...document.querySelectorAll("img")].find((i) => i.src.includes("/media/"));
        return !!img && img.src !== was;
      },
      { timeout: 120000 },
      before,
    ),
    "no stored photo on the page",
  );

  const src = await fighter.evaluate(
    () => [...document.querySelectorAll("img")].find((i) => i.src.includes("/media/")).src,
  );
  // The object is in the bucket the moment the action returns, and /media will
  // not serve it until the autosave has written the path onto the fighter: the
  // gate answers for a card rather than for a key, so a photograph nothing on a
  // card points at is a 404 by design (bug 40). The round trip is what this step
  // is named after, so it waits for the round trip.
  await fighter
    .waitForFunction(async (url) => (await fetch(url)).status === 200, {
      timeout: 60000,
      polling: 500,
    }, src)
    .catch(() => {});
  const status = await fighter.evaluate(async (url) => (await fetch(url)).status, src);
  if (status !== 200) throw new Error(`stored photo serves ${status}`);
  return new URL(src).pathname;
});

await step("submitting puts them on the card", async () => {
  // A fighter who submitted on a previous run has no button to press: the form
  // says they are on the card already, which is the state this step wants.
  if (/you.re on the card/.test(await textOf(fighter))) return "already on the card";
  await press(fighter, "Put me on the card");
  await orElse(
    fighter.waitForFunction(
      () => /you.re on the card/.test(document.body.innerText.toLowerCase()),
      { timeout: 60000 },
    ),
    "no confirmation",
  );
  await shot(fighter, "04-submitted");
});

await step("the programme shows what they sent", async () => {
  await page.goto(`${BASE}/e/${slug}`, { waitUntil: "networkidle0" });
  if (!(await textOf(page)).includes("the verifier")) throw new Error("nickname is not on the card");
  await shot(page, "05-programme");
});

await step("the dashboard sees the profile fill up", async () => {
  await page.goto(`${BASE}/promoter/e/${slug}`, { waitUntil: "networkidle0" });
  const body = await textOf(page);
  await shot(page, "06-dashboard-after");
  // A finished profile drops off the chase list entirely; a part-finished one
  // stays but scores higher than it did. Either proves the write landed.
  const still = await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.textContent.trim().toLowerCase() === "copy link",
    );
    const text = button?.closest("li, div[class*='border']")?.innerText ?? "";
    return Number(text.match(/(\d+)%/)?.[1] ?? -1);
  });
  if (!body.includes("done") && still <= target.score) {
    throw new Error(`score did not move: ${target.score}% then ${still}%`);
  }
  return `${target.score}% to ${still}%`;
});

// -------------------------------------------------------------------- the rest

const counted = (page) =>
  page.evaluate(() => {
    const panel = [...document.querySelectorAll("section")].find((s) =>
      s.innerText.toLowerCase().includes("this show so far"),
    );
    const read = (label) => {
      const cell = [...panel.querySelectorAll("div")].find(
        (d) => d.firstElementChild?.textContent?.trim().toLowerCase() === label,
      );
      return Number(cell?.children[1]?.textContent.replace(/[^\d]/g, "") ?? -1);
    };
    return { opens: read("programme opens"), expands: read("bouts expanded") };
  });

/**
 * A spectator's phone, as far as the counter is concerned.
 *
 * This browser is headless and says so in its agent, and /api/track drops a
 * headless browser on purpose — a walkthrough that writes as it goes is not an
 * audience, and these counts are what a promoter hands a sponsor. So the two
 * steps below are the two halves of that rule, and the agent is the only thing
 * that differs between them.
 */
const PHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

/** Opens the programme and expands a bout, as one visit. */
const readProgramme = async (userAgent) => {
  const spectator = await browser.newPage();
  await spectator.setViewport({ width: 430, height: 932 });
  if (userAgent) await spectator.setUserAgent(userAgent);

  // The beacons themselves, rather than a pause long enough to cover them: one
  // for the open and one for the expand, and the counts cannot move before both
  // have been answered. Bounded, because a lost beacon is for the assertions
  // underneath to report rather than for this to hang on.
  let seen = 0;
  const bothCounted = new Promise((resolve) => {
    spectator.on("response", (r) => {
      // The beacons, not the token fetched ahead of them from /api/track/token.
      if (new URL(r.url()).pathname === "/api/track" && ++seen >= 2) resolve();
    });
    setTimeout(resolve, 20000);
  });

  await spectator.goto(`${BASE}/e/${slug}`, { waitUntil: "networkidle0" });
  await readyText(spectator, "tale of the tape");
  await spectator.evaluate(() => document.querySelector("article button")?.click());
  await bothCounted;
  await spectator.close();
};

await step("interactions are counted as they happen", async () => {
  const before = await counted(page);
  await readProgramme(PHONE);

  await page.reload({ waitUntil: "networkidle0" });
  const after = await counted(page);
  if (after.opens <= before.opens) {
    throw new Error(`programme opens went ${before.opens} to ${after.opens}`);
  }
  if (after.expands <= before.expands) {
    throw new Error(`bouts expanded went ${before.expands} to ${after.expands}`);
  }
  return `opens ${before.opens} to ${after.opens}, expands ${before.expands} to ${after.expands}`;
});

await step("a headless browser is not a spectator", async () => {
  const before = await counted(page);
  // The default agent, which carries HeadlessChrome. Same page, same taps.
  await readProgramme(null);

  await page.reload({ waitUntil: "networkidle0" });
  const after = await counted(page);
  if (after.opens !== before.opens || after.expands !== before.expands) {
    throw new Error(
      `counted a headless browser: opens ${before.opens} to ${after.opens}, ` +
        `expands ${before.expands} to ${after.expands}`,
    );
  }
  return `held at ${after.opens} opens`;
});

/**
 * The one step that depends on somebody else's website. It skips rather than
 * fails only when Sherdog itself can be shown to be the problem: our endpoint
 * said the page did not answer or would not let us in, *and* the same page
 * fetched from here does not come back as a readable 200 either. A 500, a
 * non-JSON answer, our own rate limit, or a parse failure on a page that loads
 * fine from here are all ours and still fail.
 */
const SHERDOG = "https://www.sherdog.com/fighter/Conor-McGregor-29688";
await step("a Sherdog link is read for real", async () => {
  const answer = await page.evaluate(async (base, url) => {
    const res = await fetch(`${base}/api/import-record`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url }),
    });
    return { status: res.status, text: await res.text() };
  }, BASE, SHERDOG);
  if (answer.status !== 200) throw new Error(`the importer answered ${answer.status}: ${answer.text.slice(0, 120)}`);
  const outcome = JSON.parse(answer.text);
  if (outcome.ok) {
    const { record, recordKind, name } = outcome.tape;
    return `${name} ${record.w}-${record.l}-${record.d} ${recordKind}`;
  }

  if (outcome.kind === "unreadable" && /didn't respond|wouldn't let us/.test(outcome.reason ?? "")) {
    const direct = await fetch(SHERDOG, { signal: AbortSignal.timeout(15000) })
      .then(async (res) => ({ status: res.status, html: await res.text() }))
      .catch((error) => ({ status: 0, html: String(error.message) }));
    const readable = direct.status === 200 && /fighter|record/i.test(direct.html) && !/challenge|captcha|just a moment/i.test(direct.html);
    if (!readable) {
      throw new Skip(
        `Sherdog is not answering from here either (${direct.status || direct.html.slice(0, 60)}); ` +
          `the importer said "${outcome.reason}"`,
      );
    }
  }
  throw new Error(JSON.stringify(outcome).slice(0, 160));
});

await step("a Tapology link fails honestly", async () => {
  const outcome = await page.evaluate(async (base) => {
    const res = await fetch(`${base}/api/import-record`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://www.tapology.com/fightcenter/fighters/somebody" }),
    });
    return res.json();
  }, BASE);
  if (outcome.ok) throw new Error("claimed to have read Tapology");
  return outcome.reason?.slice(0, 50);
});

/**
 * The notice the consent text links to. It is the one page on the site whose
 * absence would be a broken link inside the thing a fighter just agreed to.
 */
await step("the privacy notice is where the form points", async () => {
  const response = await page.goto(`${BASE}/privacy`, { waitUntil: "networkidle0" });
  if (response.status() !== 200) throw new Error(`got ${response.status()}, wanted 200`);
  const body = await textOf(page);
  for (const want of ["privacy notice", "promoter", "sponsors", "180 days"]) {
    if (!body.includes(want)) throw new Error(`missing "${want}"`);
  }
});

await step("a made-up token is not a way in", async () => {
  const res = await page.evaluate(
    async (base) => (await fetch(`${base}/f/definitely-not-a-real-token`)).status,
    BASE,
  );
  if (res !== 404) throw new Error(`got ${res}, wanted 404`);
});

/**
 * The programme is cached at the edge for a stranger and never for a promoter.
 * The rule named the session cookie, which is __Host- prefixed off localhost,
 * so it matched in development and nothing in production and signed-in
 * promoters were handed cacheable pages (bug 37). Checked from both sides.
 */
await step("the programme is cacheable for strangers only", async () => {
  const stranger = (await fetch(`${BASE}/e/${slug}`)).headers.get("cache-control") ?? "";
  const promoter = await page.evaluate(
    async (base, s) => (await fetch(`${base}/e/${s}`, { credentials: "include" })).headers.get("cache-control") ?? "",
    BASE,
    slug,
  );
  if (!/\bpublic\b/.test(stranger) || !/s-maxage=60\b/.test(stranger)) {
    // `next dev` answers every page no-store whatever the config says; the
    // rule is exercised under the Workers runtime, which is `npm run preview`.
    if (/no-store/.test(stranger) && /localhost:3\d{3}/.test(BASE)) {
      throw new Skip(`the dev server says "${stranger}"; run against npm run preview to check this`);
    }
    throw new Error(`a stranger got "${stranger}", wanted public, s-maxage=60`);
  }
  if (/\bpublic\b/.test(promoter)) throw new Error(`a signed-in promoter got "${promoter}"`);
  return `stranger "${stranger}", promoter "${promoter || "none"}"`;
});

await step("the pitch video answers a byte range", async () =>
  expectPartial("/clips/hero-faceoff.mp4", await firstTwoBytes(`${BASE}/clips/hero-faceoff.mp4`)),
);

/**
 * A rendered bout out of R2, through /media. The seeded card's videos are files
 * under public/, so a local run usually has none; the step says so rather than
 * passing on a video it never fetched.
 */
await step("a rendered bout answers a byte range", async () => {
  const html = await (await fetch(`${BASE}/e/${slug}`)).text();
  const video = html.match(/\/media\/[^"'\s?#]+\.mp4/)?.[0];
  if (!video) throw new Skip("no /media mp4 on this card (the seeded videos are files under public/)");
  return `${video} ${expectPartial(video, await firstTwoBytes(`${BASE}${video}`))}`;
});

// ------------------------------------------------------- the product pages

/** The two product pages, and the five loops on them (lib/products.ts). */
const PRODUCT_PAGES = [
  { path: "/awards", name: "eventiq awards", clips: ["awards-nominated.mp4", "awards-winner.mp4", "awards-fight-of-the-year.mp4"] },
  { path: "/seminars", name: "eventiq seminars", clips: ["seminars-announcement.mp4", "seminars-countdown.mp4"] },
];

await step("the product pages load, with their pictures", async () => {
  const visitor = await browser.newPage();
  await visitor.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true });
  try {
    for (const product of PRODUCT_PAGES) {
      const res = await visitor.goto(`${BASE}${product.path}`, { waitUntil: "networkidle0" });
      if (res?.status() !== 200) throw new Error(`${product.path} answered ${res?.status()}`);
      const text = await textOf(visitor);
      if (!text.includes(product.name)) throw new Error(`${product.path} does not say ${product.name}`);
      // The examples are invented; the apps' real prospective clients must never show.
      if (deniedCount(text) > 0) {
        throw new Error(`${product.path} names a real prospective client`);
      }
      const media = await visitor.evaluate(async () => {
        const images = [...document.querySelectorAll("main img")];
        for (const img of images) img.loading = "eager";
        await Promise.all(images.map((img) => img.decode().catch(() => {})));
        return {
          broken: images.filter((img) => !img.complete || img.naturalWidth === 0).map((img) => img.getAttribute("src")),
          videos: [...document.querySelectorAll("main video")].map((v) => v.getAttribute("src")),
          unlabelled: images.filter((img) => !img.alt).length,
        };
      });
      if (media.broken.length) throw new Error(`${product.path} has broken images: ${media.broken.join(", ")}`);
      if (media.unlabelled) throw new Error(`${product.path} has ${media.unlabelled} images without alt text`);
      const expected = product.clips.map((c) => `/clips/${c}`).sort();
      if (JSON.stringify([...new Set(media.videos)].sort()) !== JSON.stringify(expected)) {
        throw new Error(`${product.path} plays ${media.videos.join(", ")}, wanted ${expected.join(", ")}`);
      }
      await shot(visitor, `product${product.path.replace("/", "-")}`);
    }
    const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
    for (const product of PRODUCT_PAGES) {
      if (!sitemap.includes(`${product.path}</loc>`)) throw new Error(`the sitemap leaves out ${product.path}`);
    }
    return PRODUCT_PAGES.map((p) => p.path).join(" and ");
  } finally {
    await visitor.close();
  }
});

await step("the product clips answer a byte range", async () => {
  const answers = [];
  for (const clip of PRODUCT_PAGES.flatMap((p) => p.clips)) {
    const got = await firstTwoBytes(`${BASE}/clips/${clip}`);
    answers.push(expectPartial(clip, got));
    if (got.type !== "video/mp4") throw new Error(`${clip} came back as ${got.type}`);
  }
  return `${answers.length} clips, ${answers[0]}`;
});

await step("the homepage links to the product pages", async () => {
  const visitor = await browser.newPage();
  try {
    await visitor.goto(`${BASE}/`, { waitUntil: "networkidle0" });
    for (const product of PRODUCT_PAGES) {
      if (!(await visitor.$(`main a[href="${product.path}"]`))) throw new Error(`no link to ${product.path} on the homepage`);
    }
    // A client-side navigation, so the condition is the address, not a load event.
    await visitor.click('main a[href="/awards"]');
    await visitor.waitForFunction((p) => location.pathname === p, { timeout: 30000 }, "/awards");
    if (new URL(visitor.url()).pathname !== "/awards") throw new Error(`landed on ${visitor.url()}`);
    // A client-side navigation, so the condition is the address, not a load event.
    await visitor.click('footer a[href="/seminars"]');
    await visitor.waitForFunction((p) => location.pathname === p, { timeout: 30000 }, "/seminars");
    if (new URL(visitor.url()).pathname !== "/seminars") throw new Error(`landed on ${visitor.url()}`);
    await visitor.waitForFunction(() => document.querySelector("h1")?.textContent?.includes("link"), { timeout: 30000 });
  } finally {
    await visitor.close();
  }
});

await step("signing out locks the dashboard again", async () => {
  await page.goto(`${BASE}/promoter/e/${slug}`, { waitUntil: "networkidle0" });
  await readyText(page, "Sign out");
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle0", timeout: 30000 }).catch(() => {}),
    clickText(page, "Sign out"),
  ]);
  await page.goto(`${BASE}/promoter`, { waitUntil: "networkidle0" });
  if (!page.url().includes("/login")) throw new Error("still signed in");
});

await browser.close();
await writeFile(`${OUT}/base.txt`, `${BASE}\n`);
if (skipped.length > 0) console.log(`\nSkipped, not passed: ${skipped.join("; ")}`);
console.log(`\n${failures} failed, ${skipped.length} skipped. Screenshots in ${OUT}`);
process.exit(failures ? 1 : 0);

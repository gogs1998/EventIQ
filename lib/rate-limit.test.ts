import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  IMPORT_LOOKUPS_PER_MINUTE,
  LOGIN_ATTEMPTS_PER_MINUTE,
  TRACK_WRITES_PER_MINUTE,
  addressBucket,
  callerKey,
} from "@/lib/rate-limit";
import {
  FETCHES_PER_HOUR,
  UNATTRIBUTED_SCOPE,
  eventScope,
  openLookupScope,
  promoterScope,
  withinFetchBudget,
} from "@/lib/record-import";

const requestWith = (headers: Record<string, string>) =>
  new Request("https://eventiq.win/api/import-record", { method: "POST", headers });

describe("callerKey", () => {
  /**
   * Cloudflare sets CF-Connecting-IP itself on every request that reaches the
   * Worker, so it is the one address here the caller cannot choose. Preferring a
   * header the caller writes would make the limit opt-out.
   */
  it("prefers the address the edge sets over anything the caller sends", () => {
    expect(
      callerKey(
        requestWith({ "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1" })
          .headers,
      ),
    ).toBe("203.0.113.7");
  });

  it("falls back to the first forwarded address when there is no edge one", () => {
    expect(callerKey(requestWith({ "x-forwarded-for": "198.51.100.1, 203.0.113.9" }).headers)).toBe(
      "198.51.100.1",
    );
  });

  it("puts everything it cannot attribute in one bucket rather than letting it past", () => {
    expect(callerKey(requestWith({}).headers)).toBe("unattributed");
    expect(callerKey(requestWith({ "cf-connecting-ip": "  " }).headers)).toBe("unattributed");
  });
});

describe("addressBucket", () => {
  it("counts an IPv4 address as itself", () => {
    expect(addressBucket("203.0.113.7")).toBe("203.0.113.7");
  });

  it("counts every address in one IPv6 /64 as one caller", () => {
    const a = addressBucket("2001:db8:85a3:12::8a2e:370:7334");
    expect(a).toBe("2001:db8:85a3:12::/64");
    expect(addressBucket("2001:0DB8:85a3:0012:ffff:ffff:ffff:1")).toBe(a);
    expect(addressBucket("2001:db8:85a3:13::1")).not.toBe(a);
    expect(addressBucket("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(addressBucket("::1")).toBe("0:0:0:0::/64");
  });

  it("counts an IPv4 address written as IPv6 as the IPv4 address", () => {
    expect(addressBucket("::ffff:203.0.113.7")).toBe("203.0.113.7");
  });

  it("leaves something it cannot parse as it was, rather than merging it with others", () => {
    expect(addressBucket("not:an:address")).toBe("not:an:address");
  });

  it("is what callerKey answers with", () => {
    expect(callerKey(requestWith({ "cf-connecting-ip": "2001:db8:1:2:3:4:5:6" }).headers)).toBe(
      "2001:db8:1:2::/64",
    );
  });
});

describe("the allowance", () => {
  it("is loose enough for a promoter working down a card by hand", () => {
    expect(IMPORT_LOOKUPS_PER_MINUTE).toBeGreaterThanOrEqual(5);
    expect(IMPORT_LOOKUPS_PER_MINUTE).toBeLessThanOrEqual(60);
  });

  /**
   * The binding enforces the number and the constant documents it, which is
   * exactly the arrangement that let PBKDF2's iteration count drift away from
   * what production was actually running. So they are asserted to agree.
   */
  it("says the same thing as the binding that enforces it", () => {
    const config = JSON.parse(
      readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(
        /^\s*\/\/.*$/gm,
        "",
      ),
    ) as { ratelimits: { name: string; simple: { limit: number; period: number } }[] };

    const simpleOf = (name: string) =>
      config.ratelimits.find((entry) => entry.name === name)?.simple;

    expect(simpleOf("IMPORT_LOOKUPS")).toEqual({ limit: IMPORT_LOOKUPS_PER_MINUTE, period: 60 });
    expect(simpleOf("LOGIN_ATTEMPTS")).toEqual({ limit: LOGIN_ATTEMPTS_PER_MINUTE, period: 60 });
    expect(simpleOf("TRACK_WRITES")).toEqual({ limit: TRACK_WRITES_PER_MINUTE, period: 60 });
  });

  it("leaves room for somebody who has genuinely forgotten their password", () => {
    expect(LOGIN_ATTEMPTS_PER_MINUTE).toBeGreaterThanOrEqual(5);
    expect(LOGIN_ATTEMPTS_PER_MINUTE).toBeLessThanOrEqual(20);
  });

  it("leaves room for a spectator reading a full card", () => {
    expect(TRACK_WRITES_PER_MINUTE).toBeGreaterThanOrEqual(30);
  });
});

/**
 * The per-address limiter counts per Cloudflare location, so a caller spread
 * across several gets more than their share of it. This is the bound that does
 * not depend on telling callers apart, and it is the one that actually caps how
 * many rows the open endpoint can put in D1.
 */
describe("the hourly fetch budget", () => {
  it("lets a promoter get through two full cards' worth of fighters", () => {
    expect(withinFetchBudget(0)).toBe(true);
    expect(withinFetchBudget(60)).toBe(true);
    expect(FETCHES_PER_HOUR).toBeGreaterThanOrEqual(60);
  });

  it("refuses once the hour's allowance is spent, rather than at some point after", () => {
    expect(withinFetchBudget(FETCHES_PER_HOUR - 1)).toBe(true);
    expect(withinFetchBudget(FETCHES_PER_HOUR)).toBe(false);
    expect(withinFetchBudget(FETCHES_PER_HOUR + 5000)).toBe(false);
  });
});

/**
 * The open endpoint's scope comes from a session or from nothing, never from a
 * slug in the body: a slug is public, and naming one used to spend that card's
 * hour. A fighter's lookup is counted against their show through their invite.
 */
describe("openLookupScope", () => {
  it("counts a signed-in promoter against their own allowance", () => {
    expect(openLookupScope("pr_cage")).toBe(promoterScope("pr_cage"));
  });

  it("puts everybody else in the shared allowance, which no show depends on", () => {
    expect(openLookupScope(null)).toBe(UNATTRIBUTED_SCOPE);
    expect(openLookupScope(undefined)).toBe(UNATTRIBUTED_SCOPE);
    expect(openLookupScope("")).toBe(UNATTRIBUTED_SCOPE);
    expect(UNATTRIBUTED_SCOPE).not.toBe(eventScope("ev_1"));
  });
});

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DENYLIST, deniedCount, hashPhrase, ngrams, normalise } from "./denylist.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const BINARY = /\.(png|jpe?g|webp|gif|ico|mp4|webm|woff2?|ttf|otf|onnx|pdf|zip|gz)$/i;

describe("the denylist check", () => {
  const list = { salt: "test-salt", hashes: [hashPhrase("Northbank Arena", "test-salt"), hashPhrase("zed", "test-salt")] };

  it("finds a phrase however it is cased, punctuated or split", () => {
    expect(deniedCount("Live at the NORTHBANK  arena!", list)).toBe(1);
    expect(deniedCount("northbank-arena.example", list)).toBe(1);
    expect(deniedCount("Northbank\n   Arena", list)).toBe(1);
    expect(deniedCount("Zed and the Northbank Arena", list)).toBe(2);
  });

  it("matches whole words, not fragments of them", () => {
    expect(deniedCount("Northbanks arenas", list)).toBe(0);
    expect(deniedCount("zedonk", list)).toBe(0);
    expect(deniedCount("Northbank and its arena", list)).toBe(0);
  });

  it("strips accents before comparing", () => {
    expect(normalise("Zéd")).toBe("zed");
    expect(deniedCount("ZÉD", list)).toBe(1);
  });

  it("cuts text into runs of one to four words", () => {
    expect([...ngrams("a b c d e")]).toContain("b c d e");
    expect([...ngrams("a b c d e")]).not.toContain("a b c d e");
  });

  it("holds a salt and well-formed hashes, never plaintext", () => {
    expect(DENYLIST.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(DENYLIST.hashes.length).toBeGreaterThan(0);
    for (const hash of DENYLIST.hashes) expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

/**
 * Every file in the repository, docs and fixtures included, untracked ones too
 * so a name is caught before it is committed rather than after it is public.
 * Gitignored files are left alone: denylist.local.txt is the plaintext.
 */
describe("the repository", () => {
  it("names no real prospective client, venue or person", () => {
    const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\0")
      .filter((f) => f && !BINARY.test(f));
    const offending = [];
    for (const file of files) {
      let text;
      try {
        text = readFileSync(path.join(ROOT, file), "utf8");
      } catch {
        continue; // deleted in the working tree
      }
      if (deniedCount(text) > 0) offending.push(file);
    }
    expect(offending).toEqual([]);
  }, 60_000);
});

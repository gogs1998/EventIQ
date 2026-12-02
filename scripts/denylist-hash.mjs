#!/usr/bin/env node
/**
 * Turns the plaintext list of names that must never be published into the
 * hashes scripts/denylist.json holds. The plaintext stays on the owner's
 * machine: denylist.local.txt at the repository root is gitignored.
 *
 *   node scripts/denylist-hash.mjs              # rewrite denylist.json from denylist.local.txt
 *   node scripts/denylist-hash.mjs other.txt    # from another file
 *
 * One name per line, one to four words; blank lines and lines starting # are
 * skipped. A name that runs to more than four words is refused rather than
 * silently never matched. The salt is kept, so hashes already committed stay
 * valid; the list is replaced wholesale, so the file is the whole list.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DENYLIST, MAX_WORDS, hashPhrase, normalise } from "./denylist.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const input = path.resolve(process.argv[2] ?? path.join(ROOT, "denylist.local.txt"));

const phrases = readFileSync(input, "utf8")
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"))
  .map(normalise)
  .filter(Boolean);

const tooLong = phrases.filter((p) => p.split(" ").length > MAX_WORDS);
if (tooLong.length) {
  console.error(`${tooLong.length} line(s) run to more than ${MAX_WORDS} words; shorten them to the distinctive part.`);
  process.exit(1);
}

const hashes = [...new Set(phrases.map((p) => hashPhrase(p, DENYLIST.salt)))].sort();
writeFileSync(
  path.join(import.meta.dirname, "denylist.json"),
  `${JSON.stringify({ salt: DENYLIST.salt, hashes }, null, 2)}\n`,
);
console.log(`${hashes.length} hashes written to scripts/denylist.json.`);

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Names that must never appear anywhere public, checked without being written
 * down. The product pages' apps were built for real prospective clients; their
 * names, venues and the people on their events are kept out of every page and
 * every file in this public repository, including the test that keeps them out.
 *
 * Each entry in denylist.json is the SHA-256 of `salt:phrase`, where a phrase is
 * one to four words after normalising. Text is normalised the same way, cut into
 * every run of one to four words, and each run hashed and looked up. The salt is
 * public, so this stops a casual reader and a search engine, not a determined
 * guesser; it is the strongest thing a public file can do.
 *
 * Add names with `node scripts/denylist-hash.mjs`, which reads the gitignored
 * denylist.local.txt and rewrites denylist.json.
 */

export const MAX_WORDS = 4;

const LIST = JSON.parse(readFileSync(path.join(import.meta.dirname, "denylist.json"), "utf8"));

/** @param {string} text */
export function normalise(text) {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * @param {string} phrase
 * @param {string} [salt]
 */
export function hashPhrase(phrase, salt = LIST.salt) {
  return createHash("sha256").update(`${salt}:${normalise(phrase)}`).digest("hex");
}

/**
 * Every distinct run of one to four words in the text.
 * @param {string} text
 */
export function ngrams(text) {
  const words = normalise(text).split(" ").filter(Boolean);
  const out = new Set();
  for (let i = 0; i < words.length; i++) {
    for (let n = 1; n <= MAX_WORDS && i + n <= words.length; n++) out.add(words.slice(i, i + n).join(" "));
  }
  return out;
}

/**
 * How many denied phrases the text contains. Deliberately not which: a failure
 * message that printed the phrase would publish it in a CI log.
 * @param {string} text
 * @param {{ salt: string, hashes: string[] }} [list]
 */
export function deniedCount(text, list = LIST) {
  const hashes = new Set(list.hashes);
  let count = 0;
  for (const gram of ngrams(text)) if (hashes.has(hashPhrase(gram, list.salt))) count++;
  return count;
}

export const DENYLIST = /** @type {{ salt: string, hashes: string[] }} */ (LIST);

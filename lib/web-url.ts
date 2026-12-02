/**
 * A website address a promoter typed, as something safe to put in an href.
 *
 * A sponsor's link is rendered on every public programme as `<a href>`, so a
 * value of `javascript:…` was a script that ran at our origin, with a promoter's
 * cookie in scope if the promoter was the one previewing it. The scheme is the
 * whole question: only http and https come out of here, whatever was typed.
 *
 * "mouthguards.pro" with no scheme is what people type, so it is read as
 * https rather than refused. Anything that does not then parse as a web address
 * with a dotted host is null, and the caller decides whether that is a refusal
 * (on the way in) or simply no link (on the way out, for a row written before
 * this check existed).
 */
export function webUrl(input: string | null | undefined): string | null {
  const typed = input?.trim();
  if (!typed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (!parsed.hostname.includes(".") || parsed.username || parsed.password) return null;
  return parsed.href;
}

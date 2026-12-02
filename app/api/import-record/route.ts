import { getDb } from "@/lib/db";
import { TOO_MANY_LOOKUPS, importRecord, openLookupScope } from "@/lib/record-import";
import { withinImportLimit } from "@/lib/rate-limit";
import { currentPromoter } from "@/lib/session";

/**
 * Fetches and parses one record page. The fighter's questionnaire no longer
 * comes here (it has `lookupRecord`, bound to the invite); this is the promoter's
 * preview and anybody else.
 *
 * Open without a token on purpose. It reads nothing and writes nothing except a
 * cache row, and putting it behind an invite would stop a promoter using the
 * same tool to fill in the fighters who never reply — which is the more valuable
 * half of this feature.
 *
 * Three things keep that from being a liability. parseProfileUrl is a strict
 * allowlist of two hosts and one path shape each, so the reachable set is
 * Sherdog fighter pages and nothing else. The URL it returns is rebuilt from the
 * slug, so one fighter is one cache row and one outbound request however the
 * link was decorated. And the caller is rate limited, because neither of the
 * other two bounds how often somebody can ask.
 */
export async function POST(request: Request) {
  if (!(await withinImportLimit(request))) {
    return Response.json(TOO_MANY_LOOKUPS, { status: 429 });
  }

  let url: unknown;
  try {
    ({ url } = (await request.json()) as { url?: unknown });
  } catch {
    return Response.json({ ok: false, kind: "not-a-profile" });
  }

  if (typeof url !== "string") {
    return Response.json({ ok: false, kind: "not-a-profile" });
  }

  const db = await getDb();

  // Which allowance this lookup is counted against: never anything the body
  // says, because a show's slug is public and naming one let a stranger spend
  // that card's hour (openLookupScope). A fighter's lookup does not come here;
  // it is a server action bound to their invite.
  const scope = openLookupScope((await currentPromoter())?.id);

  const outcome = await importRecord(db, url, scope);
  return Response.json(outcome);
}

import {
  OEKOBAUDAT_AFFILIATION_NOTICE,
  OEKOBAUDAT_PORTAL_URL,
  OEKOBAUDAT_SCOPE_NOTE,
  OEKOBAUDAT_SOURCE_NAME,
  OEKOBAUDAT_TERMS_URL,
  oekobaudatStore,
  publicReleaseMetadata,
} from "@/lib/oekobaudat";

export const dynamic = "force-dynamic";

/**
 * GET /api/oekobaudat/releases: metadata index of unmodified official ÖKOBAUDAT
 * releases mirrored on lcadata.ch, with release identifier, SHA-256, retrieval
 * date, source attribution, terms link, and non-affiliation notice.
 */
export async function GET() {
  try {
    const records = await oekobaudatStore().listRecords();
    return Response.json(
      {
        source: OEKOBAUDAT_SOURCE_NAME,
        portalUrl: OEKOBAUDAT_PORTAL_URL,
        termsUrl: OEKOBAUDAT_TERMS_URL,
        affiliationNotice: OEKOBAUDAT_AFFILIATION_NOTICE,
        scopeNote: OEKOBAUDAT_SCOPE_NOTE,
        releases: records.map(publicReleaseMetadata),
      },
      {
        headers: {
          "Cache-Control": "public, max-age=300, s-maxage=600, stale-while-revalidate=86400",
        },
      },
    );
  } catch (error) {
    console.error("[oekobaudat]", error);
    return Response.json({ success: false, error: "Internal error" }, { status: 500 });
  }
}

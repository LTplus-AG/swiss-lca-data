import { NextResponse } from "next/server";
import { kbob, SCHEMA_VERSION } from "@/lib/kbob";
import { errorResponse } from "@/api/kbob/lib/respond";

export const dynamic = "force-dynamic";

/** GET /api/v1/kbob/versions: published KBOB versions, newest first, with immutable download URLs. */
export async function GET() {
  try {
    const { current, versions } = await kbob().published();
    return NextResponse.json(
      {
        schemaVersion: SCHEMA_VERSION,
        current: current?.id ?? null,
        versions: versions.map((v) => ({
          id: v.id,
          version: v.version,
          publishedAt: v.publishedAt,
          ingestedAt: v.ingestedAt,
          sha256: v.sha256,
          sourceUrl: v.sourceUrl,
          materialsCount: v.materialsCount,
          warnings: v.warnings,
          current: v.id === current?.id,
          download: `/api/v1/kbob/datasets/${v.id}.json`,
        })),
      },
      { headers: { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=3600" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

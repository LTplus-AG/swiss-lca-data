import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { compareVersions } from "@/lib/kbob/publications";
import { errorResponse } from "@/api/kbob/lib/respond";

export const dynamic = "force-dynamic";

/**
 * Published KBOB versions, newest first, one entry per label. Shape unchanged for existing consumers:
 * { success, versions: [{ version, publishDate, date, materialsCount, ingestedAt, isCurrent }], currentVersion,
 *   pendingVersion: { version, publishDate, url, filename, timestamp, materialsCount } | null }
 */
export async function GET() {
  try {
    const [{ current, versions }, state] = await Promise.all([kbob().published(), kbob().getState()]);
    const pending = state.versions
      .filter((v) => v.status === "pending")
      .sort((a, b) => compareVersions(b.version, a.version))[0];
    return NextResponse.json({
      success: true,
      versions: versions.map((v) => ({
        version: v.version,
        publishDate: v.publishedAt,
        date: v.ingestedAt,
        materialsCount: v.materialsCount,
        ingestedAt: v.ingestedAt,
        isCurrent: v.id === current?.id,
      })),
      currentVersion: current?.version ?? null,
      pendingVersion: pending
        ? {
            version: pending.version,
            publishDate: pending.publishedAt,
            url: pending.sourceUrl,
            filename: decodeURIComponent(pending.sourceUrl.split("/").pop() ?? ""),
            timestamp: pending.ingestedAt,
            materialsCount: pending.materialsCount,
          }
        : null,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

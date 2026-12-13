import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { compareVersions } from "@/lib/kbob/publications";
import { errorResponse } from "@/api/kbob/lib/respond";
import { hasAdminKey } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * Published KBOB versions, newest first, one entry per label. Shape unchanged for existing consumers:
 * { success, versions: [{ version, publishDate, date, materialsCount, ingestedAt, isCurrent }], currentVersion,
 *   pendingVersion: { version, publishDate, url, filename, timestamp, materialsCount } | null }
 * pendingVersion is only filled for an admin key: an unapproved release is not public.
 */
export async function GET(request: Request) {
  try {
    const admin = hasAdminKey(request);
    const [{ current, versions }, state] = await Promise.all([kbob().published(), admin ? kbob().getState() : null]);
    const pending = state?.versions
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
            filename: pending.sourceUrl.split("/").pop(),
            timestamp: pending.ingestedAt,
            materialsCount: pending.materialsCount,
          }
        : null,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

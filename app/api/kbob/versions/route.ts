import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { compareVersions } from "@/lib/kbob/publications";
import { errorResponse } from "@/api/kbob/lib/respond";

export const dynamic = "force-dynamic";

/**
 * Published KBOB versions, newest first. Shape unchanged for existing consumers:
 * { success, versions: [{ version, publishDate, date, materialsCount, ingestedAt, isCurrent }], currentVersion, pendingVersion }
 */
export async function GET() {
  try {
    const state = await kbob().getState();
    const newestFirst = [...state.versions].sort((a, b) => compareVersions(b.version, a.version));
    const pending = newestFirst.find((v) => v.status === "pending");
    return NextResponse.json({
      success: true,
      versions: newestFirst
        .filter((v) => v.status === "approved")
        .map((v) => ({
          version: v.version,
          publishDate: v.publishedAt,
          date: v.ingestedAt,
          materialsCount: v.materialsCount,
          ingestedAt: v.ingestedAt,
          isCurrent: v.version === state.current,
        })),
      currentVersion: state.current,
      pendingVersion: pending
        ? { version: pending.version, publishDate: pending.publishedAt, url: pending.sourceUrl, materialsCount: pending.materialsCount }
        : null,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

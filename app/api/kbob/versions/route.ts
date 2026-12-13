import { NextResponse } from "next/server";
import { kbob, type VersionRecord } from "@/lib/kbob";
import { compareVersions } from "@/lib/kbob/publications";
import { errorResponse } from "@/api/kbob/lib/respond";

export const dynamic = "force-dynamic";

/**
 * Published KBOB versions, newest first, one entry per label. Shape unchanged for existing consumers:
 * { success, versions: [{ version, publishDate, date, materialsCount, ingestedAt, isCurrent }], currentVersion, pendingVersion }
 */
export async function GET() {
  try {
    const { current, versions } = await kbob().getState();
    // One entry per label: the current record, else the newest approved ingest.
    const byLabel = new Map<string, VersionRecord>();
    for (const v of [...versions].sort((a, b) => b.ingestedAt.localeCompare(a.ingestedAt))) {
      if (v.status === "approved" && (!byLabel.has(v.version) || v.id === current?.id)) byLabel.set(v.version, v);
    }
    const published = [...byLabel.values()].sort((a, b) => compareVersions(b.version, a.version));
    const pending = versions
      .filter((v) => v.status === "pending")
      .sort((a, b) => compareVersions(b.version, a.version))[0];
    return NextResponse.json({
      success: true,
      versions: published.map((v) => ({
        version: v.version,
        publishDate: v.publishedAt,
        date: v.ingestedAt,
        materialsCount: v.materialsCount,
        ingestedAt: v.ingestedAt,
        isCurrent: v.id === current?.id,
      })),
      currentVersion: current?.version ?? null,
      pendingVersion: pending
        ? { version: pending.version, publishDate: pending.publishedAt, url: pending.sourceUrl, materialsCount: pending.materialsCount }
        : null,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

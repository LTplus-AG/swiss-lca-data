import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { compareVersions } from "@/lib/kbob/publications";

export const dynamic = "force-dynamic";

const PRE_V1_VERSIONS_KEY = "kbob/versions";
const PRE_V1_CURRENT_KEY = "kbob/current_version";

/**
 * Published KBOB versions, newest first. Shape unchanged for existing consumers:
 * { success, versions: [{ version, publishDate, date, materialsCount, ingestedAt, isCurrent }], currentVersion, pendingVersion }
 */
export async function GET() {
  try {
    const state = await kbob().getState();
    if (state.versions.length === 0 && !process.env.KBOB_STORE_DIR) return NextResponse.json(await preV1());

    const pending = state.versions.find((v) => v.version === state.pending);
    return NextResponse.json({
      success: true,
      versions: state.versions
        .filter((v) => v.status === "approved")
        .sort((a, b) => compareVersions(b.version, a.version))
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
    console.error("[kbob] versions failed", error);
    return NextResponse.json({ success: false, error: (error as Error).message }, { status: 500 });
  }
}

/** What prod served before the v1 store had any version. */
async function preV1() {
  const { kv } = await import("@vercel/kv");
  const [versions, currentVersion] = await Promise.all([
    kv.get<{ version: string }[]>(PRE_V1_VERSIONS_KEY),
    kv.get<string>(PRE_V1_CURRENT_KEY),
  ]);
  return { success: true, versions: versions ?? [], currentVersion, pendingVersion: null };
}

import { NextResponse } from "next/server";
import { kbob, type LegacyMaterial } from "@/lib/kbob";

export type LoadedMaterials = { version: string; materials: LegacyMaterial[] };

/**
 * Materials in the shape /api/kbob/* has always served.
 * `version` is a KBOB version label ("9.0") or empty/"current". An unknown
 * explicit version returns null. No approved current version throws, so
 * routes answer with an error instead of an empty list clients might cache.
 */
export async function loadMaterials(version?: string | null): Promise<LoadedMaterials | null> {
  const wanted = version && version !== "current" ? version : "current";
  const loaded = await kbob().getLegacyMaterials(wanted);
  if (!loaded && wanted === "current") throw new Error("No approved KBOB version is current yet.");
  return loaded;
}

/** Not an empty success for an unknown version: clients would cache an empty dataset as valid. */
export const unknownVersion = (version: string | null) =>
  NextResponse.json({ success: false, error: `Unknown or unpublished KBOB version "${version}".` }, { status: 404 });

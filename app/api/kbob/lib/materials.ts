import { kbob, UnknownVersionError, type LegacyMaterial } from "@/lib/kbob";

export type LoadedMaterials = { version: string; materials: LegacyMaterial[] };

/**
 * Materials in the shape /api/kbob/* has always served. `version` is a KBOB
 * label ("9.0"); empty means current. An unknown version throws
 * UnknownVersionError (404); no current version throws (500), so clients never
 * get an empty list they might cache.
 */
/** Materials with any field containing `term`, case-insensitive; all of them for an empty term. */
export function searchMaterials(materials: LegacyMaterial[], term: string): LegacyMaterial[] {
  const wanted = term.toLowerCase();
  if (!wanted) return materials;
  return materials.filter((m) => Object.values(m).some((v) => v?.toString().toLowerCase().includes(wanted)));
}

export async function loadMaterials(version?: string | null): Promise<LoadedMaterials> {
  const wanted = version || "current";
  const loaded = await kbob().getLegacyMaterials(wanted);
  if (loaded) return loaded;
  throw wanted === "current" ? new Error("No approved KBOB version is current yet.") : new UnknownVersionError(wanted);
}

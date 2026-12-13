import { kbob, type LegacyMaterial } from "@/lib/kbob";

export type LoadedMaterials = { version: string; materials: LegacyMaterial[] };

/**
 * Materials in the shape /api/kbob/* has always served.
 * `version` is a KBOB version label ("9.0") or empty/"current".
 */
export function loadMaterials(version?: string | null): Promise<LoadedMaterials | null> {
  return kbob().getLegacyMaterials(version && version !== "current" ? version : "current");
}

import { kbob, type LegacyMaterial } from "@/lib/kbob";
import { getBlobContent } from "./storage";

export type LoadedMaterials = { version: string; materials: LegacyMaterial[] };

// Keys written before the v1 store existed. Read-only, until the first
// version is approved in the new store; then this fallback stops being used.
const PRE_V1_MATERIALS_KEY = "kbob/materials.json";
const PRE_V1_CURRENT_VERSION_KEY = "kbob/current_version";

/**
 * Materials in the shape /api/kbob/* has always served.
 * `version` is a KBOB version label ("9.0") or empty/"current".
 */
export async function loadMaterials(version?: string | null): Promise<LoadedMaterials | null> {
  const wanted = version && version !== "current" ? version : "current";
  return (await kbob().getLegacyMaterials(wanted)) ?? (await loadPreV1(wanted));
}

async function loadPreV1(version: string): Promise<LoadedMaterials | null> {
  if (process.env.KBOB_STORE_DIR) return null; // local store: no old data to fall back to
  if (version !== "current") {
    const json = await getBlobContent(`kbob/materials_v${version}.json`);
    return json ? { version, materials: JSON.parse(json) } : null;
  }
  const { kv } = await import("@vercel/kv");
  const [materials, current] = await Promise.all([
    kv.get<LegacyMaterial[]>(PRE_V1_MATERIALS_KEY),
    kv.get<string>(PRE_V1_CURRENT_VERSION_KEY),
  ]);
  return materials?.length ? { version: current ?? "current", materials } : null;
}

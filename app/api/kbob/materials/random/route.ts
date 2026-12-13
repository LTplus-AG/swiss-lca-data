import { NextResponse } from "next/server";
import { loadMaterials } from "@/api/kbob/lib/materials";
import { errorResponse } from "@/api/kbob/lib/respond";

/** `?count=10&version=9.0`: a random sample. Kept for existing consumers. */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const count = Math.max(0, parseInt(searchParams.get("count") || "10", 10) || 0);
    const { version, materials } = await loadMaterials(searchParams.get("version"));
    const sample = [...materials];
    for (let i = sample.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [sample[i], sample[j]] = [sample[j], sample[i]];
    }
    const picked = sample.slice(0, count);
    return NextResponse.json({ success: true, version, materials: picked, count: picked.length, totalMaterials: materials.length });
  } catch (error) {
    return errorResponse(error);
  }
}

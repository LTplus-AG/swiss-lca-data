import { NextResponse } from "next/server";
import { loadMaterials } from "@/api/kbob/lib/materials";
import { errorResponse } from "@/api/kbob/lib/respond";

/** Every current material. Kept for existing consumers; /api/kbob/materials?pageSize=all is the same data. */
export async function GET() {
  try {
    const { version, materials } = await loadMaterials();
    return NextResponse.json({ success: true, version, materials, count: materials.length });
  } catch (error) {
    return errorResponse(error);
  }
}

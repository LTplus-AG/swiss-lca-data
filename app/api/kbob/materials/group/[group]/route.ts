import { NextResponse } from "next/server";
import { loadMaterials } from "@/api/kbob/lib/materials";
import { errorResponse } from "@/api/kbob/lib/respond";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ group: string }> }
) {
  try {
    const { searchParams } = new URL(request.url);
    const version = searchParams.get("version");
    const loaded = await loadMaterials(version);
    // Next has already decoded the path segment; decoding again would turn a literal "%20" into a space.
    const group = (await params).group.toLowerCase();
    const materials = loaded.materials.filter(
      (m) => m.group.toLowerCase() === group
    );

    return NextResponse.json({
      success: true,
      materials,
      count: materials.length,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

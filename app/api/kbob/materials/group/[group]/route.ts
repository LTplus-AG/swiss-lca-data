import { NextResponse } from "next/server";
import { loadMaterials } from "@/api/kbob/lib/materials";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ group: string }> }
) {
  try {
    const { searchParams } = new URL(request.url);
    const loaded = await loadMaterials(searchParams.get("version"));
    const group = safeDecode((await params).group).toLowerCase();
    const materials = (loaded?.materials ?? []).filter(
      (m) => (m.group ?? "").toLowerCase() === group
    );

    return NextResponse.json({
      success: true,
      materials,
      count: materials.length,
    });
  } catch (error) {
    console.error("Failed to fetch materials by group:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to fetch materials by group",
        materials: [],
      },
      { status: 500 }
    );
  }
}

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

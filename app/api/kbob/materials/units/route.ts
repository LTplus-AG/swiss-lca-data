import { NextResponse } from "next/server";
import { loadMaterials } from "@/api/kbob/lib/materials";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const version = searchParams.get("version");

    const loaded = await loadMaterials(version);

    if (!loaded) {
      return NextResponse.json({
        success: true,
        version: version || "current",
        units: [],
        count: 0,
      });
    }
    const materials = loaded.materials;

    // Extract unique units and count their usage
    const unitMap = materials.reduce((acc, material) => {
      if (!material.unit) return acc;

      if (!acc[material.unit]) {
        acc[material.unit] = { unit: material.unit, count: 1 };
      } else {
        acc[material.unit].count++;
      }
      return acc;
    }, {} as Record<string, { unit: string; count: number }>);

    const units = Object.values(unitMap).sort((a, b) =>
      a.unit.localeCompare(b.unit)
    );

    return NextResponse.json({
      success: true,
      version: loaded.version,
      units,
      count: units.length,
    });
  } catch (error) {
    console.error("Error fetching units:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to fetch units",
        units: [],
        count: 0,
      },
      { status: 500 }
    );
  }
}

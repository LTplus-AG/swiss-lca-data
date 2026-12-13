import { NextResponse } from "next/server";
import { loadMaterials, unknownVersion } from "@/api/kbob/lib/materials";

function normalizeUUID(uuid: string): string {
  // Remove any non-alphanumeric characters and convert to uppercase
  return uuid.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ uuid: string }> }
) {
  try {
    const { searchParams } = new URL(request.url);
    const version = searchParams.get("version");
    const loaded = await loadMaterials(version);
    if (!loaded) return unknownVersion(version);

    if (loaded.materials.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: "No materials found",
        },
        { status: 404 }
      );
    }
    const materials = loaded.materials;

    // Normalize the input UUID and the UUIDs in materials for comparison
    const { uuid } = await params;
    const normalizedInputUUID = normalizeUUID(uuid);

    // Find material by UUID (case-insensitive and format-insensitive)
    const material = materials.find(
      (m) => normalizeUUID(m.uuid) === normalizedInputUUID
    );

    if (!material) {
      console.log(`Material not found for UUID: ${uuid}`);
      console.log(`Normalized UUID: ${normalizedInputUUID}`);
      console.log("Available UUIDs:", materials.map((m) => m.uuid).join(", "));

      return NextResponse.json(
        {
          success: false,
          error: "Material not found",
          requestedUUID: uuid,
        },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      version: loaded.version,
      material,
    });
  } catch (error) {
    console.error("Failed to fetch material:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to fetch material",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    );
  }
}

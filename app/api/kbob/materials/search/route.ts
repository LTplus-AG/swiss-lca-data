import { NextResponse } from "next/server";
import { loadMaterials, unknownVersion } from "@/api/kbob/lib/materials";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const query = searchParams.get("query")?.toLowerCase() || "";
    const language = (searchParams.get("language") || "de") as "de" | "fr";
    const version = searchParams.get("version");

    if (!query) {
      return NextResponse.json(
        {
          success: false,
          error: "Search query is required",
          materials: [],
          count: 0,
        },
        { status: 400 }
      );
    }

    const loaded = await loadMaterials(version);

    if (!loaded) return unknownVersion(version);
    if (loaded.materials.length === 0) {
      return NextResponse.json({
        success: true,
        version: version || "current",
        materials: [],
        count: 0,
      });
    }
    const materials = loaded.materials;

    // Search materials based on language preference
    const searchResults = materials.filter((material) => {
      const searchName =
        language === "fr"
          ? material.nameFR.toLowerCase()
          : material.nameDE.toLowerCase();
      return searchName.includes(query);
    });

    return NextResponse.json({
      success: true,
      version: loaded.version,
      materials: searchResults,
      count: searchResults.length,
      query,
      language,
    });
  } catch (error) {
    console.error("Error searching materials:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to search materials",
        materials: [],
        count: 0,
      },
      { status: 500 }
    );
  }
}

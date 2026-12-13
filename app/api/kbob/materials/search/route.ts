import { NextResponse } from "next/server";
import { loadMaterials } from "@/api/kbob/lib/materials";
import { errorResponse } from "@/api/kbob/lib/respond";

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
    return errorResponse(error);
  }
}

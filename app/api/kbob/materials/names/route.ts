import { NextResponse } from "next/server";
import { loadMaterials } from "@/api/kbob/lib/materials";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const language = (searchParams.get("language") || "de") as "de" | "fr";
    const version = searchParams.get("version");

    const loaded = await loadMaterials(version);

    if (!loaded) {
      return NextResponse.json({
        success: true,
        version: version || "current",
        names: [],
        count: 0,
      });
    }
    const materials = loaded.materials;

    // Map to names based on selected language
    const names = materials
      .map((material) => ({
        uuid: material.uuid,
        name: language === "fr" ? material.nameFR : material.nameDE,
      }))
      .filter((item) => item.name && item.uuid); // Filter out any empty names or missing UUIDs

    return NextResponse.json({
      success: true,
      version: loaded.version,
      names: names.sort((a, b) => a.name.localeCompare(b.name)), // Sort alphabetically
      count: names.length,
    });
  } catch (error) {
    console.error("Error fetching material names:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to fetch material names",
        names: [],
        count: 0,
      },
      { status: 500 }
    );
  }
}

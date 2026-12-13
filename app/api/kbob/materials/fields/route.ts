import { NextResponse } from "next/server";
import { loadMaterials } from "@/api/kbob/lib/materials";
import { errorResponse } from "@/api/kbob/lib/respond";

interface MaterialField {
  label: string;
  value: string;
  example?: string | number | null;
}

export async function GET() {
  try {
    // Field names and example values from the first material
    const sampleMaterial = (await loadMaterials()).materials[0];

    const fields: MaterialField[] = Object.entries(sampleMaterial)
      .filter(([key]) => !key.startsWith("_")) // Exclude internal fields
      .map(([key, value]) => ({
        label: key
          .replace(/([A-Z])/g, " $1") // Add spaces before capital letters
          .replace(/^./, (str) => str.toUpperCase()) // Capitalize first letter
          .replace(/DE$/, " (DE)") // Special handling for language suffix
          .replace(/FR$/, " (FR)") // Special handling for language suffix
          .trim(),
        value: key,
        example: value as string | number | null,
      }));

    return NextResponse.json({
      success: true,
      fields,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

import { NextResponse } from "next/server";
import { loadMaterials } from "@/api/kbob/lib/materials";
import { errorResponse } from "@/api/kbob/lib/respond";

const ITEMS_PER_PAGE = 50;

/** `?page=1&search=beton`: current materials, 50 a page. Kept for existing consumers. */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const page = parseInt(searchParams.get("page") || "1", 10);
    const search = (searchParams.get("search") || "").toLowerCase();
    const { materials } = await loadMaterials();
    const found = materials.filter((m) => Object.values(m).some((v) => v?.toString().toLowerCase().includes(search)));
    const start = (page - 1) * ITEMS_PER_PAGE;
    return NextResponse.json({
      materials: {
        data: found.slice(start, start + ITEMS_PER_PAGE),
        totalPages: Math.ceil(found.length / ITEMS_PER_PAGE),
        currentPage: page,
        totalItems: found.length,
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

import { NextResponse } from "next/server";
import { loadMaterials, searchMaterials } from "@/api/kbob/lib/materials";
import { errorResponse } from "@/api/kbob/lib/respond";

const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 100;

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const page = parseInt(searchParams.get("page") || "1", 10);
    const search = searchParams.get("search") || "";
    const pageSizeParam = searchParams.get("pageSize");
    const version = searchParams.get("version");

    // Handle 'all' page size or use default/max limits
    const pageSize =
      pageSizeParam === "all"
        ? Number.MAX_SAFE_INTEGER
        : Math.min(
            parseInt(pageSizeParam || String(DEFAULT_PAGE_SIZE), 10),
            MAX_PAGE_SIZE,
          );

    const loaded = await loadMaterials(version);
    const filteredMaterials = searchMaterials(loaded.materials, search);

    // Calculate pagination
    const totalMaterials = filteredMaterials.length;
    const totalPages =
      pageSizeParam === "all" ? 1 : Math.ceil(totalMaterials / pageSize);
    const startIndex = pageSizeParam === "all" ? 0 : (page - 1) * pageSize;
    const endIndex =
      pageSizeParam === "all" ? totalMaterials : startIndex + pageSize;
    const paginatedMaterials = filteredMaterials.slice(startIndex, endIndex);

    return NextResponse.json({
      success: true,
      version: loaded.version,
      materials: paginatedMaterials,
      count: paginatedMaterials.length,
      totalMaterials,
      totalPages,
      currentPage: pageSizeParam === "all" ? 1 : page,
      pageSize: pageSizeParam === "all" ? "all" : pageSize,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

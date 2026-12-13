import { NextResponse } from "next/server";
import { loadMaterials } from "@/api/kbob/lib/materials";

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
          MAX_PAGE_SIZE
        );

    const loaded = await loadMaterials(version);

    if (!loaded) {
      // Not an empty success: clients would cache an empty dataset as valid.
      return NextResponse.json({ success: false, error: `Unknown or unpublished KBOB version "${version}".` }, { status: 404 });
    }
    const materials = loaded.materials;

    // Filter materials if search term is provided
    let filteredMaterials = materials;
    if (search) {
      const searchLower = search.toLowerCase();
      filteredMaterials = materials.filter((material) =>
        Object.values(material).some((value) =>
          value?.toString().toLowerCase().includes(searchLower)
        )
      );
    }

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
    console.error("Error fetching materials:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to fetch materials",
        materials: [],
        count: 0,
        totalMaterials: 0,
        totalPages: 0,
        currentPage: 1,
        pageSize: DEFAULT_PAGE_SIZE,
      },
      { status: 500 },
    );
  }
}

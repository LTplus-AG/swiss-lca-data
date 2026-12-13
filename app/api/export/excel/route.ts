import * as XLSX from "xlsx";

/** The site exports at most the KBOB list (about 350 rows); anything far beyond that is not ours. */
const MAX_ROWS = 5000;

/**
 * Public (no key, see middleware). Only a form post or navigation makes a browser
 * save a file, and forms cannot send application/json, so requiring it stops another
 * site from making a visitor download a file of its choosing from lcadata.ch.
 * (A cross-origin fetch can still POST JSON here, but the browser never saves that
 * response as a download.)
 */
export async function POST(request: Request) {
  if (!request.headers.get("content-type")?.trim().toLowerCase().startsWith("application/json")) {
    return Response.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  try {
    const body = await request.json();
    const isObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
    const { materials, metadata } = isObject(body) ? body : {};
    if (
      !Array.isArray(materials) ||
      materials.length > MAX_ROWS ||
      !materials.every(isObject) ||
      !isObject(metadata?.exportInfo)
    ) {
      return Response.json(
        { error: `Body must be { materials: object[] (at most ${MAX_ROWS}), metadata: { exportInfo: object } }` },
        { status: 400 },
      );
    }

    // Create workbook
    const wb = XLSX.utils.book_new();

    // Create main materials worksheet
    const mainWs = XLSX.utils.json_to_sheet(materials);
    XLSX.utils.book_append_sheet(wb, mainWs, "KBOB Materials");

    // Create metadata worksheet
    const metadataWs = XLSX.utils.json_to_sheet([metadata.exportInfo]);
    XLSX.utils.book_append_sheet(wb, metadataWs, "Export Information");

    // Generate Excel file
    const excelBuffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });

    return new Response(excelBuffer, {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="kbob_materials_export_${
          new Date().toISOString().split("T")[0]
        }.xlsx"`,
      },
    });
  } catch (error) {
    return Response.json(
      { error: "Failed to generate Excel file" },
      { status: 500 }
    );
  }
}

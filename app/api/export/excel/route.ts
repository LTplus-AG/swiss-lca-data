import * as XLSX from "xlsx";

/** The site exports at most the KBOB list (about 350 rows); anything far beyond that is not ours. */
const MAX_ROWS = 5000;

/**
 * Public (no key, see middleware). Forms cannot send application/json, so requiring it
 * stops another site from making a visitor download a file of its choosing.
 */
export async function POST(request: Request) {
  const mediaType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    return Response.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  // JSON has no undefined, so it only marks a body that did not parse.
  const body = await request.json().catch(() => undefined);
  if (body === undefined) return Response.json({ error: "Body is not valid JSON" }, { status: 400 });
  try {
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
    console.error("[export] Excel generation failed", error);
    return Response.json(
      { error: "Failed to generate Excel file" },
      { status: 500 }
    );
  }
}

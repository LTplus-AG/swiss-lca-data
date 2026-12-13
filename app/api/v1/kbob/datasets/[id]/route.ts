import { datasetResponse } from "../../respond";

export const dynamic = "force-dynamic";

/** GET /api/v1/kbob/datasets/9.0-9ae2dfecbbc1(.json): one immutable dataset, as a download. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return datasetResponse(id.replace(/\.json$/, ""), { download: true });
}

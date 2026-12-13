import { datasetResponse } from "../respond";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/kbob/materials[?version=9.0 | 9.0-9ae2dfecbbc1]
 * The full KBOB dataset, schema v1 (docs/kbob-dataset-v1.md). Default: the current version.
 */
export function GET(request: Request) {
  return datasetResponse(new URL(request.url).searchParams.get("version") || "current");
}

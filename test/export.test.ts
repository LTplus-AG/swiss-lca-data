import { describe, expect, it } from "vitest";
import { POST } from "@/api/export/excel/route";

const post = (body: unknown, type = "application/json") =>
  POST(new Request("http://x/api/export/excel", { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) }) as never);

describe("excel export", () => {
  it("refuses non-JSON bodies", async () => {
    expect((await post({}, "text/plain")).status).toBe(415);
    expect((await post({}, "application/jsonp")).status).toBe(415);
    expect((await post({}, "application/json-patch+json")).status).toBe(415);
  });
  it("answers malformed JSON with 400, not 500", async () => {
    const res = await POST(
      new Request("http://x/api/export/excel", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }) as never,
    );
    expect(res.status).toBe(400);
  });
  it("accepts JSON with parameters", async () => {
    const body = { materials: [], metadata: { exportInfo: {} } };
    expect((await post(body, "Application/JSON ; charset=utf-8")).status).toBe(200);
  });
  it("refuses null exportInfo and non-object rows with 400", async () => {
    expect((await post({ materials: [], metadata: { exportInfo: null } })).status).toBe(400);
    expect((await post({ materials: [null], metadata: { exportInfo: {} } })).status).toBe(400);
    expect((await post({ materials: [[1, 2]], metadata: { exportInfo: {} } })).status).toBe(400);
    expect((await post({ materials: [], metadata: { exportInfo: [] } })).status).toBe(400);
    expect((await post(null)).status).toBe(400);
  });
  it("builds an xlsx for a valid body", async () => {
    expect((await post({ materials: [{ id: "01.001" }], metadata: { exportInfo: { by: "test" } } })).status).toBe(200);
  });
});

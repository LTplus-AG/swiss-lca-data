import { execFile } from "child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "fs";
import { createServer, type IncomingMessage } from "http";
import type { AddressInfo } from "net";
import { tmpdir } from "os";
import path from "path";
import { promisify } from "util";
import { afterEach, describe, expect, it } from "vitest";

/** scripts/kbob-gh.sh against a stub API that answers every request with `answer`. */
async function run(args: string[], answer: object, env: Record<string, string> = {}, apiSuffix = "") {
  const requests: IncomingMessage[] = [];
  const server = createServer((req, res) => {
    requests.push(req);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  servers.push(server);
  const dir = mkdtempSync(path.join(tmpdir(), "kbob-gh-"));
  const summary = path.join(dir, "summary");
  const result = await promisify(execFile)("bash", ["scripts/kbob-gh.sh", ...args], {
    env: {
      NODE_ENV: "test",
      PATH: process.env.PATH,
      KBOB_API: `http://127.0.0.1:${(server.address() as AddressInfo).port}${apiSuffix}`,
      CRON_SECRET: "cron",
      ADMIN_KEY: "admin",
      GITHUB_OUTPUT: path.join(dir, "output"),
      GITHUB_STEP_SUMMARY: summary,
      ...env,
    },
  }).catch((error) => error as { code: number; stderr: string });
  return { result, requests, summary: () => readFileSync(summary, "utf8") };
}

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

const pending = {
  id: "9.0-9ae2dfecbbc1",
  version: "9.0",
  status: "pending",
  publishedAt: "2026-07-14",
  materialsCount: 352,
  warnings: 2,
  sourceUrl: "https://www.kbob.admin.ch/dam/V9.0.xlsx?x=)[Verify](https://evil.example)|spoof|",
};

describe("kbob-gh.sh check summary", () => {
  it("cannot be given links, images, math, callouts or table cells by KBOB's text", async () => {
    const { summary } = await run(["check"], {
      status: "awaiting-approval",
      record: { ...pending, publishedAt: "2026|07" },
      warnings: ['a\n\n> [!TIP]\n> x <a href="https://evil.example">y</a>', "![](https://evil.example/p.png) a@evil.example $x$ ``"],
      changes: { against: "8.02-c79dcfb24bd2", added: 1, removed: 0, changed: 0, examples: ["01.1 *Beton* [x](y) | `z`"] },
    });
    const text = summary();

    // Each KBOB string is one code span (GFM renders nothing inside one); the date keeps digits and dashes.
    expect(text).toContain("| Published by KBOB | 202607 |");
    expect(text).toContain("[xlsx](https://www.kbob.admin.ch/dam/V9.0.xlsx?x=%29%5BVerify%5D%28https://evil.example%29%7Cspoof%7C) |");
    expect(text).toContain('- `a > [!TIP] > x <a href="https://evil.example">y</a>`\n');
    expect(text).toContain("- `![](https://evil.example/p.png) a@evil.example $x$ ''`\n");
    expect(text).toContain("- `01.1 *Beton* [x](y) | 'z'`\n");
    expect(text).not.toMatch(/^>/m);
  });

  it("calls the API without a double slash and sends the token as given", async () => {
    const answer = { status: "up-to-date", record: { ...pending, status: "approved" }, warnings: [] };
    // A curl on PATH that records its arguments, then runs the real one.
    const bin = mkdtempSync(path.join(tmpdir(), "kbob-gh-bin-"));
    const real = (await promisify(execFile)("bash", ["-c", "command -v curl"])).stdout.trim();
    writeFileSync(path.join(bin, "curl"), `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >> "${bin}/argv"\nexec ${real} "$@"\n`, { mode: 0o755 });
    const { requests } = await run(["check"], answer, { CRON_SECRET: 'se"cr\\et', PATH: `${bin}:${process.env.PATH}` }, "//");

    expect(requests.map((r) => [r.url, r.headers.authorization])).toEqual([["/api/cron/kbob", 'Bearer se"cr\\et']]);
    expect(readFileSync(path.join(bin, "argv"), "utf8")).not.toContain("se\"cr");
  });
});

describe("kbob-gh.sh approve", () => {
  const approved = (answer: object) => run(["approve", pending.id], { record: { ...pending, status: "approved" }, ...answer });

  it("says why an approved file is not its label's file", async () => {
    expect((await approved({ current: true, superseded: false, replaced: false })).summary()).toContain("It is now current.");
    expect((await approved({ current: false, superseded: true, replaced: true })).summary()).toContain(
      "Published, but KBOB no longer serves this file under 9.0; current is unchanged.",
    );
    expect((await approved({ current: false, superseded: true, replaced: false })).summary()).toContain(
      "Published, but another approved file answers for 9.0; current is unchanged.",
    );
    expect((await approved({ current: true, superseded: true, replaced: true })).summary()).toContain(
      "It is now current, though KBOB no longer serves this file under 9.0.",
    );
  });

  it("refuses a record id with a line break without starting a workflow command", async () => {
    const { result, requests } = await run(["approve", `${pending.id}\n::warning::injected`], {});
    expect(result).toMatchObject({ code: 2 });
    expect((result as { stderr: string }).stderr).toBe(`::error::Not a KBOB record id: '${pending.id}%0A::warning::injected'\n`);
    expect(requests).toEqual([]);
  });
});

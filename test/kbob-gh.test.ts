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
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req);
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      bodies.push(body);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
    });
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
  return {
    result,
    requests,
    bodies,
    summary: () => readFileSync(summary, "utf8"),
    output: () => readFileSync(path.join(dir, "output"), "utf8"),
  };
}

/** A `gh` on PATH that logs its arguments and lists `open` as the open approval issues; "fail" makes the listing fail. */
function fakeGh(open: number[] | "fail" = []) {
  const list = open === "fail" ? "exit 1" : open.length ? `printf '%s\\n' ${open.join(" ")}` : "true";
  const bin = mkdtempSync(path.join(tmpdir(), "kbob-gh-bin-"));
  writeFileSync(
    path.join(bin, "gh"),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${bin}/calls"\n[[ $1 == api ]] && { ${list}; exit; }\nexit 0\n`,
    { mode: 0o755 },
  );
  return { PATH: `${bin}:${process.env.PATH}`, calls: () => readFileSync(path.join(bin, "calls"), "utf8") };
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

  it("accepts the record id of a later parser revision", async () => {
    const id = `${pending.id}-r2`;
    const { result, bodies } = await run(["approve", id], { record: { ...pending, id, status: "approved" }, current: true });
    expect(result).not.toMatchObject({ code: 2 });
    expect(bodies.map((b) => JSON.parse(b).version)).toEqual([id]);
    expect((await run(["approve", `${pending.id}-r`], {})).result).toMatchObject({ code: 2 });
  });

  it("refuses a record id with a line break without starting a workflow command", async () => {
    const { result, requests } = await run(["approve", `${pending.id}\n::warning::injected`], {});
    expect(result).toMatchObject({ code: 2 });
    expect((result as { stderr: string }).stderr).toBe(`::error::Not a KBOB record id: '${pending.id}%0A::warning::injected'\n`);
    expect(requests).toEqual([]);
  });
});

describe("kbob-gh.sh baseline", () => {
  it("writes the check's baseline to the job outputs", async () => {
    const { output } = await run(["check"], { status: "awaiting-approval", record: pending, warnings: [], baseline: "8.02-c79dcfb24bd2" });
    expect(output()).toContain("baseline=8.02-c79dcfb24bd2\n");
  });

  it("sends BASELINE as expectCurrent, an empty one as null, and nothing when unset", async () => {
    const answer = { record: { ...pending, status: "approved" }, current: false, superseded: false, replaced: false };
    const sent = async (env: Record<string, string>) => JSON.parse((await run(["approve", pending.id], answer, env)).bodies[0]);
    expect(await sent({ BASELINE: "8.02-c79dcfb24bd2" })).toMatchObject({ expectCurrent: "8.02-c79dcfb24bd2" });
    expect(await sent({ BASELINE: "" })).toMatchObject({ expectCurrent: null });
    expect(await sent({})).not.toHaveProperty("expectCurrent");
  });

  it("refuses a BASELINE that is not a record id", async () => {
    const { result, requests } = await run(["approve", pending.id], {}, { BASELINE: "x\n::warning::y" });
    expect(result).toMatchObject({ code: 2 });
    expect(requests).toEqual([]);
  });
});

describe("kbob-gh.sh approval issue", () => {
  const github = { GITHUB_REPOSITORY: "LTplus-AG/swiss-lca-data", GITHUB_RUN_ID: "42", NOTIFY: "@louistrue" };

  it("opens an issue that mentions the reviewers and links the run", async () => {
    const gh = fakeGh();
    await run(["notify", pending.id], {}, { ...github, PATH: gh.PATH });
    const create = gh.calls().split("\n").find((c) => c.startsWith("issue create"))!;
    expect(create).toContain(`--title KBOB ${pending.id} waits for approval`);
    expect(create).toContain("@louistrue KBOB record");
    expect(create).toContain("https://github.com/LTplus-AG/swiss-lca-data/actions/runs/42");
  });

  it("comments on the open issue instead of opening another", async () => {
    const gh = fakeGh([7]);
    await run(["notify", pending.id], {}, { ...github, PATH: gh.PATH });
    expect(gh.calls()).toMatch(/^issue comment 7 --body Still waiting\. @louistrue/m);
    expect(gh.calls()).not.toContain("issue create");
  });

  it("closes the issue once the record is decided", async () => {
    const gh = fakeGh([7]);
    await run(["settle", pending.id, "approved"], {}, { PATH: gh.PATH });
    expect(gh.calls()).toContain(`issue close 7 --comment KBOB record \`${pending.id}\` was approved.`);
  });

  it("opens nothing when the issue lookup fails", async () => {
    const gh = fakeGh("fail");
    const { result } = await run(["notify", pending.id], {}, { ...github, PATH: gh.PATH });
    expect(result).toMatchObject({ code: 1 });
    expect(gh.calls()).not.toContain("issue create");
  });

  it("fails to settle when the issue lookup fails", async () => {
    const { result } = await run(["settle", pending.id, "approved"], {}, { PATH: fakeGh("fail").PATH });
    expect(result).toMatchObject({ code: 1 });
  });

  it("closes every open issue for the record", async () => {
    const gh = fakeGh([7, 8]);
    await run(["settle", pending.id, "rejected"], {}, { PATH: gh.PATH });
    expect(gh.calls()).toMatch(/^issue close 7 /m);
    expect(gh.calls()).toMatch(/^issue close 8 /m);
  });

  it("refuses a NOTIFY that is not a list of mentions", async () => {
    const gh = fakeGh();
    const { result } = await run(["notify", pending.id], {}, { ...github, NOTIFY: "@x [click](https://evil.example)", PATH: gh.PATH });
    expect(result).toMatchObject({ code: 2 });
  });
});

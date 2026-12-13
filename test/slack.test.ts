import { describe, expect, it } from "vitest";
import { APPROVE_ACTION, REJECT_ACTION, formatEvent, replyToSlack, slackNotifier, verifySlackRequest } from "@/lib/kbob/slack";
import type { VersionRecord } from "@/lib/kbob";
import { sign } from "./fixtures";

const record: VersionRecord = {
  id: "9.0-aaaaaaaaaaaa",
  version: "9.0",
  publishedAt: "2026-07-14",
  sourceUrl: "https://kbob.example/v9.xlsx",
  sha256: "a".repeat(64),
  ingestedAt: "2026-12-13T09:00:00.000Z",
  materialsCount: 352,
  warnings: 10,
  status: "pending",
  datasetUrl: "https://blob.example/kbob/v1/9.0/dataset.json",
};

describe("verifySlackRequest", () => {
  const body = "payload=%7B%7D";
  const now = 1_800_000_000;
  const ts = String(now);

  it("accepts a correctly signed, fresh request", () => {
    expect(verifySlackRequest({ signingSecret: "s", body, timestamp: ts, signature: sign("s", ts, body), nowSeconds: now })).toBe(true);
  });

  it.each([
    ["wrong secret", { signature: sign("other", ts, body) }],
    ["tampered body", { body: body + "x" }],
    ["older than 5 minutes", { timestamp: String(now - 301), signature: sign("s", String(now - 301), body) }],
    ["missing headers", { timestamp: null, signature: null }],
  ])("rejects %s", (_, override) => {
    const opts = { signingSecret: "s", body, timestamp: ts, signature: sign("s", ts, body), nowSeconds: now, ...override };
    expect(verifySlackRequest(opts)).toBe(false);
  });
});

describe("Slack messages", () => {
  it("marks a reminder as such and still shows the warning count", () => {
    const message = formatEvent({
      kind: "pending",
      record: { ...record, warnings: 12 },
      warnings: [],
      previous: null,
      replacesSameLabel: false,
      reminder: true,
    });
    expect(message.text).toMatch(/^Reminder: /);
    expect(JSON.stringify(message)).toContain("12 warnings");
  });

  it("keeps the message section within Slack's 3000 characters when warnings are long", () => {
    const long = Array.from({ length: 20 }, (_, i) => `${i}: ${"x".repeat(2000)}`);
    const longUrls = { ...record, sourceUrl: `https://kbob.example/${"a".repeat(200)}.xlsx`, datasetUrl: `https://blob.example/${"b".repeat(200)}` };
    const message = formatEvent({ kind: "pending", record: longUrls, warnings: long, previous: null, replacesSameLabel: true });
    const section = (message.blocks as { type: string; text: { text: string } }[]).find((b) => b.type === "section")!.text.text;
    expect(section.length).toBeLessThanOrEqual(3000);
    expect(section).toContain("20 warnings");
    expect(section).toContain(longUrls.datasetUrl);
  });

  it("puts approve and reject buttons carrying the version on a pending event", () => {
    const message = formatEvent({ kind: "pending", record, warnings: ["row 9: no unit."], previous: null, replacesSameLabel: false });
    const actions = (message.blocks as any[]).find((b) => b.type === "actions").elements;
    expect(actions.map((a: any) => [a.action_id, a.value])).toEqual([
      [APPROVE_ACTION, record.id],
      [REJECT_ACTION, record.id],
    ]);
    expect(JSON.stringify(message)).toContain("row 9: no unit.");
  });

  it("does not throw when Slack is down", async () => {
    const notify = slackNotifier("https://hooks.example", (async () => {
      throw new Error("network");
    }) as typeof fetch);
    await expect(notify({ kind: "failed", step: "check", error: "x" })).resolves.toBeUndefined();
  });
});

describe("replyToSlack", () => {
  it("posts to Slack's response_url and ignores other hosts", async () => {
    const calls: string[] = [];
    const http = (async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return new Response("ok");
    }) as typeof fetch;
    await replyToSlack("https://hooks.slack.com/actions/T/1/x", { replace_original: true, text: "done" }, http);
    await replyToSlack("https://evil.example/hook", { replace_original: true, text: "done" }, http);
    await replyToSlack(undefined, { replace_original: true, text: "done" }, http);
    expect(calls).toEqual(["https://hooks.slack.com/actions/T/1/x"]);
  });
});

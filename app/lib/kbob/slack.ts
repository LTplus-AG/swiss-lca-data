import { createHmac } from "crypto";
import { safeEqual } from "../auth";
import { AlreadyDecidedError, BusyError, ConflictError, KbobUnreachableError, UnknownVersionError, type KbobEvent, type KbobPipeline } from "./pipeline";

export const APPROVE_ACTION = "approve_kbob_ingestion";
export const REJECT_ACTION = "reject_kbob_ingestion";

/** Posts pipeline events to a Slack incoming webhook. Never throws: a Slack outage must not fail an ingest. */
export function slackNotifier(webhookUrl: string | undefined, http: typeof fetch = fetch) {
  return async (event: KbobEvent) => {
    if (!webhookUrl) {
      console.warn(`[kbob] SLACK_WEBHOOK_URL not set, event not sent: ${event.kind}`);
      return;
    }
    await postJson(http, webhookUrl, formatEvent(event), "webhook");
  };
}

/** POST JSON to Slack with a 5 s timeout. Logs failures, never throws. */
async function postJson(http: typeof fetch, url: string, body: unknown, what: string) {
  try {
    const res = await http(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) console.error(`[kbob] Slack ${what} returned ${res.status}`);
  } catch (error) {
    console.error(`[kbob] Slack ${what} failed`, error);
  }
}

/** Slack refuses a section over 3000 characters; eight clipped warnings leave room for the rest. */
const clip = (warning: string) => (warning.length > 200 ? `${warning.slice(0, 199)}…` : warning);

export function formatEvent(event: KbobEvent): { text: string; blocks?: unknown[] } {
  switch (event.kind) {
    case "pending": {
      const { record, warnings, replacesSameLabel, reminder } = event;
      const previous = event.previous?.version ?? "none";
      const text = reminder
        ? `Reminder: KBOB version ${record.version} still waits for approval (current: ${previous}).`
        : `New KBOB version ${record.version} is stored and waits for approval (current: ${previous}).`;
      const replaced = replacesSameLabel
        ? `\n:warning: KBOB published a different file under the existing label ${record.version} (sha256 ${record.sha256.slice(0, 12)}). Compare before approving.`
        : "";
      const warningText = warnings.length
        ? `\n*${warnings.length} warnings:*\n${warnings.slice(0, 8).map((w) => `• ${clip(w)}`).join("\n")}${warnings.length > 8 ? "\n• …" : ""}`
        : record.warnings
          ? `\n*${record.warnings} warnings*, listed in the parsed dataset.`
          : "";
      return {
        text,
        blocks: [
          { type: "header", text: { type: "plain_text", text: `${reminder ? "Reminder: " : ""}KBOB ${record.version} waits for approval` } },
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text:
                `${record.materialsCount} materials, published ${record.publishedAt ?? "unknown"}, current is ${previous}.${replaced}\n` +
                `<${record.sourceUrl}|KBOB file> · <${record.datasetUrl}|parsed dataset>${warningText}`,
            },
          },
          {
            type: "actions",
            elements: [
              { type: "button", style: "primary", text: { type: "plain_text", text: "Approve" }, value: record.id, action_id: APPROVE_ACTION },
              { type: "button", style: "danger", text: { type: "plain_text", text: "Reject" }, value: record.id, action_id: REJECT_ACTION },
            ],
          },
        ],
      };
    }
    case "approved":
      return {
        text: event.current
          ? `KBOB ${event.record.version} is now current (was ${event.previous?.version ?? "none"}).`
          : `KBOB ${event.record.version} is published as a historical version. Current stays ${event.previous?.version ?? "none"}.`,
      };
    case "rejected":
      return { text: `KBOB ${event.record.version} was rejected and will not be proposed again.` };
    case "failed":
      return { text: `KBOB ${event.step} failed: ${event.error}` };
  }
}

/** https://api.slack.com/authentication/verifying-requests-from-slack */
export function verifySlackRequest(opts: {
  signingSecret: string;
  body: string;
  timestamp: string | null;
  signature: string | null;
  nowSeconds?: number;
}): boolean {
  const { signingSecret, body, timestamp, signature } = opts;
  if (!timestamp || !signature) return false;
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!/^\d+$/.test(timestamp) || Math.abs(now - Number(timestamp)) > 300) return false;
  const expected = `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
  return safeEqual(expected, signature);
}

/** Slack ignores the response body for block_actions; messages are updated through response_url. */
export async function replyToSlack(responseUrl: unknown, reply: SlackReply, http: typeof fetch = fetch) {
  if (typeof responseUrl !== "string" || !responseUrl.startsWith("https://hooks.slack.com/")) return;
  await postJson(http, responseUrl, reply, "response_url");
}

export type SlackReply = { replace_original: boolean; text: string };

// A click that finds the decision lock held retries for about 20 s. That leaves room in the Slack
// route's 60 s maxDuration for one decision (up to 20 s checking KBOB, 5 s notify) and the 5 s reply.
const BUSY_RETRY_MS = 1_000;
const BUSY_RETRIES = 20;

/** What an Approve or Reject click does, as the reply to post back. Only pending records are decided. */
export async function decideFromSlack(
  pipeline: KbobPipeline,
  ref: string,
  approve: boolean,
  who: string,
  wait = (ms: number) => new Promise((r) => setTimeout(r, ms)),
): Promise<SlackReply> {
  let error: unknown;
  for (let attempt = 1; attempt <= BUSY_RETRIES; attempt++) {
    try {
      return await decide(pipeline, ref, approve, who);
    } catch (e) {
      error = e;
      if (!(e instanceof BusyError)) break;
      if (attempt < BUSY_RETRIES) await wait(BUSY_RETRY_MS);
    }
  }
  // A repeated click (lost reply, double click, a decision made elsewhere): credit no one.
  if (error instanceof AlreadyDecidedError) {
    const note = approve ? (error.current ? " It is current." : " It is not current.") : "";
    return { replace_original: true, text: `KBOB ${error.record.version} is already ${error.record.status}.${note}` };
  }
  // Our own errors explain themselves; anything else (KV, Blob) stays in the server log.
  const known = error instanceof ConflictError || error instanceof UnknownVersionError || error instanceof KbobUnreachableError;
  if (!known) console.error("[kbob] Slack decision failed", error);
  const reason = known ? (error as Error).message : "internal error, see the server log";
  return { replace_original: false, text: `Could not ${approve ? "approve" : "reject"} KBOB ${ref}: ${reason}` };
}

async function decide(pipeline: KbobPipeline, ref: string, approve: boolean, who: string): Promise<SlackReply> {
  if (approve) {
    const { record, current, superseded, replaced } = await pipeline.approve(ref, { onlyPending: true, current: "unless-older" });
    const why = replaced ? `KBOB no longer serves this file under ${record.version}` : `another approved file answers for ${record.version}`;
    const note = !superseded
      ? current ? "It is now current." : "Published as an older version; current is unchanged."
      : replaced
        ? current ? `It is now current, though ${why}.` : `${why}, so it was not made current.`
        : current ? `It is now current, though ${why} once current moves on.` : `Published, but ${why}; current is unchanged.`;
    return { replace_original: true, text: `KBOB ${record.version} approved by ${who}. ${note}` };
  }
  const record = await pipeline.reject(ref, { onlyPending: true });
  return { replace_original: true, text: `KBOB ${record.version} rejected by ${who}.` };
}

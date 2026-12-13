import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { APPROVE_ACTION, REJECT_ACTION, verifySlackRequest } from "@/lib/kbob/slack";

/**
 * Slack interactivity endpoint for the Approve/Reject buttons. Requests must
 * carry Slack's signature. Buttons only act on a version that is still
 * pending, so an old message cannot roll back the current version.
 */
export async function POST(request: Request) {
  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  if (!signingSecret) {
    console.error("[kbob] SLACK_SIGNING_SECRET is not set; refusing Slack interaction");
    return NextResponse.json({ error: "Slack interactivity is not configured" }, { status: 503 });
  }
  const body = await request.text();
  const valid = verifySlackRequest({
    signingSecret,
    body,
    timestamp: request.headers.get("x-slack-request-timestamp"),
    signature: request.headers.get("x-slack-signature"),
  });
  if (!valid) return NextResponse.json({ error: "Invalid signature" }, { status: 401 });

  const payload = JSON.parse(new URLSearchParams(body).get("payload") ?? "{}");
  const action = payload.actions?.[0];
  if (payload.type !== "block_actions" || ![APPROVE_ACTION, REJECT_ACTION].includes(action?.action_id)) {
    return new NextResponse(null, { status: 200 });
  }
  const ref: string = action.value;
  const approve = action.action_id === APPROVE_ACTION;
  const who = payload.user?.username ?? payload.user?.id ?? "someone";
  let reply: { replace_original: boolean; text: string };
  try {
    const record = approve ? await kbob().approve(ref, { onlyPending: true }) : await kbob().reject(ref, { onlyPending: true });
    reply = { replace_original: true, text: `KBOB ${record.version} ${approve ? "approved" : "rejected"} by ${who}.` };
  } catch (error) {
    reply = { replace_original: false, text: `Could not ${approve ? "approve" : "reject"} KBOB ${ref}: ${(error as Error).message}` };
  }
  // Slack ignores the response body for block_actions; the message is updated through response_url.
  if (typeof payload.response_url === "string" && payload.response_url.startsWith("https://hooks.slack.com/")) {
    await fetch(payload.response_url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reply),
    }).catch((error) => console.error("[kbob] Slack response_url failed", error));
  }
  return new NextResponse(null, { status: 200 });
}

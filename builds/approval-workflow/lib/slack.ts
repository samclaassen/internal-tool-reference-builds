// Slack integration and notification delivery: blueprint sections 10 and 11.
import { createHmac, timingSafeEqual } from "node:crypto";
import { decide } from "./engine/actions";
import type { Store } from "./engine/store";
import { EngineError, type Notification, type Person } from "./engine/types";

export type SlackEnv = {
  SLACK_BOT_TOKEN?: string;
  SLACK_SIGNING_SECRET?: string;
  APP_URL?: string;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ json(): Promise<any> }>;

// ───────────── request verification (section 11, step 1) ─────────────

export function verifySlackSignature(
  rawBody: string,
  timestamp: string | null,
  signature: string | null,
  signingSecret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): { ok: true } | { ok: false; reason: string } {
  if (!timestamp || !signature) return { ok: false, reason: "missing headers" };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > 60 * 5) return { ok: false, reason: "stale timestamp" };
  const expected = "v0=" + createHmac("sha256", signingSecret).update(`v0:${timestamp}:${rawBody}`).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "bad signature" };
  return { ok: true };
}

export function signSlackBody(rawBody: string, timestamp: number, signingSecret: string) {
  return "v0=" + createHmac("sha256", signingSecret).update(`v0:${timestamp}:${rawBody}`).digest("hex");
}

// ───────────── messages ─────────────

const slackDate = (iso: string) => {
  const unix = Math.floor(new Date(iso).getTime() / 1000);
  return `<!date^${unix}^{date_short_pretty} at {time}|${iso}>`;
};

export function messageFor(n: Notification, appUrl: string) {
  const p = n.payload as Record<string, string | number | undefined>;
  const head = `*#${p.request_number} ${p.title}* · ${p.amount}`;
  const url = `${appUrl}${p.path}`;
  const lines: Record<Notification["kind"], string> = {
    step_activated: `${head} from ${p.requester_name} needs your approval (${p.step_name} step).${p.reason ? `\n_${p.reason}_` : ""}`,
    approved: `${head} was approved. 🎉`,
    rejected: `${head} was rejected by ${p.by_name} at the ${p.step_name} step.\n> ${p.comment}`,
    changes_requested: `${p.by_name} sent ${head} back for changes.\n> ${p.comment}`,
    reminder: `${head} has been waiting on you for ${p.waiting_days} day${p.waiting_days === 1 ? "" : "s"}.`,
    escalated: `${head} was escalated from ${p.from_name} to ${p.to_name} after waiting 3 days.`,
    cancelled: `${head} was cancelled by ${p.requester_name}. No action needed.`,
    commented: `${p.by_name} commented on ${head}:\n> ${p.comment}`,
  };
  const text = lines[n.kind];
  const blocks: unknown[] = [{ type: "section", text: { type: "mrkdwn", text } }];
  const actionable = (n.kind === "step_activated" || n.kind === "reminder" || n.kind === "escalated") && p.step_id;
  blocks.push({
    type: "actions",
    elements: [
      ...(actionable
        ? [{ type: "button", action_id: "approve", value: String(p.step_id), style: "primary", text: { type: "plain_text", text: "Approve" } }]
        : []),
      { type: "button", action_id: "open", url, text: { type: "plain_text", text: actionable ? "Open" : "View request" } },
    ],
  });
  return { text: text.replace(/[*_>]/g, ""), blocks };
}

// ───────────── Slack Web API ─────────────

async function slackApi(fetchImpl: FetchLike, token: string, method: string, body: Record<string, unknown>) {
  const res = await fetchImpl(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!json.ok) throw new Error(`${method}: ${json.error}`);
  return json;
}

/** Section 11, setup step 5: link a person to Slack by email. */
export async function linkSlackUser(store: Store, person: Person, env: SlackEnv, fetchImpl: FetchLike = fetch as never) {
  if (!env.SLACK_BOT_TOKEN) return null;
  const res = await fetchImpl(`https://slack.com/api/users.lookupByEmail?email=${encodeURIComponent(person.email)}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${env.SLACK_BOT_TOKEN}` },
  });
  const json = await res.json();
  if (!json.ok) return null;
  store.transaction(() => store.savePerson({ ...person, slack_user_id: json.user.id }));
  return json.user.id as string;
}

// ───────────── outbox delivery (section 10) ─────────────

export async function processOutbox(store: Store, env: SlackEnv, fetchImpl: FetchLike = fetch as never, log = console.log) {
  const appUrl = env.APP_URL ?? "http://localhost:3100";
  const results = { sent: 0, logged: 0, failed: 0 };
  for (const n of store.listUnsentNotifications()) {
    const person = store.getPerson(n.person_id);
    const now = store.now().toISOString();
    if (!person) {
      store.markNotification(n.id, now, "person not found");
      continue;
    }
    try {
      if (n.channel === "slack" && env.SLACK_BOT_TOKEN) {
        const slackId = person.slack_user_id ?? (await linkSlackUser(store, person, env, fetchImpl));
        if (!slackId) {
          store.markNotification(n.id, now, "Slack user not found for this email");
          results.failed++;
          continue;
        }
        const dm = await slackApi(fetchImpl, env.SLACK_BOT_TOKEN, "conversations.open", { users: slackId });
        await slackApi(fetchImpl, env.SLACK_BOT_TOKEN, "chat.postMessage", { channel: dm.channel.id, ...messageFor(n, appUrl) });
        store.markNotification(n.id, now, null);
        results.sent++;
      } else {
        // No Slack token, or email with no provider configured: log instead of sending.
        log(`[notify:${n.channel}] to ${person.email}: ${messageFor(n, appUrl).text}`);
        store.markNotification(n.id, now, n.channel === "slack" ? "logged (Slack not configured)" : "logged (no email provider)");
        results.logged++;
      }
    } catch (e) {
      // Leave unsent so the next scheduled run retries (section 10).
      store.markNotification(n.id, null, (e as Error).message);
      results.failed++;
    }
  }
  return results;
}

// ───────────── interactions endpoint (section 11, handling a click) ─────────────

export type InteractionResult = {
  status: number;
  body: string;
  /** Message update to POST to response_url after acknowledging. */
  followUp?: { url: string; body: Record<string, unknown> };
};

function outcomeMessage(text: string) {
  return { replace_original: true, text, blocks: [{ type: "section", text: { type: "mrkdwn", text } }] };
}

export function handleInteraction(
  store: Store,
  rawBody: string,
  headers: { get(name: string): string | null },
  env: SlackEnv,
  nowSeconds = Math.floor(Date.now() / 1000),
): InteractionResult {
  if (!env.SLACK_SIGNING_SECRET) return { status: 503, body: "Slack is not configured" };
  const check = verifySlackSignature(
    rawBody,
    headers.get("x-slack-request-timestamp"),
    headers.get("x-slack-signature"),
    env.SLACK_SIGNING_SECRET,
    nowSeconds,
  );
  if (!check.ok) return { status: 401, body: check.reason };

  const payloadRaw = new URLSearchParams(rawBody).get("payload");
  if (!payloadRaw) return { status: 400, body: "missing payload" };
  const payload = JSON.parse(payloadRaw);
  if (payload.type !== "block_actions") return { status: 200, body: "" };
  const action = payload.actions?.[0];
  if (!action || action.action_id !== "approve") return { status: 200, body: "" }; // e.g. the Open URL button

  const responseUrl: string = payload.response_url;
  const reply = (text: string): InteractionResult => ({ status: 200, body: "", followUp: { url: responseUrl, body: outcomeMessage(text) } });

  const person = store.listPeople().find((p) => p.slack_user_id === payload.user?.id);
  if (!person) return reply("Your Slack account isn't linked to the approvals app. Ask an admin to check Admin → People.");

  const stepId = String(action.value);
  try {
    const request = decide(store, person.id, stepId, "approve");
    const step = store.getStep(stepId)!;
    return reply(`✅ *#${request.number} ${request.title}*: approved by ${person.name} ${slackDate(step.decided_at!)}`);
  } catch (e) {
    if (!(e instanceof EngineError)) throw e;
    const step = store.getStep(stepId);
    const request = step ? store.getRequest(step.request_id) : undefined;
    if (e.code === "conflict" && step && request) {
      if (request.status === "cancelled") return reply(`*#${request.number} ${request.title}*: this request was cancelled.`);
      const decided = store
        .listEvents(request.id)
        .reverse()
        .find((ev) => ev.step_id === step.id && ["approved", "rejected", "changes_requested"].includes(ev.type));
      const who = decided?.actor_id ? store.getPerson(decided.actor_id)?.name : "someone";
      const verb = decided?.type === "approved" ? "approved" : decided?.type === "rejected" ? "rejected" : "sent back";
      return reply(`*#${request.number} ${request.title}*: already ${verb} by ${who}${decided ? " " + slackDate(decided.created_at) : ""}.`);
    }
    if (e.code === "forbidden") return reply("You're not the approver for this step.");
    return reply(e.message);
  }
}

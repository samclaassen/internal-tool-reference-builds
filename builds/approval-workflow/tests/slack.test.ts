// Phase 3 acceptance tests for the Slack interactions endpoint and delivery.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../lib/engine/store.ts";
import { seedBase, P } from "../lib/engine/seed.ts";
import { createRequest, decide, submitRequest, cancelRequest } from "../lib/engine/actions.ts";
import { handleInteraction, processOutbox, signSlackBody, verifySlackSignature, type FetchLike } from "../lib/slack.ts";

const SECRET = "8f742231b10e8888abcd99yyyzzz85a5";
const NOW = 1791800000;
const env = { SLACK_SIGNING_SECRET: SECRET, SLACK_BOT_TOKEN: "xoxb-test", APP_URL: "https://approvals.example.com" };

function setup() {
  const store = new MemoryStore();
  seedBase(store);
  for (const [id, slack] of [[P.maya, "UMAYA"], [P.ana, "UANA"], [P.jo, "UJO"]] as const) {
    store.savePerson({ ...store.getPerson(id)!, slack_user_id: slack });
  }
  const r = createRequest(store, P.jo, { title: "New laptop", category: "Hardware", amount_cents: 240_000, justification: "For a new hire starting Nov 3." });
  submitRequest(store, P.jo, r.id);
  const step = store.listSteps(r.id).find((s) => s.status === "active")!;
  return { store, r, step };
}

function click(stepId: string, slackUser: string, opts: { ts?: number; secret?: string } = {}) {
  const payload = {
    type: "block_actions",
    user: { id: slackUser },
    response_url: "https://hooks.slack.com/actions/T1/123/abc",
    actions: [{ action_id: "approve", value: stepId, type: "button" }],
  };
  const body = "payload=" + encodeURIComponent(JSON.stringify(payload));
  const ts = opts.ts ?? NOW;
  const sig = signSlackBody(body, ts, opts.secret ?? SECRET);
  const headers = new Map([
    ["x-slack-request-timestamp", String(ts)],
    ["x-slack-signature", sig],
  ]);
  return { body, headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null } };
}

test("slack: Slack's documented example signature verifies", () => {
  // Example values from Slack's "Verifying requests from Slack" docs.
  const body =
    "token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c";
  const res = verifySlackSignature(
    body,
    "1531420618",
    "v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503",
    SECRET,
    1531420618,
  );
  assert.deepEqual(res, { ok: true });
});

test("slack: valid signature approves the step and updates the message", () => {
  const { store, r, step } = setup();
  const req = click(step.id, "UMAYA");
  const res = handleInteraction(store, req.body, req.headers, env, NOW);
  assert.equal(res.status, 200);
  assert.equal(store.getStep(step.id)!.status, "approved");
  assert.equal(res.followUp!.url, "https://hooks.slack.com/actions/T1/123/abc");
  assert.equal(res.followUp!.body.replace_original, true);
  assert.match(String(res.followUp!.body.text), /approved by Maya Chen/);
  // Next step is now Ana's
  assert.equal(store.listSteps(r.id).find((s) => s.status === "active")!.assignee_id, P.ana);
});

test("slack: wrong signature → 401, nothing changes", () => {
  const { store, step } = setup();
  const req = click(step.id, "UMAYA", { secret: "not-the-secret" });
  const res = handleInteraction(store, req.body, req.headers, env, NOW);
  assert.equal(res.status, 401);
  assert.equal(store.getStep(step.id)!.status, "active");
});

test("slack: timestamp older than 5 minutes → 401", () => {
  const { store, step } = setup();
  const req = click(step.id, "UMAYA", { ts: NOW - 301 });
  const res = handleInteraction(store, req.body, req.headers, env, NOW);
  assert.equal(res.status, 401);
  assert.equal(res.body, "stale timestamp");
});

test("slack: someone who isn't the assignee is refused", () => {
  const { store, step } = setup();
  const req = click(step.id, "UANA");
  const res = handleInteraction(store, req.body, req.headers, env, NOW);
  assert.equal(res.status, 200);
  assert.match(String(res.followUp!.body.text), /not the approver/);
  assert.equal(store.getStep(step.id)!.status, "active");
});

test("slack: the requester can't approve their own request from Slack", () => {
  const { store, step } = setup();
  const req = click(step.id, "UJO");
  const res = handleInteraction(store, req.body, req.headers, env, NOW);
  assert.match(String(res.followUp!.body.text), /not the approver/);
});

test("slack: clicking after the step was decided says who decided it", () => {
  const { store, step } = setup();
  decide(store, P.maya, step.id, "approve");
  const req = click(step.id, "UMAYA");
  const res = handleInteraction(store, req.body, req.headers, env, NOW);
  assert.match(String(res.followUp!.body.text), /already approved by Maya Chen/);
});

test("slack: clicking after cancellation says it was cancelled", () => {
  const { store, r, step } = setup();
  cancelRequest(store, P.jo, r.id);
  const req = click(step.id, "UMAYA");
  const res = handleInteraction(store, req.body, req.headers, env, NOW);
  assert.match(String(res.followUp!.body.text), /cancelled/);
});

test("slack: unlinked Slack user gets a clear message", () => {
  const { store, step } = setup();
  const req = click(step.id, "UNKNOWN");
  const res = handleInteraction(store, req.body, req.headers, env, NOW);
  assert.match(String(res.followUp!.body.text), /isn't linked/);
});

test("delivery: Slack DM uses conversations.open + chat.postMessage with an Approve button", async () => {
  const { store, step } = setup();
  const calls: { url: string; body: any }[] = [];
  const fakeFetch: FetchLike = async (url, init) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    if (url.includes("conversations.open")) return { json: async () => ({ ok: true, channel: { id: "D123" } }) };
    return { json: async () => ({ ok: true }) };
  };
  const res = await processOutbox(store, env, fakeFetch, () => {});
  assert.equal(res.sent, 1); // Maya's Slack DM
  assert.equal(res.logged, 1); // Maya's email (no provider)
  const post = calls.find((c) => c.url.endsWith("chat.postMessage"))!;
  assert.equal(post.body.channel, "D123");
  const approve = post.body.blocks[1].elements[0];
  assert.equal(approve.action_id, "approve");
  assert.equal(approve.value, step.id);
  assert.equal(store.listUnsentNotifications().length, 0);
});

test("delivery: without Slack configured nothing breaks; notifications are logged", async () => {
  const { store } = setup();
  const logs: string[] = [];
  const res = await processOutbox(store, {}, (async () => { throw new Error("should not call"); }) as never, (m) => logs.push(m));
  assert.equal(res.logged, 2);
  assert.equal(res.failed, 0);
  assert.ok(logs[0].includes("maya@example.com"));
});

test("delivery: a Slack API failure leaves the notification for retry", async () => {
  const { store } = setup();
  const failing: FetchLike = async () => ({ json: async () => ({ ok: false, error: "ratelimited" }) });
  const res = await processOutbox(store, env, failing, () => {});
  assert.equal(res.failed, 1);
  assert.equal(store.listUnsentNotifications().length, 1);
  assert.match(store.listUnsentNotifications()[0].error!, /ratelimited/);
});

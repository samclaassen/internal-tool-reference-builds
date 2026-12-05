// Click-through of every acceptance check in the blueprint's build plan, in a real browser.
import { chromium } from "playwright-core";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";

// Run settings. The defaults are the ones the build test used; override them with environment variables.
const BASE = process.env.BASE || "http://localhost:3100";
const DB_PATH = process.env.DATABASE_PATH || "/tmp/aw-e2e.db"; // the app's DATABASE_PATH; the script reads it directly
const HOOK_PORT = Number(process.env.HOOK_PORT || 3199); // local stand-in for Slack's response_url
const CRON = process.env.CRON_SECRET || "test-cron"; // must match the app's CRON_SECRET
const SIGNING = process.env.SLACK_SIGNING_SECRET || "test-signing-secret"; // must match the app's SLACK_SIGNING_SECRET
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  : " + detail : ""}`);
};

// Captures Slack response_url follow-ups.
const followUps = [];
const hook = createServer((req, res) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => {
    followUps.push(JSON.parse(b || "{}"));
    res.end("ok");
  });
}).listen(HOOK_PORT);

const db = new DatabaseSync(DB_PATH);
const q = (sql, ...p) => db.prepare(sql).all(...p);

const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
const page = await browser.newPage();

async function as(name) {
  await page.goto(BASE + "/");
  await page.locator(".devbar select").selectOption({ label: name.includes("Dana") || name.includes("Ana") ? `${name} (admin)` : name });
  await page.locator(".devbar button").click();
  await page.waitForLoadState("networkidle");
}
const text = async () => (await page.locator("main").innerText()).replace(/\s+/g, " ");

async function newRequest(title, amount, category) {
  await page.goto(BASE + "/requests/new");
  await page.fill('input[name="title"]', title);
  await page.fill('input[name="amount"]', amount);
  await page.selectOption('select[name="category"]', category);
  await page.fill('textarea[name="justification"]', "End-to-end acceptance test request.");
  await page.waitForTimeout(900);
  const preview = (await page.locator(".preview").innerText()).replace(/\s+/g, " ");
  const struck = await page.locator(".preview span[style*='line-through']").allInnerTexts();
  await page.click('button[value="submit"]');
  await page.waitForURL((u) => /\/requests\/(?!new$)[^/]+$/.test(u.pathname));
  return { preview, struck, url: page.url(), id: page.url().split("/").pop() };
}

try {
  // ───────── Phase 1 ─────────
  await as("Jo Park");
  await page.goto(BASE + "/admin/people");
  check("P1: Jo cannot open Admin pages", (await text()).includes("Only admins can open that page"));

  await as("Dana Ruiz");
  await page.goto(BASE + "/admin/people");
  const peopleCount = await page.locator('input[name="email"]').count();
  check("P1: seven people exist (plus the empty add form)", peopleCount === 8, `${peopleCount - 1} people`);
  const mgr = q("select p.name, m.name as manager from people p left join people m on m.id = p.manager_id order by p.name");
  check("P1: manager chain matches section 14", JSON.stringify(mgr.find((r) => r.name === "Jo Park")) === JSON.stringify({ name: "Jo Park", manager: "Maya Chen" }) && mgr.find((r) => r.name === "Dana Ruiz").manager === null);

  await page.goto(BASE + "/admin/rules");
  const ruleNames = await page.locator('input[name="name"]').evaluateAll((els) => els.map((e) => e.value).filter(Boolean));
  check("P1: rules in order IT → Finance → Executive", ruleNames.join(",") === "IT,Finance,Executive", ruleNames.join(" → "));

  // Deactivating a person removes them from approver pickers
  await page.goto(BASE + "/admin/people");
  const addForm = page.locator("form").filter({ has: page.locator('button:has-text("Add person")') });
  await addForm.locator('input[name="name"]').fill("Temp Contractor");
  await addForm.locator('input[name="email"]').fill("temp@example.com");
  await addForm.locator('button:has-text("Add person")').click();
  await page.waitForLoadState("networkidle");
  const tempForm = page.locator("form").filter({ has: page.locator('input[value="temp@example.com"]') });
  await tempForm.locator('input[name="active"]').uncheck();
  await tempForm.locator('button:has-text("Save")').click();
  await page.waitForLoadState("networkidle");
  await page.goto(BASE + "/admin/rules");
  const options = await page.locator("form").last().locator('select[name="approver_id"] option').allInnerTexts();
  check("P1: deactivated person is not offered as an approver", !options.some((o) => o.includes("Temp")));

  // ───────── Phase 2 ─────────
  await as("Jo Park");
  const laptop = await newRequest("E2E laptop", "2,400", "Hardware");
  check("P2: preview shows Maya → Ana", laptop.preview.includes("Maya Chen (Manager) → Ana Lima (Finance)"), laptop.preview);
  const chainText = await page.locator("aside .chain").innerText();
  check("P2: submitted chain is Maya → Ana", /Manager · Maya Chen[\s\S]*Finance · Ana Lima/.test(chainText));

  await as("Ana Lima");
  await page.goto(laptop.url);
  check("P2: Ana has no Approve button while Maya's step is active", (await page.locator("text=Your decision").count()) === 0);
  await page.goto(BASE + "/approvals");
  check("P2: laptop not in Ana's inbox yet", !(await text()).includes("E2E laptop"));

  await as("Maya Chen");
  await page.goto(BASE + "/approvals");
  const row = page.locator("tr").filter({ hasText: "E2E laptop" });
  check("P2: laptop is in Maya's inbox", (await row.count()) === 1);
  await row.locator('button:has-text("Approve")').click();
  await page.waitForLoadState("networkidle");

  await as("Ana Lima");
  await page.goto(BASE + "/approvals");
  check("P2: after Maya approves, Ana's step is active", (await text()).includes("E2E laptop"));
  await page.goto(laptop.url);
  await page.click('button[value="reject"]');
  await page.waitForLoadState("networkidle");
  check("P2: reject without a comment is blocked", (await text()).includes("A comment is required to reject"));
  await page.fill('textarea[name="comment"]', "Please attach a quote from the vendor.");
  await page.click('button[value="send_back"]');
  await page.waitForLoadState("networkidle");

  await as("Jo Park");
  await page.goto(laptop.url);
  const t1 = await text();
  check("P2: Jo sees Changes requested and the comment", t1.includes("Changes requested") && t1.includes("Please attach a quote"));
  await page.goto(laptop.url + "/edit");
  await page.fill('input[name="amount"]', "800");
  await page.waitForTimeout(900);
  const prev2 = (await page.locator(".preview").innerText()).replace(/\s+/g, " ");
  await page.click('button[value="submit"]');
  await page.waitForURL((u) => /\/requests\/(?!new$)[^/]+$/.test(u.pathname));
  const round2 = await page.locator("aside").innerText();
  check("P2: after editing to $800 the new round is Maya only", prev2.includes("Maya Chen (Manager)") && !prev2.includes("Ana") && /Round 2/.test(round2), prev2);

  await as("Maya Chen");
  await page.goto(laptop.url);
  await page.click('button[value="approve"]');
  await page.waitForLoadState("networkidle");
  check("P2: Maya approves and the request is approved", (await text()).includes("Approved"));

  await as("Jo Park");
  await page.goto(laptop.url);
  check("P2: Jo cannot cancel the approved request", (await page.locator('button:has-text("Cancel request")').count()) === 0);

  await as("Ana Lima");
  const own = await newRequest("E2E team lunch catering", "2000", "Services");
  check("P2: Ana's preview shows Finance struck through", own.struck.some((s) => s.includes("Finance")), own.struck.join("|"));
  const ownChain = await page.locator("aside .chain").innerText();
  check("P2: Ana's chain is Dana with Finance skipped", /Manager · Dana Ruiz/.test(ownChain) && /Same approver as step 1/.test(ownChain));

  await as("Jo Park");
  await page.goto(laptop.url);
  await page.click("summary");
  const audit = await page.locator("details").innerText();
  const expected = ["created the request", "submitted for approval", "approved", "sent back for changes", "edited the request", "resubmitted", "request approved"];
  check("P2: audit log has every action with actor and time", expected.every((e) => audit.includes(e)), expected.filter((e) => !audit.includes(e)).join(","));

  // ───────── Phase 3 (Slack) ─────────
  db.prepare("update people set slack_user_id = 'UMAYA' where name = 'Maya Chen'").run();
  await as("Jo Park");
  const slackReq = await newRequest("E2E keyboard", "120", "Hardware");
  const step = q("select id from steps where request_id = ? and status = 'active'", slackReq.id)[0];
  const sign = (body, ts, secret = SIGNING) => "v0=" + createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex");
  const post = async (slackUser, secret, tsOffset = 0) => {
    const payload = { type: "block_actions", user: { id: slackUser }, response_url: `http://localhost:${HOOK_PORT}/hook`, actions: [{ action_id: "approve", value: step.id }] };
    const body = "payload=" + encodeURIComponent(JSON.stringify(payload));
    const ts = Math.floor(Date.now() / 1000) + tsOffset;
    const res = await fetch(BASE + "/api/slack/interactions", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Slack-Request-Timestamp": String(ts), "X-Slack-Signature": sign(body, ts, secret) },
      body,
    });
    await new Promise((r) => setTimeout(r, 600));
    return res.status;
  };
  check("P3: wrong signature → 401", (await post("UMAYA", "wrong")) === 401);
  check("P3: stale timestamp → 401", (await post("UMAYA", undefined, -400)) === 401);
  const st = await post("UMAYA");
  const stepAfter = q("select status from steps where id = ?", step.id)[0];
  check("P3: Maya taps Approve in Slack → step approved", st === 200 && stepAfter.status === "approved");
  check("P3: Slack message updated to 'approved by Maya Chen'", followUps.some((f) => f.replace_original && /approved by Maya Chen/.test(f.text)), followUps.at(-1)?.text);
  await post("UMAYA");
  check("P3: tapping again says already approved", /already approved by Maya Chen/.test(followUps.at(-1)?.text ?? ""), followUps.at(-1)?.text);
  const logged = q("select count(*) c from notifications where error like 'logged%'")[0].c;
  check("P3: without a Slack token, notifications are logged and nothing breaks", logged > 0, `${logged} logged`);

  // ───────── Phase 4 ─────────
  await as("Maya Chen");
  await page.goto(BASE + "/settings");
  const nextWeek = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  await page.fill('input[name="until"]', nextWeek);
  await page.selectOption('select[name="delegate_id"]', { label: "Sam Okafor" });
  await page.click('button:has-text("Save")');
  await page.waitForLoadState("networkidle");
  await as("Jo Park");
  const delegated = await newRequest("E2E headphones", "150", "Hardware");
  const dChain = await page.locator("aside .chain").innerText();
  check("P4: Jo's new request goes to Sam, delegated from Maya", /Manager · Sam Okafor/.test(dChain) && /delegated from Maya Chen/.test(dChain), dChain.replace(/\s+/g, " "));

  const activated = q("select activated_at from steps where request_id = ? and status = 'active'", delegated.id)[0].activated_at;
  const at = (h) => new Date(new Date(activated).getTime() + h * 3600e3).toISOString();
  const cron = async (h) => (await fetch(`${BASE}/api/cron/tick?now=${at(h)}`, { headers: { Authorization: `Bearer ${CRON}` } })).json();
  const unauth = await fetch(`${BASE}/api/cron/tick`);
  check("P4: cron endpoint requires CRON_SECRET", unauth.status === 401);
  const remindedFor = (r) => r.reminded.filter((id) => q("select request_id from steps where id = ?", id)[0]?.request_id === delegated.id).length;
  const r25 = await cron(25);
  check("P4: at 25h one reminder is sent", remindedFor(r25) === 1, JSON.stringify(r25));
  const r26 = await cron(26);
  check("P4: at 26h no new reminder", remindedFor(r26) === 0);
  const r73 = await cron(73);
  const esc = q("select assignee_id from steps where request_id = ? and status = 'active'", delegated.id)[0];
  const escTo = q("select name from people where id = ?", esc.assignee_id)[0].name;
  check("P4: at 73h the step escalates to the assignee's manager", r73.escalated.length >= 1 && escTo === "Dana Ruiz", `now with ${escTo}`);
  const escNotes = q("select p.name from notifications n join people p on p.id = n.person_id where n.kind = 'escalated' and n.request_id = ? and n.channel = 'slack'", delegated.id).map((r) => r.name).sort();
  check("P4: both people are notified of the escalation", escNotes.join(",") === "Dana Ruiz,Sam Okafor", escNotes.join(","));

  await as("Dana Ruiz");
  const csv = await page.evaluate(async () => (await fetch("/api/export")).text());
  const rows = csv.trim().split("\n");
  const total = q("select count(*) c from requests")[0].c;
  check("P4: CSV has a header and one row per request", rows[0].startsWith("number,title,requester") && rows.length === total + 1, `${rows.length - 1} rows / ${total} requests`);
  await as("Jo Park");
  const csvJo = await page.evaluate(async () => (await fetch("/api/export")).status);
  check("P4: non-admins can't export", csvJo === 403);

  // Mobile
  await page.setViewportSize({ width: 390, height: 844 });
  await as("Ana Lima");
  await page.goto(BASE + "/approvals");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check("Screens work on a phone (no horizontal overflow on the inbox)", !overflow);
} catch (e) {
  check("E2E run completed without crashing", false, e.message);
} finally {
  await browser.close();
  hook.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} acceptance checks passed`);
  process.exit(failed.length ? 1 : 0);
}

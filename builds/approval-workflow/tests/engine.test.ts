// Acceptance checks from blueprint section 15 (phases 2 and 4), automated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../lib/engine/store.ts";
import { seedBase, P } from "../lib/engine/seed.ts";
import { computeChain } from "../lib/engine/routing.ts";
import {
  addComment,
  cancelRequest,
  createRequest,
  decide,
  editRequest,
  reassignStep,
  resubmitRequest,
  savePerson,
  setOutOfOffice,
  submitRequest,
  tick,
} from "../lib/engine/actions.ts";
import { EngineError, type Category } from "../lib/engine/types.ts";

function setup() {
  let now = new Date("2026-10-12T09:00:00Z");
  const store = new MemoryStore(undefined, () => now);
  seedBase(store);
  return {
    store,
    advance(hours: number) {
      now = new Date(now.getTime() + hours * 3600_000);
    },
  };
}

const names = (store: MemoryStore, ids: string[]) => ids.map((id) => store.getPerson(id)!.name.split(" ")[0]);

function chainOf(store: MemoryStore, requester: string, dollars: number, category: Category) {
  return computeChain(store.listPeople(), store.listRules(), { requester_id: requester, amount_cents: dollars * 100, category });
}

function newRequest(store: MemoryStore, who: string, dollars: number, category: Category = "Hardware", title = "Thing") {
  return createRequest(store, who, { title, category, amount_cents: dollars * 100, justification: "Needed for work this quarter." });
}

const activeStep = (store: MemoryStore, requestId: string) => store.listSteps(requestId).find((s) => s.status === "active")!;

function expectError(fn: () => unknown, code: EngineError["code"], re?: RegExp) {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof EngineError, `expected EngineError, got ${e}`);
    assert.equal(e.code, code);
    if (re) assert.match(e.message, re);
    return true;
  });
}

// ── Section 6 worked examples ──

test("routing: Jo $2,400 Hardware → Maya, Ana", () => {
  const { store } = setup();
  const c = chainOf(store, P.jo, 2400, "Hardware");
  assert.deepEqual(names(store, c.map((s) => s.assignee_id)), ["Maya", "Ana"]);
  assert.deepEqual(c.map((s) => s.name), ["Manager", "Finance"]);
});

test("routing: Lee $300 Software → Sam, Ben", () => {
  const { store } = setup();
  const c = chainOf(store, P.lee, 300, "Software");
  assert.deepEqual(names(store, c.map((s) => s.assignee_id)), ["Sam", "Ben"]);
});

test("routing: Lee $12,000 Software → Sam, Ben, Ana, Dana", () => {
  const { store } = setup();
  const c = chainOf(store, P.lee, 12000, "Software");
  assert.deepEqual(names(store, c.map((s) => s.assignee_id)), ["Sam", "Ben", "Ana", "Dana"]);
  assert.ok(c.every((s) => s.status === "waiting"));
});

test("routing: Ana $2,000 Services → Dana, Finance skipped as duplicate", () => {
  const { store } = setup();
  const c = chainOf(store, P.ana, 2000, "Services");
  assert.equal(c.length, 2);
  assert.equal(c[0].assignee_id, P.dana);
  assert.equal(c[1].name, "Finance");
  assert.equal(c[1].original_assignee_id, P.ana);
  assert.equal(c[1].assignee_id, P.dana);
  assert.equal(c[1].status, "skipped");
  assert.equal(c[1].skip_reason, "Same approver as step 1");
});

test("routing: Dana $500 (no manager) → Ana as admin fallback", () => {
  const { store } = setup();
  const c = chainOf(store, P.dana, 500, "Other");
  assert.deepEqual(names(store, c.map((s) => s.assignee_id)), ["Ana"]);
});

test("routing: no eligible approver blocks submission", () => {
  const { store } = setup();
  const ana = store.getPerson(P.ana)!;
  store.savePerson({ ...ana, is_admin: false });
  expectError(() => chainOf(store, P.dana, 500, "Other"), "invalid", /No one can approve/);
});

// ── Phase 2 acceptance checks ──

test("phase 2: full laptop scenario", () => {
  const { store } = setup();
  const r = newRequest(store, P.jo, 2400, "Hardware", "New laptop");
  submitRequest(store, P.jo, r.id);

  // Ana can't act while Maya's step is active (R1)
  expectError(() => decide(store, P.ana, activeStep(store, r.id).id, "approve"), "forbidden");
  // Admin power doesn't bypass R1
  expectError(() => decide(store, P.dana, activeStep(store, r.id).id, "approve"), "forbidden");

  decide(store, P.maya, activeStep(store, r.id).id, "approve");
  assert.equal(activeStep(store, r.id).assignee_id, P.ana);

  // Reject / send back need a comment (R3)
  expectError(() => decide(store, P.ana, activeStep(store, r.id).id, "reject", ""), "invalid", /comment/);
  decide(store, P.ana, activeStep(store, r.id).id, "send_back", "Please add a quote.");
  assert.equal(store.getRequest(r.id)!.status, "changes_requested");

  // Edit to $800 and resubmit → new round, Maya only
  editRequest(store, P.jo, r.id, {
    title: "New laptop",
    category: "Hardware",
    amount_cents: 80_000,
    justification: "Needed for work this quarter.",
  });
  resubmitRequest(store, P.jo, r.id);
  const round2 = store.listSteps(r.id).filter((s) => s.round === 2);
  assert.deepEqual(names(store, round2.map((s) => s.assignee_id)), ["Maya"]);
  decide(store, P.maya, activeStep(store, r.id).id, "approve");
  assert.equal(store.getRequest(r.id)!.status, "approved");

  // Final state: can't cancel, can't edit (R4)
  expectError(() => cancelRequest(store, P.jo, r.id), "conflict");
  expectError(
    () => editRequest(store, P.jo, r.id, { title: "x laptop", category: "Hardware", amount_cents: 1, justification: "1234567890" }),
    "conflict",
  );

  // Audit log covers every action (R5)
  const types = store.listEvents(r.id).map((e) => e.type);
  for (const t of ["created", "submitted", "approved", "changes_requested", "edited", "resubmitted", "completed"]) {
    assert.ok(types.includes(t as never), `missing event ${t}`);
  }
});

test("phase 2: Ana's own $2,000 request goes to Dana with Finance skipped", () => {
  const { store } = setup();
  const r = newRequest(store, P.ana, 2000, "Services");
  submitRequest(store, P.ana, r.id);
  const steps = store.listSteps(r.id);
  assert.equal(steps[0].assignee_id, P.dana);
  assert.equal(steps[0].status, "active");
  assert.equal(steps[1].status, "skipped");
  decide(store, P.dana, steps[0].id, "approve");
  assert.equal(store.getRequest(r.id)!.status, "approved");
});

test("phase 2: a decided step can't be decided twice (concurrency)", () => {
  const { store } = setup();
  const r = newRequest(store, P.jo, 200);
  submitRequest(store, P.jo, r.id);
  const step = activeStep(store, r.id);
  decide(store, P.maya, step.id, "approve");
  expectError(() => decide(store, P.maya, step.id, "approve"), "conflict", /already decided/);
});

test("phase 2: reject cancels remaining steps and notifies requester", () => {
  const { store } = setup();
  const r = newRequest(store, P.lee, 12000, "Software");
  submitRequest(store, P.lee, r.id);
  decide(store, P.sam, activeStep(store, r.id).id, "reject", "Not this quarter.");
  const steps = store.listSteps(r.id);
  assert.equal(store.getRequest(r.id)!.status, "rejected");
  assert.deepEqual(steps.map((s) => s.status), ["rejected", "cancelled", "cancelled", "cancelled"]);
  const n = store.listNotifications().filter((x) => x.person_id === P.lee && x.kind === "rejected");
  assert.equal(n.length, 2); // slack + email
});

test("phase 2: only the requester can edit, submit or cancel", () => {
  const { store } = setup();
  const r = newRequest(store, P.jo, 200);
  expectError(() => submitRequest(store, P.maya, r.id), "forbidden");
  expectError(() => cancelRequest(store, P.maya, r.id), "forbidden");
  submitRequest(store, P.jo, r.id);
  cancelRequest(store, P.jo, r.id);
  assert.equal(store.getRequest(r.id)!.status, "cancelled");
  expectError(() => decide(store, P.maya, store.listSteps(r.id)[0].id, "approve"), "conflict", /cancelled/);
});

test("phase 2: validation", () => {
  const { store } = setup();
  expectError(() => createRequest(store, P.jo, { title: "", category: "Hardware", amount_cents: 100, justification: "long enough" }), "invalid");
  expectError(() => createRequest(store, P.jo, { title: "x", category: "Hardware", amount_cents: 0, justification: "long enough" }), "invalid");
  expectError(() => createRequest(store, P.jo, { title: "x", category: "Hardware", amount_cents: 100, justification: "short" }), "invalid");
  expectError(
    () => createRequest(store, P.jo, { title: "x", category: "Hardware", amount_cents: 100, justification: "long enough", link: "javascript:alert(1)" }),
    "invalid",
  );
});

test("comments notify requester and active approver, not the author", () => {
  const { store } = setup();
  const r = newRequest(store, P.jo, 200);
  submitRequest(store, P.jo, r.id);
  addComment(store, P.maya, r.id, "Which model?");
  const n = store.listNotifications().filter((x) => x.kind === "commented");
  assert.deepEqual([...new Set(n.map((x) => x.person_id))], [P.jo]);
});

// ── Phase 4 acceptance checks ──

test("phase 4: out-of-office delegation", () => {
  const { store } = setup();
  setOutOfOffice(store, P.maya, "2026-10-19T00:00:00Z", P.sam);
  const r = newRequest(store, P.jo, 200);
  submitRequest(store, P.jo, r.id);
  const step = activeStep(store, r.id);
  assert.equal(step.assignee_id, P.sam);
  assert.equal(step.original_assignee_id, P.maya);
  assert.ok(store.listEvents(r.id).some((e) => e.type === "delegated"));
});

test("phase 4: delegate who is the requester falls back to the approver's manager", () => {
  const { store } = setup();
  setOutOfOffice(store, P.maya, "2026-10-19T00:00:00Z", P.jo);
  const r = newRequest(store, P.jo, 200);
  submitRequest(store, P.jo, r.id);
  assert.equal(activeStep(store, r.id).assignee_id, P.dana);
});

test("phase 4: reminders at 24h, not again within 24h, escalation at 72h", () => {
  const { store, advance } = setup();
  const r = newRequest(store, P.jo, 200);
  submitRequest(store, P.jo, r.id);

  advance(25);
  assert.equal(tick(store).reminded.length, 1);
  advance(1);
  assert.equal(tick(store).reminded.length, 0);
  advance(24);
  assert.equal(tick(store).reminded.length, 1); // 50h: a day after the last reminder

  advance(23); // 73h
  const res = tick(store);
  assert.equal(res.escalated.length, 1);
  const step = activeStep(store, r.id);
  assert.equal(step.assignee_id, P.dana); // Maya's manager
  const esc = store.listNotifications().filter((x) => x.kind === "escalated" && x.channel === "slack");
  assert.deepEqual(esc.map((x) => x.person_id).sort(), [P.dana, P.maya].sort());
});

test("phase 4: escalation never lands on the requester", () => {
  const { store, advance } = setup();
  // Ana submits; Dana is her approver; Dana has no manager; fallback admin would be Ana (requester) → skip.
  const r = newRequest(store, P.ana, 200);
  submitRequest(store, P.ana, r.id);
  advance(80);
  const res = tick(store);
  assert.equal(res.escalated.length, 0);
  assert.equal(activeStep(store, r.id).assignee_id, P.dana);
});

test("admin reassign requires a comment and can't target the requester", () => {
  const { store } = setup();
  const r = newRequest(store, P.jo, 200);
  submitRequest(store, P.jo, r.id);
  const step = activeStep(store, r.id);
  expectError(() => reassignStep(store, P.jo, step.id, P.sam, "please"), "forbidden");
  expectError(() => reassignStep(store, P.dana, step.id, P.sam, ""), "invalid");
  expectError(() => reassignStep(store, P.dana, step.id, P.jo, "covering"), "invalid");
  reassignStep(store, P.dana, step.id, P.sam, "Maya is on leave");
  assert.equal(activeStep(store, r.id).assignee_id, P.sam);
});

test("R8: deactivating an assignee reassigns their active steps", () => {
  const { store } = setup();
  const r = newRequest(store, P.jo, 200);
  submitRequest(store, P.jo, r.id);
  const maya = store.getPerson(P.maya)!;
  savePerson(store, P.dana, { ...maya, active: false });
  assert.equal(activeStep(store, r.id).assignee_id, P.dana);
});

test("manager loops are rejected", () => {
  const { store } = setup();
  const dana = store.getPerson(P.dana)!;
  expectError(() => savePerson(store, P.dana, { ...dana, manager_id: P.jo }), "invalid", /loop/);
});

test("transaction rollback leaves no partial writes", () => {
  const { store } = setup();
  const ana = store.getPerson(P.ana)!;
  store.savePerson({ ...ana, is_admin: false });
  const r = newRequest(store, P.dana, 500);
  const before = JSON.stringify(store.data);
  expectError(() => submitRequest(store, P.dana, r.id), "invalid");
  assert.equal(JSON.stringify(store.data), before);
});

test("spec fix: nobody is asked to approve the same request twice after escalation", () => {
  const { store, advance } = setup();
  // Lee $12,000 Software: Sam → Ben → Ana → Dana. Sam sits on it; escalation sends step 1 to Dana.
  const r = newRequest(store, P.lee, 12000, "Software");
  submitRequest(store, P.lee, r.id);
  advance(73);
  tick(store);
  assert.equal(activeStep(store, r.id).assignee_id, P.dana);
  decide(store, P.dana, activeStep(store, r.id).id, "approve");
  decide(store, P.ben, activeStep(store, r.id).id, "approve");
  decide(store, P.ana, activeStep(store, r.id).id, "approve");
  // Dana's Executive step is skipped because she already approved step 1.
  const steps = store.listSteps(r.id);
  assert.equal(steps[3].status, "skipped");
  assert.equal(steps[3].skip_reason, "Already approved at step 1");
  assert.equal(store.getRequest(r.id)!.status, "approved");
});

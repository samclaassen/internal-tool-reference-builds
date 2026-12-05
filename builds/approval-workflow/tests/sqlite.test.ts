// The same engine on the real database layer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SqliteStore } from "../lib/sqlite-store.ts";
import { seedAll, P } from "../lib/engine/seed.ts";
import { createRequest, decide, submitRequest } from "../lib/engine/actions.ts";
import { EngineError } from "../lib/engine/types.ts";

test("sqlite: seed creates one request in each status", () => {
  const store = new SqliteStore(":memory:");
  seedAll(store);
  const statuses = new Set(store.listRequests().map((r) => r.status));
  for (const s of ["draft", "pending", "approved", "changes_requested", "rejected", "cancelled"]) assert.ok(statuses.has(s as never), s);
  assert.equal(store.listPeople().length, 7);
});

test("sqlite: approve flow and sequential numbers", () => {
  const store = new SqliteStore(":memory:");
  seedAll(store);
  const r = createRequest(store, P.jo, { title: "Tablet", category: "Hardware", amount_cents: 250_000, justification: "Field research tablet." });
  assert.equal(r.number, store.listRequests().length + 200);
  submitRequest(store, P.jo, r.id);
  const s1 = store.listSteps(r.id).find((s) => s.status === "active")!;
  decide(store, P.maya, s1.id, "approve");
  const s2 = store.listSteps(r.id).find((s) => s.status === "active")!;
  assert.equal(s2.assignee_id, P.ana);
});

test("sqlite: failed action rolls back", () => {
  const store = new SqliteStore(":memory:");
  seedAll(store);
  const r = createRequest(store, P.jo, { title: "Tablet", category: "Hardware", amount_cents: 250_000, justification: "Field research tablet." });
  submitRequest(store, P.jo, r.id);
  const s1 = store.listSteps(r.id).find((s) => s.status === "active")!;
  const eventsBefore = store.listEvents(r.id).length;
  assert.throws(() => decide(store, P.maya, s1.id, "reject", ""), EngineError);
  assert.equal(store.listEvents(r.id).length, eventsBefore);
  assert.equal(store.getStep(s1.id)!.status, "active");
});

test("sqlite: audit log is append-only at the database level (R5)", () => {
  const store = new SqliteStore(":memory:");
  seedAll(store);
  assert.throws(() => store.db.exec("update events set comment = 'tampered'"), /append-only/);
  assert.throws(() => store.db.exec("delete from events"), /append-only/);
});

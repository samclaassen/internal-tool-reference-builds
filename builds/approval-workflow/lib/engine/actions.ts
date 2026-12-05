// Lifecycle: blueprint sections 7, 8 and 12. Every exported function is one user or system action.
import { computeChain, managerOrFallback } from "./routing";
import type { Store } from "./store";
import {
  CATEGORIES,
  EngineError,
  type Event,
  type EventType,
  type Notification,
  type NotificationKind,
  type Person,
  type Request,
  type RequestInput,
  type Rule,
  type Step,
} from "./types";

const HOUR = 60 * 60 * 1000;
export const REMIND_AFTER_HOURS = 24;
export const ESCALATE_AFTER_HOURS = 72;

// ───────────────────────── helpers ─────────────────────────

const iso = (store: Store) => store.now().toISOString();

export function formatMoney(cents: number): string {
  // R6: thousands separators; two decimals only when cents are non-zero.
  const hasCents = cents % 100 !== 0;
  return (
    "$" +
    (cents / 100).toLocaleString("en-US", {
      minimumFractionDigits: hasCents ? 2 : 0,
      maximumFractionDigits: hasCents ? 2 : 0,
    })
  );
}

function logEvent(
  store: Store,
  e: { request_id: string; type: EventType; actor_id: string | null; step_id?: string | null; comment?: string | null; data?: Record<string, unknown> | null },
) {
  const event: Event = {
    id: store.newId(),
    request_id: e.request_id,
    step_id: e.step_id ?? null,
    actor_id: e.actor_id,
    type: e.type,
    comment: e.comment ?? null,
    data: e.data ?? null,
    created_at: iso(store),
  };
  store.appendEvent(event);
}

// Section 10: which channels each notification uses.
const CHANNELS: Record<NotificationKind, Notification["channel"][]> = {
  step_activated: ["slack", "email"],
  approved: ["slack", "email"],
  rejected: ["slack", "email"],
  changes_requested: ["slack", "email"],
  reminder: ["slack"],
  escalated: ["slack", "email"],
  cancelled: ["slack"],
  commented: ["slack"],
};

function notify(store: Store, personId: string, kind: NotificationKind, request: Request, extra: Record<string, unknown> = {}) {
  const requester = store.getPerson(request.requester_id);
  for (const channel of CHANNELS[kind]) {
    store.enqueueNotification({
      id: store.newId(),
      person_id: personId,
      channel,
      kind,
      request_id: request.id,
      payload: {
        request_number: request.number,
        title: request.title,
        amount: formatMoney(request.amount_cents),
        requester_name: requester?.name ?? "",
        path: `/requests/${request.id}`,
        ...extra,
      },
      created_at: iso(store),
      sent_at: null,
      error: null,
    });
  }
}

function getPersonOrThrow(store: Store, id: string): Person {
  const p = store.getPerson(id);
  if (!p) throw new EngineError("not_found", "Person not found.");
  return p;
}

function getRequestOrThrow(store: Store, id: string): Request {
  const r = store.getRequest(id);
  if (!r) throw new EngineError("not_found", "Request not found.");
  return r;
}

function requireActiveActor(store: Store, actorId: string): Person {
  const actor = getPersonOrThrow(store, actorId);
  if (!actor.active) throw new EngineError("forbidden", "Your account is inactive.");
  return actor;
}

function requireAdmin(store: Store, actorId: string): Person {
  const actor = requireActiveActor(store, actorId);
  if (!actor.is_admin) throw new EngineError("forbidden", "Only admins can do this.");
  return actor;
}

function requireComment(comment: string | null | undefined, what: string): string {
  const c = (comment ?? "").trim();
  if (c.length < 3) throw new EngineError("invalid", `A comment is required to ${what}.`);
  return c;
}

function validateInput(input: RequestInput): RequestInput {
  const title = (input.title ?? "").trim();
  if (!title) throw new EngineError("invalid", "Title is required.");
  if (title.length > 120) throw new EngineError("invalid", "Title must be 120 characters or fewer.");
  if (!CATEGORIES.includes(input.category)) throw new EngineError("invalid", "Choose a category.");
  if (!Number.isInteger(input.amount_cents) || input.amount_cents <= 0)
    throw new EngineError("invalid", "Amount must be greater than zero.");
  const justification = (input.justification ?? "").trim();
  if (justification.length < 10) throw new EngineError("invalid", "Justification must be at least 10 characters.");
  const link = input.link?.trim() || null;
  if (link) {
    try {
      const u = new URL(link);
      if (!["http:", "https:"].includes(u.protocol)) throw new Error();
    } catch {
      throw new EngineError("invalid", "Link must be a valid http(s) URL.");
    }
  }
  const needed_by = input.needed_by?.trim() || null;
  if (needed_by && !/^\d{4}-\d{2}-\d{2}$/.test(needed_by)) throw new EngineError("invalid", "Needed-by must be a date.");
  return {
    title,
    category: input.category,
    amount_cents: input.amount_cents,
    vendor: input.vendor?.trim() || null,
    justification,
    needed_by,
    link,
  };
}

/** Who a step would go to right now, applying out-of-office delegation (section 12). */
function resolveAssignee(store: Store, request: Request, step: Step): { to: string; delegatedFrom: string | null } {
  const now = store.now();
  const assignee = getPersonOrThrow(store, step.assignee_id);
  const away = assignee.out_of_office_until && new Date(assignee.out_of_office_until) > now;
  if (away && assignee.delegate_id) {
    const people = store.listPeople();
    let delegate = people.find((p) => p.id === assignee.delegate_id && p.active);
    if (!delegate || delegate.id === request.requester_id) {
      delegate = managerOrFallback(people, assignee.id, request.requester_id);
    }
    if (delegate && delegate.id !== assignee.id) return { to: delegate.id, delegatedFrom: assignee.id };
  }
  return { to: assignee.id, delegatedFrom: null };
}

/**
 * Activate the next waiting step after `afterPosition` in the current round.
 * Spec change found in the test build: if the person who would act has already approved an
 * earlier step in this round (possible after delegation, escalation or reassignment), the step
 * is skipped instead of asking them twice. Returns false when no step is left.
 */
function activateNext(store: Store, request: Request, afterPosition: number): boolean {
  const steps = store.listSteps(request.id).filter((s) => s.round === request.round);
  for (const step of steps.filter((s) => s.status === "waiting" && s.position > afterPosition)) {
    const { to, delegatedFrom } = resolveAssignee(store, request, step);
    const alreadyApproved = steps.find((s) => s.status === "approved" && s.assignee_id === to);
    if (alreadyApproved) {
      step.status = "skipped";
      step.skip_reason = `Already approved at step ${alreadyApproved.position}`;
      store.saveStep(step);
      logEvent(store, { request_id: request.id, step_id: step.id, actor_id: null, type: "skipped", data: { reason: step.skip_reason } });
      continue;
    }
    if (delegatedFrom) {
      step.assignee_id = to;
      logEvent(store, {
        request_id: request.id,
        step_id: step.id,
        actor_id: null,
        type: "delegated",
        data: { from: delegatedFrom, to, until: store.getPerson(delegatedFrom)?.out_of_office_until },
      });
    }
    step.status = "active";
    step.activated_at = store.now().toISOString();
    step.last_reminded_at = null;
    store.saveStep(step);
    request.current_step_id = step.id;
    store.saveRequest(request);
    logEvent(store, { request_id: request.id, step_id: step.id, actor_id: null, type: "step_activated", data: { assignee: step.assignee_id, step: step.name } });
    notify(store, step.assignee_id, "step_activated", request, { step_name: step.name, step_id: step.id });
    return true;
  }
  return false;
}

function startRound(store: Store, request: Request, actorId: string, type: "submitted" | "resubmitted") {
  const chain = computeChain(store.listPeople(), store.listRules(), request);
  request.round += 1;
  request.status = "pending";
  request.submitted_at = iso(store);
  request.decided_at = null;
  const steps: Step[] = chain.map((c) => ({
    id: store.newId(),
    request_id: request.id,
    round: request.round,
    position: c.position,
    name: c.name,
    assignee_id: c.assignee_id,
    original_assignee_id: c.original_assignee_id,
    status: c.status,
    skip_reason: c.skip_reason,
    activated_at: null,
    decided_at: null,
    last_reminded_at: null,
    escalated_at: null,
  }));
  steps.forEach((s) => store.saveStep(s));
  store.saveRequest(request);
  logEvent(store, {
    request_id: request.id,
    actor_id: actorId,
    type,
    data: {
      round: request.round,
      chain: chain.map((c) => ({ step: c.name, assignee: c.assignee_id, status: c.status, note: c.note ?? c.skip_reason })),
    },
  });
  if (!activateNext(store, request, 0)) throw new EngineError("invalid", "No approval steps could be created.");
  return request;
}

function cancelOpenSteps(store: Store, request: Request) {
  for (const s of store.listSteps(request.id)) {
    if (s.round === request.round && (s.status === "waiting" || s.status === "active")) {
      s.status = "cancelled";
      store.saveStep(s);
    }
  }
}

// ───────────────────────── requester actions ─────────────────────────

export function createRequest(store: Store, actorId: string, input: RequestInput): Request {
  return store.transaction(() => {
    requireActiveActor(store, actorId);
    const v = validateInput(input);
    const request: Request = {
      id: store.newId(),
      number: store.nextRequestNumber(),
      requester_id: actorId,
      title: v.title,
      category: v.category,
      amount_cents: v.amount_cents,
      vendor: v.vendor ?? null,
      justification: v.justification,
      needed_by: v.needed_by ?? null,
      link: v.link ?? null,
      status: "draft",
      current_step_id: null,
      round: 0,
      created_at: iso(store),
      submitted_at: null,
      decided_at: null,
    };
    store.saveRequest(request);
    logEvent(store, { request_id: request.id, actor_id: actorId, type: "created" });
    return request;
  });
}

export function editRequest(store: Store, actorId: string, requestId: string, input: RequestInput): Request {
  return store.transaction(() => {
    requireActiveActor(store, actorId);
    const request = getRequestOrThrow(store, requestId);
    if (request.requester_id !== actorId) throw new EngineError("forbidden", "Only the requester can edit this request.");
    if (request.status !== "draft" && request.status !== "changes_requested")
      throw new EngineError("conflict", "This request can't be edited in its current state."); // R4
    const v = validateInput(input);
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of ["title", "category", "amount_cents", "vendor", "justification", "needed_by", "link"] as const) {
      const before = request[key] ?? null;
      const after = (v[key] as unknown) ?? null;
      if (before !== after) changes[key] = [before, after];
    }
    Object.assign(request, {
      title: v.title,
      category: v.category,
      amount_cents: v.amount_cents,
      vendor: v.vendor ?? null,
      justification: v.justification,
      needed_by: v.needed_by ?? null,
      link: v.link ?? null,
    });
    store.saveRequest(request);
    if (Object.keys(changes).length) logEvent(store, { request_id: request.id, actor_id: actorId, type: "edited", data: { changes } });
    return request;
  });
}

export function submitRequest(store: Store, actorId: string, requestId: string): Request {
  return store.transaction(() => {
    requireActiveActor(store, actorId);
    const request = getRequestOrThrow(store, requestId);
    if (request.requester_id !== actorId) throw new EngineError("forbidden", "Only the requester can submit this request.");
    if (request.status !== "draft") throw new EngineError("conflict", "Only drafts can be submitted.");
    return startRound(store, request, actorId, "submitted");
  });
}

export function resubmitRequest(store: Store, actorId: string, requestId: string): Request {
  return store.transaction(() => {
    requireActiveActor(store, actorId);
    const request = getRequestOrThrow(store, requestId);
    if (request.requester_id !== actorId) throw new EngineError("forbidden", "Only the requester can resubmit this request.");
    if (request.status !== "changes_requested") throw new EngineError("conflict", "Only requests sent back for changes can be resubmitted.");
    return startRound(store, request, actorId, "resubmitted");
  });
}

export function cancelRequest(store: Store, actorId: string, requestId: string): Request {
  return store.transaction(() => {
    requireActiveActor(store, actorId);
    const request = getRequestOrThrow(store, requestId);
    if (request.requester_id !== actorId) throw new EngineError("forbidden", "Only the requester can cancel this request.");
    if (!["draft", "pending", "changes_requested"].includes(request.status))
      throw new EngineError("conflict", "This request is final and can't be cancelled.");
    const active = request.current_step_id ? store.getStep(request.current_step_id) : undefined;
    cancelOpenSteps(store, request);
    request.status = "cancelled";
    request.current_step_id = null;
    request.decided_at = iso(store);
    store.saveRequest(request);
    logEvent(store, { request_id: request.id, actor_id: actorId, type: "cancelled" });
    if (active && active.status === "active") notify(store, active.assignee_id, "cancelled", request, { step_name: active.name });
    return request;
  });
}

// ───────────────────────── approver actions ─────────────────────────

type Decision = "approve" | "reject" | "send_back";

export function decide(store: Store, actorId: string, stepId: string, decision: Decision, comment?: string | null): Request {
  return store.transaction(() => {
    const actor = requireActiveActor(store, actorId);
    const step = store.getStep(stepId);
    if (!step) throw new EngineError("not_found", "Step not found.");
    const request = getRequestOrThrow(store, step.request_id);
    if (request.status === "cancelled") throw new EngineError("conflict", "This request was cancelled.");
    // Status check inside the transaction (section 13: concurrent decisions).
    if (step.status !== "active" || request.status !== "pending") {
      throw new EngineError("conflict", "This step was already decided.");
    }
    if (step.assignee_id !== actor.id) throw new EngineError("forbidden", "You're not the approver for this step."); // R1
    if (request.requester_id === actor.id) throw new EngineError("forbidden", "You can't approve your own request."); // R2

    const now = iso(store);
    if (decision === "approve") {
      step.status = "approved";
      step.decided_at = now;
      store.saveStep(step);
      logEvent(store, { request_id: request.id, step_id: step.id, actor_id: actor.id, type: "approved", comment: comment?.trim() || null });
      if (!activateNext(store, request, step.position)) {
        request.status = "approved";
        request.decided_at = now;
        request.current_step_id = null;
        store.saveRequest(request);
        logEvent(store, { request_id: request.id, actor_id: null, type: "completed", data: { outcome: "approved" } });
        notify(store, request.requester_id, "approved", request);
      }
      return request;
    }

    const text = requireComment(comment, decision === "reject" ? "reject" : "send back"); // R3
    step.status = decision === "reject" ? "rejected" : "changes_requested";
    step.decided_at = now;
    store.saveStep(step);
    cancelOpenSteps(store, request);
    request.status = decision === "reject" ? "rejected" : "changes_requested";
    request.current_step_id = null;
    if (decision === "reject") request.decided_at = now;
    store.saveRequest(request);
    logEvent(store, {
      request_id: request.id,
      step_id: step.id,
      actor_id: actor.id,
      type: decision === "reject" ? "rejected" : "changes_requested",
      comment: text,
    });
    notify(store, request.requester_id, decision === "reject" ? "rejected" : "changes_requested", request, {
      step_name: step.name,
      by_name: actor.name,
      comment: text,
    });
    return request;
  });
}

export function addComment(store: Store, actorId: string, requestId: string, text: string): void {
  store.transaction(() => {
    requireActiveActor(store, actorId);
    const request = getRequestOrThrow(store, requestId);
    const body = (text ?? "").trim();
    if (!body) throw new EngineError("invalid", "Comment can't be empty.");
    logEvent(store, { request_id: request.id, actor_id: actorId, type: "commented", comment: body });
    const recipients = new Set<string>([request.requester_id]);
    const active = request.current_step_id ? store.getStep(request.current_step_id) : undefined;
    if (active?.status === "active") recipients.add(active.assignee_id);
    recipients.delete(actorId);
    const author = store.getPerson(actorId);
    recipients.forEach((pid) => notify(store, pid, "commented", request, { by_name: author?.name, comment: body }));
  });
}

// ───────────────────────── admin actions ─────────────────────────

export function reassignStep(store: Store, adminId: string, stepId: string, newAssigneeId: string, comment: string): Request {
  return store.transaction(() => {
    requireAdmin(store, adminId);
    const text = requireComment(comment, "reassign");
    const step = store.getStep(stepId);
    if (!step) throw new EngineError("not_found", "Step not found.");
    const request = getRequestOrThrow(store, step.request_id);
    if (step.status !== "active" || request.status !== "pending") throw new EngineError("conflict", "Only the active step can be reassigned.");
    const to = getPersonOrThrow(store, newAssigneeId);
    if (!to.active) throw new EngineError("invalid", "That person is inactive.");
    if (to.id === request.requester_id) throw new EngineError("invalid", "The requester can't approve their own request.");
    if (to.id === step.assignee_id) throw new EngineError("invalid", "That person is already assigned.");
    const from = step.assignee_id;
    step.assignee_id = to.id;
    step.activated_at = iso(store);
    step.last_reminded_at = null;
    store.saveStep(step);
    logEvent(store, { request_id: request.id, step_id: step.id, actor_id: adminId, type: "reassigned", comment: text, data: { from, to: to.id } });
    notify(store, to.id, "step_activated", request, { step_name: step.name, step_id: step.id, reason: text });
    return request;
  });
}

export function savePerson(store: Store, adminId: string, input: Omit<Person, "id"> & { id?: string }): Person {
  return store.transaction(() => {
    requireAdmin(store, adminId);
    const name = input.name.trim();
    const email = input.email.trim().toLowerCase();
    if (!name) throw new EngineError("invalid", "Name is required.");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new EngineError("invalid", "Enter a valid email.");
    const people = store.listPeople();
    if (people.some((p) => p.email === email && p.id !== input.id)) throw new EngineError("invalid", "Someone already has that email.");
    const id = input.id ?? store.newId();
    if (input.manager_id === id) throw new EngineError("invalid", "A person can't be their own manager.");
    // Interpretation (not in spec): block manager cycles, which would make routing loop.
    let cursor = input.manager_id;
    const seen = new Set([id]);
    while (cursor) {
      if (seen.has(cursor)) throw new EngineError("invalid", "That manager would create a reporting loop.");
      seen.add(cursor);
      cursor = people.find((p) => p.id === cursor)?.manager_id ?? null;
    }
    const before = people.find((p) => p.id === id);
    const person: Person = {
      id,
      name,
      email,
      manager_id: input.manager_id || null,
      is_admin: !!input.is_admin,
      slack_user_id: input.slack_user_id || null,
      out_of_office_until: input.out_of_office_until || null,
      delegate_id: input.delegate_id || null,
      active: input.active,
    };
    store.savePerson(person);
    // R8: deactivation reassigns active steps.
    if (before?.active && !person.active) reassignAwayFrom(store, person.id, "Assignee was deactivated");
    return person;
  });
}

function reassignAwayFrom(store: Store, personId: string, reason: string) {
  const people = store.listPeople();
  for (const step of store.listActiveSteps().filter((s) => s.assignee_id === personId)) {
    const request = getRequestOrThrow(store, step.request_id);
    const to = managerOrFallback(people, personId, request.requester_id);
    if (!to) continue;
    step.assignee_id = to.id;
    step.activated_at = iso(store);
    step.last_reminded_at = null;
    store.saveStep(step);
    logEvent(store, { request_id: request.id, step_id: step.id, actor_id: null, type: "reassigned", comment: reason, data: { from: personId, to: to.id } });
    notify(store, to.id, "step_activated", request, { step_name: step.name, step_id: step.id, reason });
  }
}

export function setOutOfOffice(store: Store, actorId: string, until: string | null, delegateId: string | null): Person {
  return store.transaction(() => {
    const me = requireActiveActor(store, actorId);
    if (delegateId && delegateId === me.id) throw new EngineError("invalid", "You can't delegate to yourself.");
    if (until && !delegateId) throw new EngineError("invalid", "Choose a delegate for while you're away.");
    if (delegateId) {
      const d = getPersonOrThrow(store, delegateId);
      if (!d.active) throw new EngineError("invalid", "That person is inactive.");
    }
    me.out_of_office_until = until;
    me.delegate_id = delegateId;
    store.savePerson(me);
    return me;
  });
}

export function saveRule(store: Store, adminId: string, input: Omit<Rule, "id"> & { id?: string }): Rule {
  return store.transaction(() => {
    requireAdmin(store, adminId);
    if (!input.name.trim()) throw new EngineError("invalid", "Rule name is required.");
    const approver = getPersonOrThrow(store, input.approver_id);
    if (!approver.active) throw new EngineError("invalid", "Choose an active approver.");
    if (!Number.isInteger(input.min_amount_cents) || input.min_amount_cents < 0)
      throw new EngineError("invalid", "Minimum amount can't be negative.");
    const rule: Rule = { ...input, id: input.id ?? store.newId(), name: input.name.trim() };
    store.saveRule(rule);
    return rule;
  });
}

// ───────────────────────── scheduled job ─────────────────────────

export type TickResult = { reminded: string[]; escalated: string[] };

/** Section 12: reminders after 24h, escalation after 72h. Safe to run repeatedly. */
export function tick(store: Store): TickResult {
  return store.transaction(() => {
    const now = store.now();
    const people = store.listPeople();
    const result: TickResult = { reminded: [], escalated: [] };
    for (const step of store.listActiveSteps()) {
      if (!step.activated_at) continue;
      const request = getRequestOrThrow(store, step.request_id);
      if (request.status !== "pending") continue;
      const age = (now.getTime() - new Date(step.activated_at).getTime()) / HOUR;

      if (age >= ESCALATE_AFTER_HOURS) {
        const to = managerOrFallback(people, step.assignee_id, request.requester_id);
        if (to && to.id !== request.requester_id && to.id !== step.assignee_id) {
          const from = step.assignee_id;
          step.assignee_id = to.id;
          step.activated_at = now.toISOString();
          step.escalated_at = now.toISOString();
          step.last_reminded_at = null;
          store.saveStep(step);
          logEvent(store, {
            request_id: request.id,
            step_id: step.id,
            actor_id: null,
            type: "escalated",
            data: { from, to: to.id, after_hours: Math.floor(age) },
          });
          const fromName = people.find((p) => p.id === from)?.name;
          notify(store, to.id, "escalated", request, { step_name: step.name, step_id: step.id, from_name: fromName, to_name: to.name });
          notify(store, from, "escalated", request, { step_name: step.name, step_id: step.id, from_name: fromName, to_name: to.name });
          result.escalated.push(step.id);
          continue;
        }
      }

      if (age >= REMIND_AFTER_HOURS) {
        const last = step.last_reminded_at ? new Date(step.last_reminded_at).getTime() : 0;
        if (!last || (now.getTime() - last) / HOUR >= REMIND_AFTER_HOURS) {
          step.last_reminded_at = now.toISOString();
          store.saveStep(step);
          logEvent(store, { request_id: request.id, step_id: step.id, actor_id: null, type: "reminded", data: { waiting_hours: Math.floor(age) } });
          notify(store, step.assignee_id, "reminder", request, { step_name: step.name, step_id: step.id, waiting_days: Math.max(1, Math.floor(age / 24)) });
          result.reminded.push(step.id);
        }
      }
    }
    return result;
  });
}

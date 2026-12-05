"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import * as engine from "@/lib/engine/actions";
import { computeChain } from "@/lib/engine/routing";
import { CATEGORIES, EngineError, type Category, type RequestInput } from "@/lib/engine/types";
import { linkSlackUser, processOutbox } from "@/lib/slack";
import { currentUser, env, getStore, requireAdminUser, requireUser } from "@/lib/server";
import { parseAmount } from "@/lib/format";

function deliverLater() {
  after(async () => {
    await processOutbox(getStore(), env);
  });
}

function fail(back: string, e: unknown): never {
  if (e instanceof EngineError) redirect(`${back}${back.includes("?") ? "&" : "?"}error=${encodeURIComponent(e.message)}`);
  throw e;
}

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

function readInput(fd: FormData): RequestInput {
  return {
    title: str(fd, "title"),
    category: str(fd, "category") as Category,
    amount_cents: parseAmount(str(fd, "amount")),
    vendor: str(fd, "vendor") || null,
    justification: str(fd, "justification"),
    needed_by: str(fd, "needed_by") || null,
    link: str(fd, "link") || null,
  };
}

// ── session (development sign-in switcher, Phase 1 step 5) ──

export async function signInAs(fd: FormData) {
  const id = str(fd, "person_id");
  const p = getStore().getPerson(id);
  if (!p || !p.active) redirect("/signin?error=Unknown%20person");
  (await cookies()).set("aw_user", id, { httpOnly: true, sameSite: "lax", path: "/" });
  redirect(str(fd, "next") || "/");
}

export async function signOut() {
  (await cookies()).delete("aw_user");
  redirect("/signin");
}

// ── requests ──

export async function previewChain(input: { amount: string; category: string }) {
  const me = await currentUser();
  if (!me) return { ok: false as const, error: "Not signed in" };
  const amount_cents = parseAmount(input.amount);
  if (!amount_cents || amount_cents <= 0 || !CATEGORIES.includes(input.category as Category)) return { ok: true as const, steps: [] };
  const store = getStore();
  try {
    const chain = computeChain(store.listPeople(), store.listRules(), {
      requester_id: me.id,
      amount_cents,
      category: input.category as Category,
    });
    return {
      ok: true as const,
      steps: chain.map((c) => ({
        name: c.name,
        person: store.getPerson(c.assignee_id)?.name ?? "?",
        skipped: c.status === "skipped",
        note: c.skip_reason ?? c.note,
      })),
    };
  } catch (e) {
    return { ok: false as const, error: (e as Error).message };
  }
}

export async function createRequestAction(fd: FormData) {
  const me = await requireUser();
  const store = getStore();
  let id: string;
  try {
    const r = engine.createRequest(store, me.id, readInput(fd));
    id = r.id;
    if (str(fd, "intent") === "submit") engine.submitRequest(store, me.id, r.id);
  } catch (e) {
    fail("/requests/new", e);
  }
  deliverLater();
  redirect(`/requests/${id!}`);
}

export async function updateRequestAction(fd: FormData) {
  const me = await requireUser();
  const store = getStore();
  const id = str(fd, "id");
  try {
    engine.editRequest(store, me.id, id, readInput(fd));
    const intent = str(fd, "intent");
    const r = store.getRequest(id)!;
    if (intent === "submit") {
      if (r.status === "draft") engine.submitRequest(store, me.id, id);
      else if (r.status === "changes_requested") engine.resubmitRequest(store, me.id, id);
    }
  } catch (e) {
    fail(`/requests/${id}/edit`, e);
  }
  deliverLater();
  redirect(`/requests/${id}`);
}

export async function submitAction(fd: FormData) {
  const me = await requireUser();
  const id = str(fd, "id");
  try {
    const r = getStore().getRequest(id);
    if (r?.status === "changes_requested") engine.resubmitRequest(getStore(), me.id, id);
    else engine.submitRequest(getStore(), me.id, id);
  } catch (e) {
    fail(`/requests/${id}`, e);
  }
  deliverLater();
  redirect(`/requests/${id}`);
}

export async function cancelAction(fd: FormData) {
  const me = await requireUser();
  const id = str(fd, "id");
  try {
    engine.cancelRequest(getStore(), me.id, id);
  } catch (e) {
    fail(`/requests/${id}`, e);
  }
  deliverLater();
  redirect(`/requests/${id}`);
}

export async function decideAction(fd: FormData) {
  const me = await requireUser();
  const stepId = str(fd, "step_id");
  const decision = str(fd, "decision") as "approve" | "reject" | "send_back";
  const back = str(fd, "back") || "/approvals";
  let requestId = "";
  try {
    requestId = engine.decide(getStore(), me.id, stepId, decision, str(fd, "comment") || null).id;
  } catch (e) {
    fail(back, e);
  }
  deliverLater();
  redirect(back.startsWith("/approvals") ? "/approvals" : `/requests/${requestId}`);
}

export async function commentAction(fd: FormData) {
  const me = await requireUser();
  const id = str(fd, "id");
  try {
    engine.addComment(getStore(), me.id, id, str(fd, "comment"));
  } catch (e) {
    fail(`/requests/${id}`, e);
  }
  deliverLater();
  redirect(`/requests/${id}#comments`);
}

export async function reassignAction(fd: FormData) {
  const me = await requireAdminUser();
  const id = str(fd, "id");
  try {
    engine.reassignStep(getStore(), me.id, str(fd, "step_id"), str(fd, "person_id"), str(fd, "comment"));
  } catch (e) {
    fail(`/requests/${id}`, e);
  }
  deliverLater();
  redirect(`/requests/${id}`);
}

// ── admin ──

export async function savePersonAction(fd: FormData) {
  const me = await requireAdminUser();
  const id = str(fd, "id") || undefined;
  const existing = id ? getStore().getPerson(id) : undefined;
  try {
    engine.savePerson(getStore(), me.id, {
      id,
      name: str(fd, "name"),
      email: str(fd, "email"),
      manager_id: str(fd, "manager_id") || null,
      is_admin: fd.get("is_admin") === "on",
      slack_user_id: existing?.slack_user_id ?? null,
      out_of_office_until: existing?.out_of_office_until ?? null,
      delegate_id: existing?.delegate_id ?? null,
      active: fd.get("active") === "on",
    });
  } catch (e) {
    fail("/admin/people", e);
  }
  deliverLater();
  redirect("/admin/people");
}

export async function linkSlackAction() {
  await requireAdminUser();
  const store = getStore();
  for (const p of store.listPeople().filter((x) => x.active && !x.slack_user_id)) {
    await linkSlackUser(store, p, env);
  }
  redirect("/admin/people");
}

export async function saveRuleAction(fd: FormData) {
  const me = await requireAdminUser();
  try {
    engine.saveRule(getStore(), me.id, {
      id: str(fd, "id") || undefined,
      name: str(fd, "name"),
      approver_id: str(fd, "approver_id"),
      min_amount_cents: parseAmount(str(fd, "min_amount") || "0"),
      category: (str(fd, "category") || null) as Category | null,
      position: Number(str(fd, "position") || "99"),
      active: fd.get("active") === "on",
    });
  } catch (e) {
    fail("/admin/rules", e);
  }
  redirect("/admin/rules");
}

export async function setOutOfOfficeAction(fd: FormData) {
  const me = await requireUser();
  const until = str(fd, "until");
  try {
    engine.setOutOfOffice(
      getStore(),
      me.id,
      fd.get("clear") ? null : until ? new Date(until + "T23:59:59Z").toISOString() : null,
      fd.get("clear") ? null : str(fd, "delegate_id") || null,
    );
  } catch (e) {
    fail("/settings", e);
  }
  redirect("/settings?saved=1");
}

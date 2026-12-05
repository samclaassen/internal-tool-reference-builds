import { currentUser, getStore } from "@/lib/server";

const esc = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// Section 15, Phase 4 step 4: CSV export for admins.
export async function GET(req: Request) {
  const me = await currentUser();
  if (!me?.is_admin) return new Response("Forbidden", { status: 403 });
  const f = Object.fromEntries(new URL(req.url).searchParams);
  const store = getStore();
  const header = ["number", "title", "requester", "category", "amount", "status", "submitted_at", "decided_at", "approvers"];
  const lines = [header.join(",")];
  for (const r of store.listRequests()) {
    if (f.status && r.status !== f.status) continue;
    if (f.category && r.category !== f.category) continue;
    if (f.requester && r.requester_id !== f.requester) continue;
    if (f.from && r.created_at.slice(0, 10) < f.from) continue;
    if (f.to && r.created_at.slice(0, 10) > f.to) continue;
    const approvers = store
      .listSteps(r.id)
      .filter((s) => s.round === r.round && s.status === "approved")
      .map((s) => `${s.name}: ${store.getPerson(s.assignee_id)?.name}`)
      .join("; ");
    lines.push(
      [r.number, r.title, store.getPerson(r.requester_id)?.name, r.category, (r.amount_cents / 100).toFixed(2), r.status, r.submitted_at, r.decided_at, approvers]
        .map(esc)
        .join(","),
    );
  }
  return new Response(lines.join("\n") + "\n", {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="requests.csv"' },
  });
}

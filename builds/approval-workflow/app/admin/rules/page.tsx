import Flash from "@/components/Flash";
import { getStore, requireAdminUser } from "@/lib/server";
import { saveRuleAction } from "@/app/actions";
import { computeChain } from "@/lib/engine/routing";
import { CATEGORIES, type Person, type Rule } from "@/lib/engine/types";
import { formatMoney } from "@/lib/format";

function RuleForm({ r, people }: { r?: Rule; people: Person[] }) {
  return (
    <form action={saveRuleAction} className="row-actions pad" style={{ alignItems: "end", borderBottom: "1px solid var(--line)" }}>
      {r && <input type="hidden" name="id" value={r.id} />}
      <label style={{ width: 70 }}>
        Order
        <input name="position" type="number" defaultValue={r?.position ?? 10} />
      </label>
      <label style={{ flex: 2 }}>
        Name
        <input name="name" defaultValue={r?.name} required placeholder="Finance" />
      </label>
      <label style={{ flex: 2 }}>
        Approver
        <select name="approver_id" defaultValue={r?.approver_id ?? ""} required>
          <option value="" disabled>
            Choose
          </option>
          {people.filter((p) => p.active || p.id === r?.approver_id).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.active ? "" : " (inactive)"}
            </option>
          ))}
        </select>
      </label>
      <label style={{ flex: 1 }}>
        Min. amount
        <input name="min_amount" defaultValue={r ? r.min_amount_cents / 100 : 0} />
      </label>
      <label style={{ flex: 1 }}>
        Category
        <select name="category" defaultValue={r?.category ?? ""}>
          <option value="">Any</option>
          {CATEGORIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label style={{ flexDirection: "row", display: "flex", gap: 6, alignItems: "center" }}>
        <input type="checkbox" name="active" defaultChecked={r ? r.active : true} style={{ width: "auto" }} /> Active
      </label>
      <button className="btn sm">{r ? "Save" : "Add rule"}</button>
    </form>
  );
}

export default async function Rules({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  await requireAdminUser();
  const { error } = await searchParams;
  const store = getStore();
  const people = store.listPeople();
  const rules = store.listRules();
  const jo = people.find((p) => p.manager_id && !p.is_admin) ?? people[0];
  let example = "";
  try {
    const chain = computeChain(people, rules, { requester_id: jo.id, amount_cents: 240_000, category: "Hardware" });
    example = chain
      .map((c) => `${people.find((p) => p.id === c.assignee_id)?.name} (${c.name}${c.status === "skipped" ? ", skipped" : ""})`)
      .join(" → ");
  } catch (e) {
    example = (e as Error).message;
  }
  return (
    <>
      <h1>Routing rules</h1>
      <Flash error={error} />
      <p className="muted">
        Every request goes to the requester&apos;s manager first. Then each active rule below is checked in order. Changes only
        affect requests submitted from now on.
      </p>
      <div className="card">
        {rules.map((r) => (
          <RuleForm key={r.id} r={r} people={people} />
        ))}
        <RuleForm people={people} />
      </div>
      <div className="preview" style={{ marginTop: 16 }}>
        <strong>Example:</strong> a {formatMoney(240_000)} Hardware request from {jo.name} goes to {example}.
      </div>
    </>
  );
}

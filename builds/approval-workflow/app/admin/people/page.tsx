import Flash from "@/components/Flash";
import { env, getStore, requireAdminUser } from "@/lib/server";
import { linkSlackAction, savePersonAction } from "@/app/actions";
import type { Person } from "@/lib/engine/types";

function PersonForm({ p, people }: { p?: Person; people: Person[] }) {
  return (
    <form action={savePersonAction} className="row-actions" style={{ alignItems: "end" }}>
      {p && <input type="hidden" name="id" value={p.id} />}
      <label style={{ flex: 2 }}>
        Name
        <input name="name" defaultValue={p?.name} required />
      </label>
      <label style={{ flex: 3 }}>
        Email
        <input name="email" type="email" defaultValue={p?.email} required />
      </label>
      <label style={{ flex: 2 }}>
        Manager
        <select name="manager_id" defaultValue={p?.manager_id ?? ""}>
          <option value="">None</option>
          {people
            .filter((x) => x.active && x.id !== p?.id)
            .map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
        </select>
      </label>
      <label style={{ flexDirection: "row", display: "flex", gap: 6, alignItems: "center" }}>
        <input type="checkbox" name="is_admin" defaultChecked={p?.is_admin} style={{ width: "auto" }} /> Admin
      </label>
      <label style={{ flexDirection: "row", display: "flex", gap: 6, alignItems: "center" }}>
        <input type="checkbox" name="active" defaultChecked={p ? p.active : true} style={{ width: "auto" }} /> Active
      </label>
      <button className="btn sm">{p ? "Save" : "Add person"}</button>
    </form>
  );
}

export default async function People({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  await requireAdminUser();
  const { error } = await searchParams;
  const store = getStore();
  const people = store.listPeople();
  const rules = store.listRules();
  return (
    <>
      <div className="row-actions" style={{ justifyContent: "space-between", marginBottom: 16 }}>
        <h1 style={{ margin: 0 }}>People</h1>
        <form action={linkSlackAction}>
          <button className="btn" disabled={!env.SLACK_BOT_TOKEN} title={env.SLACK_BOT_TOKEN ? "" : "Set SLACK_BOT_TOKEN first"}>
            Link Slack accounts by email
          </button>
        </form>
      </div>
      <Flash error={error} />
      {rules.some((r) => !people.find((p) => p.id === r.approver_id)?.active) && (
        <div className="error">A routing rule points to an inactive person. Update it in Rules.</div>
      )}
      <div className="card">
        {people.map((p) => (
          <div key={p.id} className="pad" style={{ borderBottom: "1px solid var(--line)", opacity: p.active ? 1 : 0.55 }}>
            <PersonForm p={p} people={people} />
            <div className="muted small" style={{ marginTop: 6 }}>
              Slack: {p.slack_user_id ? `linked (${p.slack_user_id})` : env.SLACK_BOT_TOKEN ? "not found" : "Slack not configured"}
              {p.out_of_office_until && new Date(p.out_of_office_until) > new Date() && (
                <> · Out of office until {p.out_of_office_until.slice(0, 10)}, delegate: {people.find((x) => x.id === p.delegate_id)?.name}</>
              )}
            </div>
          </div>
        ))}
        <div className="pad">
          <PersonForm people={people} />
        </div>
      </div>
    </>
  );
}

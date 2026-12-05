import Link from "next/link";
import StatusBadge from "@/components/StatusBadge";
import { formatMoney, STATUS_LABEL } from "@/lib/format";
import { getStore, requireUser } from "@/lib/server";
import { currentStepLabel } from "@/lib/views";
import { CATEGORIES, type RequestStatus } from "@/lib/engine/types";

type SP = { status?: string; category?: string; requester?: string; from?: string; to?: string };

export default async function AllRequests({ searchParams }: { searchParams: Promise<SP> }) {
  const me = await requireUser();
  const f = await searchParams;
  const store = getStore();
  const people = store.listPeople();
  const rows = store.listRequests().filter(
    (r) =>
      (!f.status || r.status === f.status) &&
      (!f.category || r.category === f.category) &&
      (!f.requester || r.requester_id === f.requester) &&
      (!f.from || r.created_at.slice(0, 10) >= f.from) &&
      (!f.to || r.created_at.slice(0, 10) <= f.to),
  );
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
  return (
    <>
      <div className="row-actions" style={{ justifyContent: "space-between", marginBottom: 16 }}>
        <h1 style={{ margin: 0 }}>All requests</h1>
        {me.is_admin && (
          <a className="btn" href={`/api/export${qs ? "?" + qs : ""}`}>
            Export CSV
          </a>
        )}
      </div>
      <form className="row-actions card pad" style={{ marginBottom: 16 }}>
        <select name="status" defaultValue={f.status ?? ""} style={{ width: "auto" }}>
          <option value="">Any status</option>
          {(Object.keys(STATUS_LABEL) as RequestStatus[]).map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
        <select name="category" defaultValue={f.category ?? ""} style={{ width: "auto" }}>
          <option value="">Any category</option>
          {CATEGORIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select name="requester" defaultValue={f.requester ?? ""} style={{ width: "auto" }}>
          <option value="">Anyone</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input type="date" name="from" defaultValue={f.from} style={{ width: "auto" }} />
        <input type="date" name="to" defaultValue={f.to} style={{ width: "auto" }} />
        <button className="btn">Filter</button>
      </form>
      <table className="list">
        <thead>
          <tr>
            <th>#</th>
            <th>Title</th>
            <th className="hide-sm">Requester</th>
            <th>Amount</th>
            <th>Status</th>
            <th className="hide-sm">Current step</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="muted num">#{r.number}</td>
              <td>
                <Link className="row" href={`/requests/${r.id}`}>
                  {r.title}
                </Link>
              </td>
              <td className="hide-sm">{people.find((p) => p.id === r.requester_id)?.name}</td>
              <td className="num">{formatMoney(r.amount_cents)}</td>
              <td>
                <StatusBadge status={r.status} />
              </td>
              <td className="muted small hide-sm">{currentStepLabel(store, r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

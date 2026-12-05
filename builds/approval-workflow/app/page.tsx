import Link from "next/link";
import Flash from "@/components/Flash";
import StatusBadge from "@/components/StatusBadge";
import { formatMoney } from "@/lib/format";
import { getStore, requireUser } from "@/lib/server";
import { currentStepLabel } from "@/lib/views";

export default async function MyRequests({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const me = await requireUser();
  const { error } = await searchParams;
  const store = getStore();
  const mine = store.listRequests().filter((r) => r.requester_id === me.id);
  return (
    <>
      <Flash error={error} />
      <div className="row-actions" style={{ justifyContent: "space-between", marginBottom: 16 }}>
        <h1 style={{ margin: 0 }}>My requests</h1>
        <Link href="/requests/new" className="btn primary">
          New request
        </Link>
      </div>
      {mine.length === 0 ? (
        <div className="card pad muted">No requests yet.</div>
      ) : (
        <table className="list">
          <thead>
            <tr>
              <th>#</th>
              <th>Title</th>
              <th>Amount</th>
              <th>Status</th>
              <th className="hide-sm">Current step</th>
            </tr>
          </thead>
          <tbody>
            {mine.map((r) => (
              <tr key={r.id}>
                <td className="muted num">#{r.number}</td>
                <td>
                  <Link className="row" href={`/requests/${r.id}`}>
                    {r.title}
                  </Link>
                </td>
                <td className="num">{formatMoney(r.amount_cents)}</td>
                <td>
                  <StatusBadge status={r.status} />
                </td>
                <td className="muted small hide-sm">{currentStepLabel(store, r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

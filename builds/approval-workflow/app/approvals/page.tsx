import Link from "next/link";
import Flash from "@/components/Flash";
import { age, formatMoney } from "@/lib/format";
import { getStore, requireUser } from "@/lib/server";
import { decideAction } from "@/app/actions";

export default async function Approvals({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const me = await requireUser();
  const { error } = await searchParams;
  const store = getStore();
  const mine = store
    .listActiveSteps()
    .filter((s) => s.assignee_id === me.id)
    .sort((a, b) => (a.activated_at ?? "").localeCompare(b.activated_at ?? ""));
  return (
    <>
      <h1>Waiting on you</h1>
      <Flash error={error} />
      {mine.length === 0 ? (
        <div className="card pad muted">Nothing is waiting on you.</div>
      ) : (
        <table className="list">
          <thead>
            <tr>
              <th>Request</th>
              <th>Amount</th>
              <th className="hide-sm">From</th>
              <th className="hide-sm">Step</th>
              <th>Waiting</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {mine.map((s) => {
              const r = store.getRequest(s.request_id)!;
              return (
                <tr key={s.id}>
                  <td>
                    <Link className="row" href={`/requests/${r.id}`}>
                      #{r.number} {r.title}
                    </Link>
                  </td>
                  <td className="num">{formatMoney(r.amount_cents)}</td>
                  <td className="hide-sm">{store.getPerson(r.requester_id)?.name}</td>
                  <td className="hide-sm">{s.name}</td>
                  <td className="muted">{age(s.activated_at, store.now())}</td>
                  <td>
                    <form action={decideAction} className="row-actions">
                      <input type="hidden" name="step_id" value={s.id} />
                      <input type="hidden" name="back" value="/approvals" />
                      <button className="btn sm primary" name="decision" value="approve">
                        Approve
                      </button>
                      <Link className="btn sm" href={`/requests/${r.id}`}>
                        Open
                      </Link>
                    </form>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}

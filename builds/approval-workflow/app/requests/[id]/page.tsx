import Link from "next/link";
import { notFound } from "next/navigation";
import Flash from "@/components/Flash";
import StatusBadge from "@/components/StatusBadge";
import { age, formatMoney, STEP_LABEL, when } from "@/lib/format";
import { getStore, requireUser } from "@/lib/server";
import type { Event, Step } from "@/lib/engine/types";
import { cancelAction, commentAction, decideAction, reassignAction, submitAction } from "@/app/actions";

const EVENT_LABEL: Record<Event["type"], string> = {
  created: "created the request",
  edited: "edited the request",
  submitted: "submitted for approval",
  step_activated: "step activated",
  approved: "approved",
  rejected: "rejected",
  changes_requested: "sent back for changes",
  resubmitted: "resubmitted",
  cancelled: "cancelled the request",
  commented: "commented",
  delegated: "delegated (out of office)",
  reminded: "reminder sent",
  escalated: "escalated",
  reassigned: "reassigned",
  skipped: "step skipped",
  completed: "request approved",
};

export default async function RequestDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const me = await requireUser();
  const { id } = await params;
  const { error } = await searchParams;
  const store = getStore();
  const r = store.getRequest(id);
  if (!r) notFound();
  const name = (pid: string | null) => (pid ? store.getPerson(pid)?.name ?? "Unknown" : "System");
  const steps = store.listSteps(r.id);
  const rounds = [...new Set(steps.map((s) => s.round))].sort((a, b) => b - a);
  const events = store.listEvents(r.id);
  const comments = events.filter((e) => e.comment && ["commented", "rejected", "changes_requested", "approved", "reassigned"].includes(e.type));
  const active = r.current_step_id ? store.getStep(r.current_step_id) : undefined;
  const isRequester = r.requester_id === me.id;
  const isAssignee = active?.status === "active" && active.assignee_id === me.id;
  const back = `/requests/${r.id}`;

  const stepLine = (s: Step) => {
    const extra: string[] = [];
    if (s.assignee_id !== s.original_assignee_id) {
      const reason = events.find((e) => e.step_id === s.id && ["delegated", "escalated", "reassigned"].includes(e.type));
      extra.push(`${reason?.type === "delegated" ? "delegated" : reason?.type === "escalated" ? "escalated" : "reassigned"} from ${name(s.original_assignee_id)}`);
    }
    if (s.skip_reason) extra.push(s.skip_reason);
    return extra.join(" · ");
  };

  return (
    <>
      <Flash error={error} />
      <div className="muted small" style={{ marginBottom: 6 }}>
        <Link href="/">← My requests</Link>
      </div>
      <div className="row-actions" style={{ marginBottom: 18 }}>
        <h1 style={{ margin: 0 }}>
          #{r.number} {r.title}
        </h1>
        <StatusBadge status={r.status} />
      </div>

      <div className="layout">
        <div>
          <div className="card pad">
            <dl className="kv">
              <dt>Amount</dt>
              <dd className="num" style={{ fontSize: 20, fontWeight: 600 }}>
                {formatMoney(r.amount_cents)}
              </dd>
              <dt>Requested by</dt>
              <dd>{name(r.requester_id)}</dd>
              <dt>Category</dt>
              <dd>{r.category}</dd>
              {r.vendor && (
                <>
                  <dt>Vendor</dt>
                  <dd>{r.vendor}</dd>
                </>
              )}
              {r.needed_by && (
                <>
                  <dt>Needed by</dt>
                  <dd>{r.needed_by}</dd>
                </>
              )}
              <dt>Justification</dt>
              <dd style={{ whiteSpace: "pre-wrap" }}>{r.justification}</dd>
              {r.link && (
                <>
                  <dt>Link</dt>
                  <dd>
                    <a href={r.link} target="_blank" rel="noreferrer noopener">
                      {r.link}
                    </a>
                  </dd>
                </>
              )}
            </dl>
          </div>

          {isAssignee && active && (
            <div className="card pad" style={{ marginTop: 16, borderColor: "#c9d6f5" }}>
              <strong>Your decision ({active.name} step)</strong>
              <form action={decideAction} className="stack" style={{ marginTop: 12 }}>
                <input type="hidden" name="step_id" value={active.id} />
                <input type="hidden" name="back" value={back} />
                <textarea name="comment" placeholder="Comment (required to reject or send back)" style={{ minHeight: 70 }} />
                <div className="row-actions">
                  <button className="btn primary" name="decision" value="approve">
                    Approve
                  </button>
                  <button className="btn" name="decision" value="send_back">
                    Send back
                  </button>
                  <button className="btn danger" name="decision" value="reject">
                    Reject
                  </button>
                </div>
              </form>
            </div>
          )}

          {isRequester && (
            <div className="row-actions" style={{ marginTop: 16 }}>
              {["draft", "changes_requested"].includes(r.status) && (
                <Link className="btn" href={`/requests/${r.id}/edit`}>
                  Edit
                </Link>
              )}
              {["draft", "changes_requested"].includes(r.status) && (
                <form action={submitAction}>
                  <input type="hidden" name="id" value={r.id} />
                  <button className="btn primary">{r.status === "draft" ? "Submit" : "Resubmit"}</button>
                </form>
              )}
              {["draft", "pending", "changes_requested"].includes(r.status) && (
                <form action={cancelAction}>
                  <input type="hidden" name="id" value={r.id} />
                  <button className="btn danger">Cancel request</button>
                </form>
              )}
            </div>
          )}

          <h2 id="comments">Comments</h2>
          <div className="card pad">
            {comments.length === 0 ? (
              <p className="muted small" style={{ marginTop: 0 }}>
                No comments yet.
              </p>
            ) : (
              <ul className="events">
                {comments.map((e) => (
                  <li key={e.id}>
                    <time>{when(e.created_at)}</time>
                    <div>
                      <strong>{name(e.actor_id)}</strong> <span className="muted">{e.type === "commented" ? "" : `(${EVENT_LABEL[e.type]})`}</span>
                      <div>{e.comment}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <form action={commentAction} className="row-actions" style={{ marginTop: 12 }}>
              <input type="hidden" name="id" value={r.id} />
              <input name="comment" placeholder="Add a comment" required style={{ flex: 1 }} />
              <button className="btn">Comment</button>
            </form>
          </div>

          <details style={{ marginTop: 24 }}>
            <summary>
              <strong>Audit log</strong> <span className="muted small">({events.length} events, append-only)</span>
            </summary>
            <ul className="events card pad" style={{ marginTop: 10 }}>
              {events.map((e) => (
                <li key={e.id}>
                  <time>{when(e.created_at)}</time>
                  <div>
                    <strong>{name(e.actor_id)}</strong> {EVENT_LABEL[e.type]}
                    {e.step_id && <span className="muted"> · {steps.find((s) => s.id === e.step_id)?.name} step</span>}
                    {e.comment && <span className="muted"> · “{e.comment}”</span>}
                    {e.type === "edited" && e.data && (
                      <span className="muted"> · changed {Object.keys((e.data as { changes: object }).changes).join(", ")}</span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </details>
        </div>

        <aside>
          <div className="card pad">
            <strong>Approval chain</strong>
            {rounds.length === 0 && <p className="muted small">Not submitted yet.</p>}
            {rounds.map((round, i) => (
              <div key={round} style={{ marginTop: 14, opacity: i === 0 ? 1 : 0.6 }}>
                {rounds.length > 1 && <div className="muted small" style={{ marginBottom: 8 }}>Round {round}{i > 0 ? " (previous)" : ""}</div>}
                <ul className="chain">
                  {steps
                    .filter((s) => s.round === round)
                    .map((s) => (
                      <li key={s.id}>
                        <span className={`dot ${s.status}`} />
                        <div>
                          <strong>{s.name}</strong> · {name(s.assignee_id)}
                        </div>
                        <div className="muted small">
                          {STEP_LABEL[s.status]}
                          {s.status === "active" && ` · ${age(s.activated_at, store.now())}`}
                          {s.decided_at && s.activated_at && ` · took ${age(s.activated_at, new Date(s.decided_at))}`}
                        </div>
                        {stepLine(s) && <div className="muted small">{stepLine(s)}</div>}
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </div>

          {me.is_admin && active?.status === "active" && (
            <form action={reassignAction} className="card pad stack" style={{ marginTop: 16 }}>
              <strong>Admin: reassign {active.name} step</strong>
              <input type="hidden" name="id" value={r.id} />
              <input type="hidden" name="step_id" value={active.id} />
              <select name="person_id" required defaultValue="">
                <option value="" disabled>
                  Choose a person
                </option>
                {store
                  .listPeople()
                  .filter((p) => p.active && p.id !== r.requester_id && p.id !== active.assignee_id)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
              <input name="comment" placeholder="Reason (required)" required />
              <button className="btn">Reassign</button>
            </form>
          )}
        </aside>
      </div>
    </>
  );
}

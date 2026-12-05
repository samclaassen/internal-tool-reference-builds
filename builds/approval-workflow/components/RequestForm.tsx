"use client";

import { useEffect, useState, useTransition } from "react";
import { previewChain } from "@/app/actions";
import { CATEGORIES, type Request } from "@/lib/engine/types";

type Preview = { name: string; person: string; skipped: boolean; note: string | null }[];

export default function RequestForm({
  action,
  request,
  submitLabel,
}: {
  action: (fd: FormData) => Promise<void>;
  request?: Request;
  submitLabel: string;
}) {
  const [amount, setAmount] = useState(request ? String(request.amount_cents / 100) : "");
  const [category, setCategory] = useState<string>(request?.category ?? "Hardware");
  const [preview, setPreview] = useState<Preview>([]);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [, start] = useTransition();

  // Section 9, screen 2: show the approval chain the rules will produce before submitting.
  useEffect(() => {
    const t = setTimeout(() => {
      start(async () => {
        const res = await previewChain({ amount, category });
        if (res.ok) {
          setPreview(res.steps);
          setPreviewError(null);
        } else setPreviewError(res.error);
      });
    }, 250);
    return () => clearTimeout(t);
  }, [amount, category]);

  return (
    <form action={action} className="stack card pad">
      {request && <input type="hidden" name="id" value={request.id} />}
      <label>
        Title
        <input name="title" required maxLength={120} defaultValue={request?.title} placeholder="New laptop" />
      </label>
      <div className="grid2">
        <label>
          Amount (USD)
          <input
            name="amount"
            required
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="2,400"
          />
        </label>
        <label>
          Category
          <select name="category" value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="grid2">
        <label>
          Vendor (optional)
          <input name="vendor" defaultValue={request?.vendor ?? ""} />
        </label>
        <label>
          Needed by (optional)
          <input type="date" name="needed_by" defaultValue={request?.needed_by ?? ""} />
        </label>
      </div>
      <label>
        Justification
        <textarea name="justification" required minLength={10} defaultValue={request?.justification} placeholder="Why is this needed, and why now?" />
      </label>
      <label>
        Link to quote or product page (optional)
        <input type="url" name="link" defaultValue={request?.link ?? ""} placeholder="https://" />
      </label>

      <div className="preview" aria-live="polite">
        <strong>This will go to: </strong>
        {previewError ? (
          <span className="muted">{previewError}</span>
        ) : preview.length === 0 ? (
          <span className="muted">enter an amount to see the approval chain</span>
        ) : (
          preview.map((s, i) => (
            <span key={i} style={s.skipped ? { textDecoration: "line-through", color: "var(--ink3)" } : undefined} title={s.note ?? ""}>
              {i > 0 && " → "}
              {s.person} ({s.name})
            </span>
          ))
        )}
      </div>

      <div className="row-actions">
        <button className="btn primary" name="intent" value="submit">
          {submitLabel}
        </button>
        <button className="btn" name="intent" value="save">
          Save draft
        </button>
      </div>
    </form>
  );
}

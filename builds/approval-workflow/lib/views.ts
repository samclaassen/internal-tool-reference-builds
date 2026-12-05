import type { Store } from "./engine/store";
import type { Request } from "./engine/types";
import { age } from "./format";

/** "Waiting on Ana · Finance · 2d" */
export function currentStepLabel(store: Store, r: Request): string {
  if (r.status !== "pending" || !r.current_step_id) return "";
  const s = store.getStep(r.current_step_id);
  if (!s) return "";
  const who = store.getPerson(s.assignee_id)?.name.split(" ")[0];
  return `Waiting on ${who} · ${s.name} · ${age(s.activated_at, store.now())}`;
}

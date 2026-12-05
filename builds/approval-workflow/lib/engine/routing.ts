// Routing algorithm: blueprint section 6. Pure and deterministic.
import { EngineError, type Category, type Person, type Rule } from "./types";

export type ChainStep = {
  position: number;
  name: string;
  assignee_id: string;
  /** Who the rules picked before segregation-of-duties reassignment. */
  original_assignee_id: string;
  status: "waiting" | "skipped";
  skip_reason: string | null;
  note: string | null;
};

type RoutingInput = { requester_id: string; amount_cents: number; category: Category };

const byName = (a: Person, b: Person) => a.name.localeCompare(b.name);

/** Admin fallback (section 6, step 1): an active admin who is not the requester, first by name. */
export function adminFallback(people: Person[], excludeIds: string[]): Person | undefined {
  return people.filter((p) => p.active && p.is_admin && !excludeIds.includes(p.id)).sort(byName)[0];
}

/** The requester's manager, or the admin fallback. Never the requester. */
export function managerOrFallback(people: Person[], personId: string, requesterId: string): Person | undefined {
  const person = people.find((p) => p.id === personId);
  const manager = person?.manager_id ? people.find((p) => p.id === person.manager_id && p.active) : undefined;
  if (manager && manager.id !== requesterId) return manager;
  return adminFallback(people, [requesterId, personId]);
}

export function computeChain(people: Person[], rules: Rule[], input: RoutingInput): ChainStep[] {
  const requester = people.find((p) => p.id === input.requester_id);
  if (!requester) throw new EngineError("not_found", "Requester not found.");

  const noApprover = () =>
    new EngineError("invalid", "No one can approve this request. Ask an admin to set your manager.");

  // 1. Manager step
  const manager = managerOrFallback(people, requester.id, requester.id);
  if (!manager) throw noApprover();
  const steps: ChainStep[] = [
    {
      position: 1,
      name: "Manager",
      assignee_id: manager.id,
      original_assignee_id: manager.id,
      status: "waiting",
      skip_reason: null,
      note: requester.manager_id === manager.id ? null : "Requester has no manager; routed to an admin",
    },
  ];

  // 2. Rule steps
  const active = rules.filter((r) => r.active).sort((a, b) => a.position - b.position);
  for (const rule of active) {
    if (input.amount_cents < rule.min_amount_cents) continue;
    if (rule.category && rule.category !== input.category) continue;
    steps.push({
      position: steps.length + 1,
      name: rule.name,
      assignee_id: rule.approver_id,
      original_assignee_id: rule.approver_id,
      status: "waiting",
      skip_reason: null,
      note: null,
    });
  }

  // 3. Segregation of duties, plus inactive approvers (R8)
  for (const step of steps) {
    const assignee = people.find((p) => p.id === step.assignee_id);
    if (step.assignee_id === requester.id) {
      const replacement = managerOrFallback(people, requester.id, requester.id);
      if (!replacement) throw noApprover();
      step.assignee_id = replacement.id;
      step.note = "Requester can't approve their own request; routed to their manager";
    } else if (!assignee || !assignee.active) {
      const replacement = managerOrFallback(people, step.assignee_id, requester.id);
      if (!replacement) throw noApprover();
      step.assignee_id = replacement.id;
      step.note = "Rule approver is inactive; routed to their manager";
    }
  }

  // 4. Duplicates: keep the earliest, skip later ones
  const seen = new Map<string, number>();
  for (const step of steps) {
    const first = seen.get(step.assignee_id);
    if (first !== undefined) {
      step.status = "skipped";
      step.skip_reason = `Same approver as step ${first}`;
    } else {
      seen.set(step.assignee_id, step.position);
    }
  }

  return steps;
}

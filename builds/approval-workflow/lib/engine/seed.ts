// Seed data: blueprint section 14.
import { createRequest, decide, submitRequest, cancelRequest } from "./actions";
import type { Store } from "./store";
import type { Person, Rule } from "./types";

export const P = {
  dana: "p_dana",
  ana: "p_ana",
  maya: "p_maya",
  sam: "p_sam",
  ben: "p_ben",
  jo: "p_jo",
  lee: "p_lee",
} as const;

const person = (id: string, name: string, email: string, manager_id: string | null, is_admin = false): Person => ({
  id,
  name,
  email,
  manager_id,
  is_admin,
  slack_user_id: null,
  out_of_office_until: null,
  delegate_id: null,
  active: true,
});

export const SEED_PEOPLE: Person[] = [
  person(P.dana, "Dana Ruiz", "dana@example.com", null, true),
  person(P.ana, "Ana Lima", "ana@example.com", P.dana, true),
  person(P.maya, "Maya Chen", "maya@example.com", P.dana),
  person(P.sam, "Sam Okafor", "sam@example.com", P.dana),
  person(P.ben, "Ben Cho", "ben@example.com", P.sam),
  person(P.jo, "Jo Park", "jo@example.com", P.maya),
  person(P.lee, "Lee Park", "lee@example.com", P.sam),
];

export const SEED_RULES: Rule[] = [
  { id: "r_it", name: "IT", approver_id: P.ben, min_amount_cents: 0, category: "Software", position: 1, active: true },
  { id: "r_fin", name: "Finance", approver_id: P.ana, min_amount_cents: 100_000, category: null, position: 2, active: true },
  { id: "r_exec", name: "Executive", approver_id: P.dana, min_amount_cents: 1_000_000, category: null, position: 3, active: true },
];

/** People and rules only. */
export function seedBase(store: Store) {
  SEED_PEOPLE.forEach((p) => store.savePerson(structuredClone(p)));
  SEED_RULES.forEach((r) => store.saveRule(structuredClone(r)));
}

/** People, rules, and one example request in each status (section 14). */
export function seedAll(store: Store) {
  seedBase(store);

  // draft
  createRequest(store, P.lee, {
    title: "Mechanical keyboard",
    category: "Hardware",
    amount_cents: 18_900,
    justification: "Current keyboard has failing keys and slows down daily work.",
  });

  // pending at Manager step
  const laptop = createRequest(store, P.jo, {
    title: "New laptop",
    category: "Hardware",
    amount_cents: 240_000,
    vendor: "Apple",
    justification: "For a new hire starting Nov 3. Current spare is 5 years old.",
    link: "https://www.apple.com/macbook-pro/",
  });
  submitRequest(store, P.jo, laptop.id);

  // pending at IT step
  const figma = createRequest(store, P.lee, {
    title: "Figma seat for prototyping",
    category: "Software",
    amount_cents: 18_000,
    vendor: "Figma",
    justification: "Need to review and comment on design prototypes directly.",
  });
  submitRequest(store, P.lee, figma.id);
  const figmaStep = store.listSteps(figma.id).find((s) => s.status === "active")!;
  decide(store, P.sam, figmaStep.id, "approve");

  // approved
  const monitor = createRequest(store, P.jo, {
    title: "External monitor",
    category: "Hardware",
    amount_cents: 42_000,
    vendor: "Dell",
    justification: "Second screen for design reviews and handoff work.",
  });
  submitRequest(store, P.jo, monitor.id);
  decide(store, P.maya, store.listSteps(monitor.id).find((s) => s.status === "active")!.id, "approve", "Go for it.");

  // changes requested
  const offsite = createRequest(store, P.maya, {
    title: "Design team offsite venue",
    category: "Travel",
    amount_cents: 480_000,
    justification: "Two-day offsite for the design team in March.",
  });
  submitRequest(store, P.maya, offsite.id);
  decide(store, P.dana, store.listSteps(offsite.id).find((s) => s.status === "active")!.id, "approve");
  decide(store, P.ana, store.listSteps(offsite.id).find((s) => s.status === "active")!.id, "send_back", "Please add two quotes so we can compare.");

  // rejected
  const course = createRequest(store, P.lee, {
    title: "Conference ticket",
    category: "Travel",
    amount_cents: 129_900,
    justification: "Attend a front-end conference in Berlin.",
  });
  submitRequest(store, P.lee, course.id);
  decide(store, P.sam, store.listSteps(course.id).find((s) => s.status === "active")!.id, "reject", "Travel budget is frozen until Q1.");

  // cancelled
  const chair = createRequest(store, P.jo, {
    title: "Desk chair",
    category: "Hardware",
    amount_cents: 65_000,
    justification: "Ergonomic chair recommended after back issues.",
  });
  submitRequest(store, P.jo, chair.id);
  cancelRequest(store, P.jo, chair.id);
}

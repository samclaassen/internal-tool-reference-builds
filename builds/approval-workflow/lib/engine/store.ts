import type { Event, Notification, Person, Request, Rule, Step } from "./types";

/**
 * Storage the engine runs on. Synchronous on purpose: SQLite (node:sqlite) is synchronous,
 * and the in-memory store used by tests and the browser demo is too.
 */
export interface Store {
  now(): Date;
  newId(): string;
  transaction<T>(fn: () => T): T;

  getPerson(id: string): Person | undefined;
  listPeople(): Person[];
  savePerson(p: Person): void;

  listRules(): Rule[];
  saveRule(r: Rule): void;

  getRequest(id: string): Request | undefined;
  listRequests(): Request[];
  saveRequest(r: Request): void;
  nextRequestNumber(): number;

  getStep(id: string): Step | undefined;
  listSteps(requestId: string): Step[];
  listActiveSteps(): Step[];
  saveStep(s: Step): void;

  /** Append-only (R5). There is deliberately no update or delete. */
  appendEvent(e: Event): void;
  listEvents(requestId: string): Event[];

  enqueueNotification(n: Notification): void;
  listUnsentNotifications(): Notification[];
  listNotifications(): Notification[];
  markNotification(id: string, sent_at: string | null, error: string | null): void;
}

export type MemoryData = {
  people: Person[];
  rules: Rule[];
  requests: Request[];
  steps: Step[];
  events: Event[];
  notifications: Notification[];
  seq: number;
};

export function emptyData(): MemoryData {
  return { people: [], rules: [], requests: [], steps: [], events: [], notifications: [], seq: 200 };
}

/** In-memory store. Used by tests and by the browser demo (serialised to localStorage). */
export class MemoryStore implements Store {
  private clock: () => Date;
  private idCounter = 0;
  constructor(
    public data: MemoryData = emptyData(),
    clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  setClock(fn: () => Date) {
    this.clock = fn;
  }
  now() {
    return this.clock();
  }
  newId() {
    this.idCounter++;
    const rand = Math.random().toString(36).slice(2, 10);
    return `${Date.now().toString(36)}${this.idCounter.toString(36)}${rand}`;
  }
  transaction<T>(fn: () => T): T {
    const snapshot = structuredClone(this.data);
    try {
      return fn();
    } catch (e) {
      this.data = snapshot;
      throw e;
    }
  }

  private upsert<T extends { id: string }>(list: T[], item: T) {
    const i = list.findIndex((x) => x.id === item.id);
    if (i === -1) list.push(structuredClone(item));
    else list[i] = structuredClone(item);
  }

  getPerson(id: string) {
    const p = this.data.people.find((x) => x.id === id);
    return p && structuredClone(p);
  }
  listPeople() {
    return structuredClone(this.data.people);
  }
  savePerson(p: Person) {
    this.upsert(this.data.people, p);
  }

  listRules() {
    return structuredClone(this.data.rules).sort((a, b) => a.position - b.position);
  }
  saveRule(r: Rule) {
    this.upsert(this.data.rules, r);
  }

  getRequest(id: string) {
    const r = this.data.requests.find((x) => x.id === id);
    return r && structuredClone(r);
  }
  listRequests() {
    return structuredClone(this.data.requests).sort((a, b) => b.number - a.number);
  }
  saveRequest(r: Request) {
    this.upsert(this.data.requests, r);
  }
  nextRequestNumber() {
    this.data.seq += 1;
    return this.data.seq;
  }

  getStep(id: string) {
    const s = this.data.steps.find((x) => x.id === id);
    return s && structuredClone(s);
  }
  listSteps(requestId: string) {
    return structuredClone(this.data.steps.filter((s) => s.request_id === requestId)).sort(
      (a, b) => a.round - b.round || a.position - b.position,
    );
  }
  listActiveSteps() {
    return structuredClone(this.data.steps.filter((s) => s.status === "active"));
  }
  saveStep(s: Step) {
    this.upsert(this.data.steps, s);
  }

  appendEvent(e: Event) {
    this.data.events.push(structuredClone(e));
  }
  listEvents(requestId: string) {
    return structuredClone(this.data.events.filter((e) => e.request_id === requestId));
  }

  enqueueNotification(n: Notification) {
    this.data.notifications.push(structuredClone(n));
  }
  listUnsentNotifications() {
    return structuredClone(this.data.notifications.filter((n) => !n.sent_at));
  }
  listNotifications() {
    return structuredClone(this.data.notifications);
  }
  markNotification(id: string, sent_at: string | null, error: string | null) {
    const n = this.data.notifications.find((x) => x.id === id);
    if (n) {
      n.sent_at = sent_at;
      n.error = error;
    }
  }
}

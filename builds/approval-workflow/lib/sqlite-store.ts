import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { Store } from "./engine/store";
import type { Event, Notification, Person, Request, Rule, Step } from "./engine/types";

const SCHEMA = `
create table if not exists people (
  id text primary key, name text not null, email text not null unique, manager_id text references people(id),
  is_admin integer not null default 0, slack_user_id text, out_of_office_until text, delegate_id text references people(id),
  active integer not null default 1
);
create table if not exists rules (
  id text primary key, name text not null, approver_id text not null references people(id),
  min_amount_cents integer not null default 0, category text, position integer not null, active integer not null default 1
);
create table if not exists requests (
  id text primary key, number integer not null unique, requester_id text not null references people(id),
  title text not null, category text not null, amount_cents integer not null check (amount_cents > 0),
  vendor text, justification text not null, needed_by text, link text, status text not null,
  current_step_id text, round integer not null default 0, created_at text not null, submitted_at text, decided_at text
);
create table if not exists steps (
  id text primary key, request_id text not null references requests(id), round integer not null, position integer not null,
  name text not null, assignee_id text not null references people(id), original_assignee_id text not null references people(id),
  status text not null, skip_reason text, activated_at text, decided_at text, last_reminded_at text, escalated_at text
);
create index if not exists steps_request on steps(request_id);
create index if not exists steps_status on steps(status);
create table if not exists events (
  id text primary key, request_id text not null references requests(id), step_id text, actor_id text,
  type text not null, comment text, data text, created_at text not null
);
create index if not exists events_request on events(request_id);
-- R5: the audit log is append-only, enforced by the database itself.
create trigger if not exists events_no_update before update on events begin select raise(abort, 'events are append-only'); end;
create trigger if not exists events_no_delete before delete on events begin select raise(abort, 'events are append-only'); end;
create table if not exists notifications (
  id text primary key, person_id text not null, channel text not null, kind text not null, request_id text not null,
  payload text not null, created_at text not null, sent_at text, error text
);
create table if not exists meta (key text primary key, value text);
insert or ignore into meta (key, value) values ('seq', '200');
`;

type Row = Record<string, unknown>;
const bool = (v: unknown) => v === 1 || v === true;

const toPerson = (r: Row): Person => ({
  id: r.id as string,
  name: r.name as string,
  email: r.email as string,
  manager_id: (r.manager_id as string) ?? null,
  is_admin: bool(r.is_admin),
  slack_user_id: (r.slack_user_id as string) ?? null,
  out_of_office_until: (r.out_of_office_until as string) ?? null,
  delegate_id: (r.delegate_id as string) ?? null,
  active: bool(r.active),
});
const toRule = (r: Row): Rule => ({
  id: r.id as string,
  name: r.name as string,
  approver_id: r.approver_id as string,
  min_amount_cents: Number(r.min_amount_cents),
  category: (r.category as Rule["category"]) ?? null,
  position: Number(r.position),
  active: bool(r.active),
});
const toRequest = (r: Row): Request => ({
  ...(r as unknown as Request),
  number: Number(r.number),
  amount_cents: Number(r.amount_cents),
  round: Number(r.round),
  vendor: (r.vendor as string) ?? null,
  needed_by: (r.needed_by as string) ?? null,
  link: (r.link as string) ?? null,
  current_step_id: (r.current_step_id as string) ?? null,
  submitted_at: (r.submitted_at as string) ?? null,
  decided_at: (r.decided_at as string) ?? null,
});
const toStep = (r: Row): Step => ({ ...(r as unknown as Step), round: Number(r.round), position: Number(r.position) });
const toEvent = (r: Row): Event => ({ ...(r as unknown as Event), data: r.data ? JSON.parse(r.data as string) : null });
const toNotification = (r: Row): Notification => ({ ...(r as unknown as Notification), payload: JSON.parse(r.payload as string) });

export class SqliteStore implements Store {
  db: DatabaseSync;
  private depth = 0;
  constructor(path: string, private clock: () => Date = () => new Date()) {
    this.db = new DatabaseSync(path);
    this.db.exec("pragma journal_mode = wal; pragma foreign_keys = on;");
    this.db.exec(SCHEMA);
  }
  setClock(fn: () => Date) {
    this.clock = fn;
  }
  now() {
    return this.clock();
  }
  newId() {
    return randomUUID();
  }
  transaction<T>(fn: () => T): T {
    // Nested calls join the outer transaction.
    if (this.depth > 0) return fn();
    this.depth++;
    this.db.exec("begin immediate");
    try {
      const out = fn();
      this.db.exec("commit");
      return out;
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    } finally {
      this.depth--;
    }
  }

  private all(sql: string, ...params: unknown[]) {
    return this.db.prepare(sql).all(...(params as never[])) as Row[];
  }
  private get(sql: string, ...params: unknown[]) {
    return this.db.prepare(sql).get(...(params as never[])) as Row | undefined;
  }
  private run(sql: string, ...params: unknown[]) {
    this.db.prepare(sql).run(...(params as never[]));
  }

  getPerson(id: string) {
    const r = this.get("select * from people where id = ?", id);
    return r && toPerson(r);
  }
  listPeople() {
    return this.all("select * from people order by name").map(toPerson);
  }
  savePerson(p: Person) {
    this.run(
      `insert into people (id,name,email,manager_id,is_admin,slack_user_id,out_of_office_until,delegate_id,active)
       values (?,?,?,?,?,?,?,?,?)
       on conflict(id) do update set name=excluded.name, email=excluded.email, manager_id=excluded.manager_id,
       is_admin=excluded.is_admin, slack_user_id=excluded.slack_user_id, out_of_office_until=excluded.out_of_office_until,
       delegate_id=excluded.delegate_id, active=excluded.active`,
      p.id, p.name, p.email, p.manager_id, p.is_admin ? 1 : 0, p.slack_user_id, p.out_of_office_until, p.delegate_id, p.active ? 1 : 0,
    );
  }

  listRules() {
    return this.all("select * from rules order by position").map(toRule);
  }
  saveRule(r: Rule) {
    this.run(
      `insert into rules (id,name,approver_id,min_amount_cents,category,position,active) values (?,?,?,?,?,?,?)
       on conflict(id) do update set name=excluded.name, approver_id=excluded.approver_id, min_amount_cents=excluded.min_amount_cents,
       category=excluded.category, position=excluded.position, active=excluded.active`,
      r.id, r.name, r.approver_id, r.min_amount_cents, r.category, r.position, r.active ? 1 : 0,
    );
  }

  getRequest(id: string) {
    const r = this.get("select * from requests where id = ?", id);
    return r && toRequest(r);
  }
  listRequests() {
    return this.all("select * from requests order by number desc").map(toRequest);
  }
  saveRequest(r: Request) {
    this.run(
      `insert into requests (id,number,requester_id,title,category,amount_cents,vendor,justification,needed_by,link,status,current_step_id,round,created_at,submitted_at,decided_at)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       on conflict(id) do update set title=excluded.title, category=excluded.category, amount_cents=excluded.amount_cents,
       vendor=excluded.vendor, justification=excluded.justification, needed_by=excluded.needed_by, link=excluded.link,
       status=excluded.status, current_step_id=excluded.current_step_id, round=excluded.round,
       submitted_at=excluded.submitted_at, decided_at=excluded.decided_at`,
      r.id, r.number, r.requester_id, r.title, r.category, r.amount_cents, r.vendor, r.justification, r.needed_by, r.link,
      r.status, r.current_step_id, r.round, r.created_at, r.submitted_at, r.decided_at,
    );
  }
  nextRequestNumber() {
    this.run("update meta set value = cast(value as integer) + 1 where key = 'seq'");
    return Number(this.get("select value from meta where key = 'seq'")!.value);
  }

  getStep(id: string) {
    const r = this.get("select * from steps where id = ?", id);
    return r && toStep(r);
  }
  listSteps(requestId: string) {
    return this.all("select * from steps where request_id = ? order by round, position", requestId).map(toStep);
  }
  listActiveSteps() {
    return this.all("select * from steps where status = 'active'").map(toStep);
  }
  saveStep(s: Step) {
    this.run(
      `insert into steps (id,request_id,round,position,name,assignee_id,original_assignee_id,status,skip_reason,activated_at,decided_at,last_reminded_at,escalated_at)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?)
       on conflict(id) do update set assignee_id=excluded.assignee_id, status=excluded.status, skip_reason=excluded.skip_reason,
       activated_at=excluded.activated_at, decided_at=excluded.decided_at, last_reminded_at=excluded.last_reminded_at, escalated_at=excluded.escalated_at`,
      s.id, s.request_id, s.round, s.position, s.name, s.assignee_id, s.original_assignee_id, s.status, s.skip_reason,
      s.activated_at, s.decided_at, s.last_reminded_at, s.escalated_at,
    );
  }

  appendEvent(e: Event) {
    this.run(
      "insert into events (id,request_id,step_id,actor_id,type,comment,data,created_at) values (?,?,?,?,?,?,?,?)",
      e.id, e.request_id, e.step_id, e.actor_id, e.type, e.comment, e.data ? JSON.stringify(e.data) : null, e.created_at,
    );
  }
  listEvents(requestId: string) {
    return this.all("select * from events where request_id = ? order by created_at, rowid", requestId).map(toEvent);
  }

  enqueueNotification(n: Notification) {
    this.run(
      "insert into notifications (id,person_id,channel,kind,request_id,payload,created_at,sent_at,error) values (?,?,?,?,?,?,?,?,?)",
      n.id, n.person_id, n.channel, n.kind, n.request_id, JSON.stringify(n.payload), n.created_at, n.sent_at, n.error,
    );
  }
  listUnsentNotifications() {
    return this.all("select * from notifications where sent_at is null order by created_at").map(toNotification);
  }
  listNotifications() {
    return this.all("select * from notifications order by created_at desc limit 200").map(toNotification);
  }
  markNotification(id: string, sent_at: string | null, error: string | null) {
    this.run("update notifications set sent_at = ?, error = ? where id = ?", sent_at, error, id);
  }
}

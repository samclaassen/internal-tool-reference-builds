// Domain rules shared by the kiosk, staff screens and jobs.
import { id, code, settings, logEvent } from './db.js';
import { now, localDate, addDaysToDate } from './time.js';

export class RuleError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const normEmail = (e) => (e || '').trim().toLowerCase();
export const normName = (n) => (n || '').trim().replace(/\s+/g, ' ');

// ---- outbox (section 10): write first, then send. No provider configured -> logged.
export function queueEmail(db, kind, to, subject, body) {
  const nid = id('ntf');
  db.prepare("INSERT INTO notification VALUES (?,?,?,?,?,?,'queued',NULL)").run(nid, now().toISOString(), kind, to, subject, body);
  try {
    if (process.env.EMAIL_PROVIDER_URL) throw new Error('Email provider not implemented in this build');
    db.prepare("UPDATE notification SET status = 'logged' WHERE id = ?").run(nid);
  } catch (e) {
    db.prepare("UPDATE notification SET status = 'failed', error = ? WHERE id = ?").run(String(e.message), nid);
  }
  return nid;
}
export function slack(db, text) {
  const url = settings(db).slack_webhook_url;
  if (!url) return;
  // Fire and forget: a failed notification never blocks the sign-in (R4).
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
    .then((r) => { if (!r.ok) throw new Error(`Slack returned ${r.status}`); logEvent(db, 'system', 'slack.sent', {}); })
    .catch((e) => logEvent(db, 'system', 'slack.failed', { error: String(e.message) }));
}

// ---- returning visitors (R8: exact email only; within retention, not anonymised)
export function lookupReturning(db, email) {
  const e = normEmail(email);
  if (!EMAIL_RE.test(e)) return null;
  const s = settings(db);
  const since = new Date(now().getTime() - s.retention_days * 86400000).toISOString();
  const v = db.prepare('SELECT visitor_name, company FROM visit WHERE visitor_email = ? AND anonymized_at IS NULL AND signed_in_at >= ? ORDER BY signed_in_at DESC LIMIT 1').get(e, since);
  return v ? { name: v.visitor_name, company: v.company || '' } : null;
}

// ---- R3: which document (if any) must this visitor sign for this type?
export function documentNeeded(db, visitTypeId, email) {
  const t = db.prepare('SELECT * FROM visit_type WHERE id = ? AND active = 1').get(visitTypeId);
  if (!t?.document_id) return null;
  const d = db.prepare('SELECT * FROM document WHERE id = ?').get(t.document_id);
  const dv = db.prepare('SELECT * FROM document_version WHERE document_id = ? AND version = ?').get(d.id, d.active_version);
  const e = normEmail(email);
  if (e) {
    const since = new Date(now().getTime() - d.re_sign_after_days * 86400000).toISOString();
    const signed = db.prepare('SELECT 1 FROM signature WHERE visitor_email = ? AND document_id = ? AND version = ? AND signed_at >= ?').get(e, d.id, d.active_version, since);
    if (signed) return null;
  }
  return { document_id: d.id, title: d.title, version: d.active_version, body: dv.body };
}

export function hostSubject(name, company) { return `${name}${company ? ` from ${company}` : ''} is here to see you`; }

// ---- R1-R4: create a visit from the kiosk.
export function createVisit(db, input, actor, extra = {}) {
  const s = settings(db);
  const name = normName(input.visitor_name);
  const email = normEmail(input.visitor_email);
  const type = db.prepare('SELECT * FROM visit_type WHERE id = ? AND active = 1').get(input.visit_type_id || '');
  const errors = [];
  if (name.length < 2 || name.length > 80) errors.push('Please enter your name (2 to 80 characters).');
  if (!type) errors.push('Please choose a visit type.');
  if (email && !EMAIL_RE.test(email)) errors.push('Please enter a valid email address or leave it empty.');
  let host = null;
  if (type?.requires_host) {
    host = db.prepare("SELECT * FROM person WHERE id = ? AND active = 1").get(input.host_id || '');
    if (!host) errors.push('Please choose who you are here to see.');
  }
  if (errors.length) throw new RuleError(errors.join(' '));
  const company = type.asks_company ? (input.company || '').trim().slice(0, 120) || null : null;

  const need = documentNeeded(db, type.id, email);
  let typed = null;
  if (need) {
    typed = normName(input.typed_name);
    if (!typed) throw new RuleError(`Please type your full name to sign the ${need.title}.`);
    if (typed.toLowerCase() !== name.toLowerCase()) throw new RuleError('Please type your full name exactly as you entered it.');
    if (Number(input.document_version) !== need.version) throw new RuleError('The document has changed. Please read the new version.', 409);
  }

  const t = now().toISOString();
  const vid = id('vis');
  db.exec('BEGIN');
  try {
    if (extra.beforeInsert) extra.beforeInsert(vid);
    // Signed in twice without signing out: sign the earlier visit out (method kiosk), matched by email.
    if (email) {
      for (const old of db.prepare('SELECT id FROM visit WHERE visitor_email = ? AND signed_out_at IS NULL').all(email)) {
        db.prepare("UPDATE visit SET signed_out_at = ?, sign_out_method = 'kiosk' WHERE id = ?").run(t, old.id);
        logEvent(db, actor, 'visit.signed_out', { visit_id: old.id, method: 'kiosk', reason: 'signed in again' });
      }
    }
    db.prepare(`INSERT INTO visit (id, visitor_name, visitor_email, company, visit_type_id, host_id, invite_id, signed_in_at, badge_code)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(vid, name, email || null, company, type.id, host?.id || null, extra.invite_id || null, t, code());
    if (need) db.prepare('INSERT INTO signature VALUES (?,?,?,?,?,?,?)').run(id('sig'), vid, email || null, need.document_id, need.version, typed, t);
    logEvent(db, actor, 'visit.signed_in', { visit_id: vid, visit_type: type.name, host_id: host?.id || null, invite_id: extra.invite_id || null, signed: need ? `${need.title} v${need.version}` : null });
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }

  // R4: notify once; never block the sign-in.
  const subject = hostSubject(name, company);
  try {
    const to = host ? host.email : s.reception_email;
    queueEmail(db, 'arrival', to, subject, `${subject}.\n\nVisit type: ${type.name}\nSigned in: ${t}\n\n${s.office_name}`);
    slack(db, `${subject}${host ? ` (host: ${host.name})` : ' (reception)'}`);
  } catch (e) { logEvent(db, 'system', 'notification.failed', { visit_id: vid, error: String(e.message) }); }

  return { visit_id: vid, first_name: name.split(' ')[0], host_name: host?.name || null, prints_badge: !!type.prints_badge };
}

export function todayLocal(db) { return localDate(now(), settings(db).time_zone); }
export { addDaysToDate };

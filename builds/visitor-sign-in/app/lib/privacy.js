// Phase 4: nightly retention (R7), delete-on-request, Evacuation list, CSV export (section 12).
import { settings, logEvent } from './db.js';
import { now, localDate, localTime, addDaysToDate, atLocal, dayLabel } from './time.js';
import { esc } from './html.js';
import { normEmail } from './core.js';
import { jobs } from './flows.js';

function anonymiseVisits(db, visitIds, at) {
  let sigs = 0;
  for (const vid of visitIds) {
    db.prepare("UPDATE visit SET visitor_name = 'Visitor', visitor_email = NULL, company = NULL, anonymized_at = ? WHERE id = ?").run(at, vid);
    sigs += db.prepare("UPDATE signature SET typed_name = NULL, visitor_email = NULL WHERE visit_id = ? AND (typed_name IS NOT NULL OR visitor_email IS NOT NULL)").run(vid).changes;
  }
  return sigs;
}

// Nightly: visits signed out more than retention_days ago are anonymised. Safe to run twice.
export function runRetention(db, actor = 'job') {
  const s = settings(db);
  const t = now();
  const cutoff = new Date(t.getTime() - s.retention_days * 86400000).toISOString();
  const at = t.toISOString();
  db.exec('BEGIN');
  try {
    const ids = db.prepare('SELECT id FROM visit WHERE anonymized_at IS NULL AND signed_out_at IS NOT NULL AND signed_out_at < ?').all(cutoff).map((r) => r.id);
    const signatures = anonymiseVisits(db, ids, at);
    const invites = db.prepare("UPDATE invite SET visitor_name = 'Visitor', visitor_email = '', company = NULL, anonymized_at = ? WHERE anonymized_at IS NULL AND expected_at < ?").run(at, cutoff).changes;
    const emails = db.prepare("UPDATE notification SET to_email = '(deleted)', subject = '(deleted after retention)', body = '' WHERE at < ? AND to_email <> '(deleted)'").run(cutoff).changes;
    if (ids.length || invites || emails) logEvent(db, actor, 'retention.anonymised', { visits: ids.length, signatures, invites, emails, cutoff });
    db.exec('COMMIT');
    return { visitsAnonymised: ids.length, signaturesCleared: signatures, invitesAnonymised: invites };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
jobs.retention = runRetention;

// Admin action on request: every visit, signature, invite and email of one visitor, by email.
export function deleteVisitorByEmail(db, email, actor) {
  const e = normEmail(email);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return null;
  const at = now().toISOString();
  db.exec('BEGIN');
  try {
    const ids = db.prepare('SELECT id FROM visit WHERE visitor_email = ?').all(e).map((r) => r.id);
    let signatures = anonymiseVisits(db, ids, at);
    signatures += db.prepare('UPDATE signature SET typed_name = NULL, visitor_email = NULL WHERE visitor_email = ?').run(e).changes;
    const invites = db.prepare("UPDATE invite SET visitor_name = 'Visitor', visitor_email = '', company = NULL, anonymized_at = ? WHERE visitor_email = ?").run(at, e).changes;
    const emails = db.prepare("UPDATE notification SET to_email = '(deleted)', subject = '(deleted on request)', body = '' WHERE to_email = ?").run(e).changes;
    // The event records what was done, not whose details they were.
    logEvent(db, actor, 'visitor.deleted_on_request', { visits: ids.length, signatures, invites, emails });
    db.exec('COMMIT');
    return { visits: ids.length, signatures, invites };
  } catch (err) { db.exec('ROLLBACK'); throw err; }
}

const csvCell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export function exportCsv(db, from, to) {
  const s = settings(db);
  const tz = s.time_zone;
  const rows = db.prepare(`SELECT v.*, t.name AS type_name, p.name AS host_name FROM visit v JOIN visit_type t ON t.id = v.visit_type_id LEFT JOIN person p ON p.id = v.host_id
    WHERE v.signed_in_at >= ? AND v.signed_in_at < ? ORDER BY v.signed_in_at`).all(atLocal(from, '00:00', tz).toISOString(), atLocal(addDaysToDate(to, 1), '00:00', tz).toISOString());
  const lines = [['date', 'signed in', 'signed out', 'method', 'visitor name', 'company', 'email', 'visit type', 'host', 'document and version signed'].join(',')];
  for (const v of rows) {
    const sigs = db.prepare('SELECT s.version, d.title FROM signature s JOIN document d ON d.id = s.document_id WHERE s.visit_id = ? ORDER BY s.signed_at').all(v.id);
    lines.push([localDate(v.signed_in_at, tz), localTime(v.signed_in_at, tz), v.signed_out_at ? localTime(v.signed_out_at, tz) : '', v.sign_out_method || '',
      v.visitor_name, v.company || '', v.visitor_email || '', v.type_name, v.host_name || '', sigs.map((x) => `${x.title} v${x.version}`).join('; ')].map(csvCell).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export function register({ route, db, readBody, send, layout, redirect, hm }) {
  route('GET', '/privacy', (req, res, ctx) => {
    const r = ctx.query.get('result');
    const body = `<h1>Delete a visitor's details</h1>${r ? `<div class="flash" data-testid="delete-result">${esc(r)}</div>` : ''}
    <div class="card"><p>On request, anonymise every visit of one visitor: their name becomes "Visitor", and their email, company and the names they typed to sign documents are cleared. Dates, visit types and hosts stay for counts. Signatures and events are kept.</p>
    <form method="post" action="/privacy" class="row" onsubmit="return confirm('Delete this visitor\\'s details? This cannot be undone.')"><label>Visitor email<br><input name="email" type="email" required data-testid="delete-email" size="32"></label><button class="danger" data-testid="delete-go">Delete their details</button></form></div>
    <div class="card"><p>Visits signed out more than ${settings(db).retention_days} days ago are anonymised every night.</p><form method="post" action="/jobs/retention"><button class="secondary" data-testid="run-retention">Run the nightly retention job now</button></form></div>`;
    send(res, 200, layout(ctx, 'Delete visitor details', body, '/privacy'));
  }, 'admin');
  route('POST', '/privacy', async (req, res, ctx) => {
    const b = await readBody(req);
    const r = deleteVisitorByEmail(db, b.email, ctx.actor);
    redirect(res, `/privacy?result=${encodeURIComponent(r ? `Deleted: ${r.visits} visits, ${r.signatures} signatures cleared, ${r.invites} invites.` : 'Enter a valid email address.')}`);
  }, 'admin');

  route('GET', '/evacuation', (req, res, ctx) => {
    const s = settings(db);
    const rows = db.prepare(`SELECT v.*, p.name AS host_name, t.name AS type_name FROM visit v JOIN visit_type t ON t.id = v.visit_type_id LEFT JOIN person p ON p.id = v.host_id
      WHERE v.signed_out_at IS NULL ORDER BY v.visitor_name`).all();
    const t = now();
    send(res, 200, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Evacuation list · ${esc(s.office_name)}</title><style>
      body{font:14px/1.45 system-ui,sans-serif;margin:24px;color:#111} h1{font-size:22px;margin:0} table{border-collapse:collapse;width:100%;margin-top:14px} th,td{border:1px solid #999;padding:8px 10px;text-align:left}
      th{background:#eee} .tick{width:70px} .bar{margin:12px 0} @page{size:A4;margin:14mm} @media print{.bar{display:none} body{margin:0}}</style></head><body>
      <h1>Evacuation list: ${esc(s.office_name)}</h1><p>${esc(s.address)} · Printed ${dayLabel(localDate(t, s.time_zone))} at ${localTime(t, s.time_zone)} · <strong data-testid="evac-count">${rows.length} ${rows.length === 1 ? 'visitor' : 'visitors'} on site</strong></p>
      <div class="bar"><button onclick="window.print()" data-testid="evac-print">Print</button> <a href="/">Back</a></div>
      <table data-testid="evacuation"><thead><tr><th>Visitor</th><th>Company</th><th>Visit type</th><th>Host</th><th>Signed in</th><th class="tick">Accounted for</th></tr></thead><tbody>
      ${rows.map((v) => `<tr data-testid="evac-row"><td>${esc(v.visitor_name)}</td><td>${esc(v.company || '')}</td><td>${esc(v.type_name)}</td><td>${esc(v.host_name || 'Reception')}</td><td>${hm(v.signed_in_at)}</td><td></td></tr>`).join('') || '<tr><td colspan="6">Nobody is signed in.</td></tr>'}
      </tbody></table></body></html>`);
  }, 'person');

  route('GET', '/log/export.csv', (req, res, ctx) => {
    const s = settings(db);
    const today = localDate(now(), s.time_zone);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.get('from') || '') ? ctx.query.get('from') : today;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.get('to') || '') ? ctx.query.get('to') : today;
    logEvent(db, ctx.actor, 'log.exported', { from, to });
    send(res, 200, exportCsv(db, from, to), 'text/csv; charset=utf-8', { 'content-disposition': `attachment; filename="visits-${from}-to-${to}.csv"` });
  }, 'admin');
}

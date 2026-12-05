'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const DB = require('./lib/db');
const D = require('./lib/dates');
const K = require('./lib/keydates');
const { esc, money, CSS } = require('./lib/html');
const JOB = require('./lib/job');
const N = require('./lib/notify');
const CM = require('./lib/commitments');

const PORT = Number(process.env.PORT || 4103);
const DEV = process.env.NODE_ENV !== 'production';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DOC_DIR = path.join(DATA_DIR, 'documents');
const MAX_DOC_BYTES = 25 * 1024 * 1024;
fs.mkdirSync(DOC_DIR, { recursive: true });

const db = DB.open(path.join(DATA_DIR, 'contracts.db'));

// ---------- time (section 11): every "now" goes through here ----------
function nowMs() { return Date.now() + db.prepare('SELECT offset_ms FROM dev_clock WHERE id = 1').get().offset_ms; }
function settings() {
  const s = db.prepare('SELECT * FROM settings WHERE id = 1').get();
  return { ...s, notice_reminder_days: JSON.parse(s.notice_reminder_days), expiry_reminder_days: JSON.parse(s.expiry_reminder_days) };
}
function today() { return D.dateInZone(nowMs(), settings().time_zone); }
function nowIso() { return new Date(nowMs()).toISOString(); }

if (!db.prepare('SELECT 1 FROM settings').get()) DB.seed(db, D.dateInZone(Date.now(), 'America/Chicago'));

// ---------- helpers ----------
function logEvent(actor, type, contractId, data) {
  db.prepare('INSERT INTO event (at, actor, type, contract_id, data) VALUES (?, ?, ?, ?, ?)').run(nowIso(), actor, type, contractId || null, JSON.stringify(data || {}));
}
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function currentUser(req) {
  const id = parseCookies(req).uid;
  if (!id) return null;
  const p = db.prepare('SELECT * FROM person WHERE id = ?').get(id);
  return p && p.active ? p : null;
}
const isAdmin = (u) => u && u.role === 'admin';
const canSee = (u, c) => !c.confidential || isAdmin(u) || c.owner_id === u.id;
const canEdit = (u, c) => isAdmin(u) || c.owner_id === u.id;

function readBody(req, limit = 1e6) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readForm(req) {
  const buf = await readBody(req);
  const ct = req.headers['content-type'] || '';
  if (ct.includes('application/json')) return JSON.parse(buf.toString() || '{}');
  return Object.fromEntries(new URLSearchParams(buf.toString()));
}
function send(res, status, body, type = 'text/html; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': type, ...extra });
  res.end(body);
}
function redirect(res, to, extra = {}) { res.writeHead(303, { Location: to, ...extra }); res.end(); }
function wantsJson(req) { return (req.headers.accept || '').includes('application/json') || (req.headers['content-type'] || '').includes('application/json'); }
function fail(req, res, status, message, user) {
  if (wantsJson(req)) return send(res, status, JSON.stringify({ error: message }), 'application/json');
  return send(res, status, page(user, 'Error', `<div class="err" data-testid="error">${esc(message)}</div><p><a href="javascript:history.back()">Back</a></p>`, req));
}

// ---------- layout ----------
function page(user, title, body, req, active = '') {
  const people = db.prepare('SELECT id, name, role FROM person WHERE active = 1 ORDER BY name').all();
  const s = settings();
  const nav = user ? [
    ['/', 'Dashboard', 'dash'], ['/contracts', 'Contracts', 'contracts'], ['/counterparties', 'Counterparties', 'cps'],
    ...(isAdmin(user) ? [['/people', 'People', 'people'], ['/settings', 'Settings', 'settings'], ['/outbox', 'Outbox', 'outbox']] : []),
  ].map(([h, l, k]) => `<a href="${h}" class="${k === active ? 'on' : ''}">${l}</a>`).join('') : '';
  const devbar = DEV ? `<div class="devbar" data-testid="devbar"><strong>Development</strong>
    <form method="post" action="/dev/sign-in-as"><label>Sign in as <select name="person_id" data-testid="sign-in-as" onchange="this.form.submit()">
      <option value="">—</option>${people.map((p) => `<option value="${p.id}" ${user && user.id === p.id ? 'selected' : ''}>${esc(p.name)} (${p.role})</option>`).join('')}</select></label></form>
    <span>Today: <strong data-testid="today">${esc(D.fmt(today()))}</strong></span>
    <form method="post" action="/dev/clock"><label>Move the clock forward to <input type="date" name="date" data-testid="clock-date" required></label><button class="secondary" data-testid="clock-move">Move</button></form>
    <form method="post" action="/jobs/daily"><button class="secondary" data-testid="run-job">Run daily job now</button></form>
    <form method="post" action="/dev/reset" onsubmit="return confirm('Reset all data to the seed?')"><button class="secondary" data-testid="reset">Reset to seed data</button></form>
  </div>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Contract Tracker</title><style>${CSS}</style></head>
<body><header class="top"><span class="brand">${esc(s.company_name)} · Contracts</span><nav>${nav}</nav><span class="me">${user ? `${esc(user.name)} · <a href="/sign-out" style="color:#cdd6e6">Sign out</a>` : ''}</span></header>${devbar}<main>${body}</main></body></html>`;
}

// ---------- contracts ----------
function contractRow(c) {
  const cp = db.prepare('SELECT * FROM counterparty WHERE id = ?').get(c.counterparty_id);
  const owner = db.prepare('SELECT * FROM person WHERE id = ?').get(c.owner_id);
  return { ...c, counterparty: cp, owner };
}
function visibleContracts(user) {
  return db.prepare('SELECT * FROM contract ORDER BY number').all().filter((c) => canSee(user, c)).map(contractRow);
}
function getContractByNumber(num) { return db.prepare('SELECT * FROM contract WHERE number = ?').get(num); }

// R9: search matches title, number, counterparty, type and tags.
function matchesSearch(c, q) {
  if (!q) return true;
  const hay = [c.title, c.number, c.counterparty.name, c.type, c.tags].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

function validateContract(f, existing) {
  const errors = [];
  const title = (f.title || '').trim();
  if (!title) errors.push('Title is required.');
  if (!f.counterparty_id || !db.prepare('SELECT 1 FROM counterparty WHERE id = ?').get(f.counterparty_id)) errors.push('Choose a counterparty.');
  if (!(f.type || '').trim()) errors.push('Type is required.');
  const owner = db.prepare('SELECT * FROM person WHERE id = ?').get(f.owner_id || '');
  if (!owner || !owner.active) errors.push('The owner must be an active person.');
  if (!D.isIsoDate(f.start_date)) errors.push('Start date is required.');
  const end = f.end_date ? f.end_date : null;
  if (end && !D.isIsoDate(end)) errors.push('End date is not a valid date.');
  if (end && D.isIsoDate(f.start_date) && !(end > f.start_date)) errors.push('The end date must be after the start date.');
  const autoRenew = ['1', 'on', 'true', true, 1].includes(f.auto_renew);
  const nd = f.notice_days === '' || f.notice_days === undefined ? 0 : Number(f.notice_days);
  if (!Number.isInteger(nd) || nd < 0 || nd > 365) errors.push('Notice days must be a whole number from 0 to 365.');
  let rtm = f.renewal_term_months === '' || f.renewal_term_months === undefined || f.renewal_term_months === null ? null : Number(f.renewal_term_months);
  if (autoRenew && rtm === null) errors.push('A renewal term (1 to 60 months) is required when auto-renew is on.');
  if (rtm !== null && (!Number.isInteger(rtm) || rtm < 1 || rtm > 60)) errors.push('The renewal term must be 1 to 60 months.');
  if (autoRenew && !end) errors.push('An auto-renewing contract needs an end date.');
  const value = f.annual_value === '' || f.annual_value === undefined ? 0 : Number(String(f.annual_value).replace(/[$,]/g, ''));
  if (!Number.isFinite(value) || value < 0) errors.push('Annual value must be zero or more.');
  if (errors.length) return { errors };
  return {
    errors,
    values: {
      title, counterparty_id: f.counterparty_id, type: f.type.trim(), owner_id: owner.id,
      confidential: ['1', 'on', 'true', true, 1].includes(f.confidential) ? 1 : 0,
      tags: (f.tags || '').split(',').map((t) => t.trim()).filter(Boolean).join(', '),
      annual_value_cents: Math.round(value * 100), start_date: f.start_date, end_date: end,
      auto_renew: autoRenew ? 1 : 0, renewal_term_months: autoRenew ? rtm : null, notice_days: nd,
    },
  };
}

function contractForm(user, c, errors, action) {
  const cps = db.prepare('SELECT * FROM counterparty ORDER BY name').all();
  const people = db.prepare('SELECT * FROM person WHERE active = 1 ORDER BY name').all();
  const v = c || { notice_days: 0, auto_renew: 0, confidential: 0 };
  const admin = isAdmin(user);
  return `${errors && errors.length ? `<div class="err" data-testid="form-error">${errors.map(esc).join('<br>')}</div>` : ''}
  <form class="grid card" method="post" action="${action}" data-testid="contract-form">
    <label>Title<input name="title" value="${esc(v.title)}" required></label>
    <label>Counterparty<select name="counterparty_id">${cps.map((cp) => `<option value="${cp.id}" ${cp.id === v.counterparty_id ? 'selected' : ''}>${esc(cp.name)}</option>`).join('')}</select></label>
    <label>Type<input name="type" list="types" value="${esc(v.type)}" required><datalist id="types">${['Customer agreement', 'Services', 'Lease', 'NDA', 'Insurance', 'Software'].map((t) => `<option value="${t}">`).join('')}</datalist></label>
    <label>Owner<select name="owner_id" ${admin ? '' : 'disabled'}>${people.map((p) => `<option value="${p.id}" ${p.id === v.owner_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
    <label>Annual value ($, 0 for no value)<input name="annual_value" inputmode="decimal" value="${v.annual_value_cents ? v.annual_value_cents / 100 : 0}"></label>
    <label>Tags (comma-separated)<input name="tags" value="${esc(v.tags)}"></label>
    <label>Start date<input type="date" name="start_date" value="${esc(v.start_date)}" required></label>
    <label>End date (empty for evergreen)<input type="date" name="end_date" value="${esc(v.end_date || '')}"></label>
    <label>Notice days (0–365)<input name="notice_days" type="number" min="0" max="365" value="${esc(v.notice_days)}"></label>
    <label>Renewal term (months, 1–60)<input name="renewal_term_months" type="number" value="${esc(v.renewal_term_months ?? '')}"></label>
    <label style="flex-direction:row;gap:8px;align-items:center"><input type="checkbox" name="auto_renew" value="1" ${v.auto_renew ? 'checked' : ''}> Auto-renews</label>
    <label style="flex-direction:row;gap:8px;align-items:center"><input type="checkbox" name="confidential" value="1" ${v.confidential ? 'checked' : ''} ${admin ? '' : 'disabled'}> Confidential (owner and admins only)</label>
    <div><button type="submit" data-testid="save-contract">Save contract</button></div>
  </form>`;
}

function keyDateHtml(c) {
  const kd = K.keyDate(c, today());
  const cls = kd.passed ? 'bad' : (kd.kind === 'notice' ? 'warn' : '');
  return `<span class="pill ${cls}" data-testid="key-date">${esc(kd.label)}</span>`;
}

function contractsPage(user, q) {
  let list = visibleContracts(user);
  list = list.filter((c) => matchesSearch(c, q.q)
    && (!q.type || c.type === q.type) && (!q.owner || c.owner_id === q.owner) && (!q.counterparty || c.counterparty_id === q.counterparty)
    && (!q.status || c.status === q.status) && (!q.tag || c.tags.toLowerCase().split(', ').includes(q.tag.toLowerCase()))
    && (!q.auto_renew || String(c.auto_renew) === q.auto_renew));
  const all = visibleContracts(user);
  const opt = (vals, cur) => vals.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const uniq = (a) => [...new Map(a.map((x) => [x[0], x])).values()];
  const tags = [...new Set(all.flatMap((c) => c.tags ? c.tags.split(', ') : []))];
  return `<h1>Contracts</h1>
  <form class="filters" method="get" action="/contracts" data-testid="filters">
    <label>Search<input name="q" value="${esc(q.q || '')}" placeholder="Title, number, counterparty, type, tag" data-testid="search" style="min-width:280px"></label>
    <label>Type<select name="type"><option value="">Any</option>${opt(uniq(all.map((c) => [c.type, c.type])), q.type)}</select></label>
    <label>Owner<select name="owner"><option value="">Any</option>${opt(uniq(all.map((c) => [c.owner_id, c.owner.name])), q.owner)}</select></label>
    <label>Counterparty<select name="counterparty"><option value="">Any</option>${opt(uniq(all.map((c) => [c.counterparty_id, c.counterparty.name])), q.counterparty)}</select></label>
    <label>Status<select name="status"><option value="">Any</option>${opt([['active', 'Active'], ['ending', 'Ending'], ['ended', 'Ended']], q.status)}</select></label>
    <label>Tag<select name="tag"><option value="">Any</option>${opt(tags.map((t) => [t, t]), q.tag)}</select></label>
    <label>Auto-renew<select name="auto_renew"><option value="">Any</option>${opt([['1', 'Yes'], ['0', 'No']], q.auto_renew)}</select></label>
    <button type="submit" data-testid="search-button">Search</button>
    <a href="/export.csv?${esc(new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString())}" data-testid="export" style="margin-left:auto">Export CSV</a>
    ${isAdmin(user) ? '<a href="/contracts/new">+ New contract</a>' : ''}
  </form>
  <table data-testid="contracts-table"><thead><tr><th>Number</th><th>Title</th><th class="hide-sm">Counterparty</th><th class="hide-sm">Type</th><th class="hide-sm">Owner</th><th>Key date</th><th class="num">Annual value</th><th class="hide-sm">Status</th></tr></thead><tbody>
  ${list.map((c) => `<tr data-testid="contract-row-${c.number}"><td>${c.number}</td><td><a href="/contracts/${c.number}">${esc(c.title)}</a>${c.confidential ? ' <span class="pill conf">Confidential</span>' : ''}${c.late_notice ? ' <span class="pill bad">Late notice</span>' : ''}</td>
    <td class="hide-sm">${esc(c.counterparty.name)}</td><td class="hide-sm">${esc(c.type)}</td><td class="hide-sm">${esc(c.owner.name)}</td><td>${keyDateHtml(c)}</td><td class="num">${money(c.annual_value_cents)}</td><td class="hide-sm">${esc(c.status)}</td></tr>`).join('')}
  ${list.length ? '' : '<tr><td colspan="8" class="muted" data-testid="no-results">No contracts match.</td></tr>'}
  </tbody></table><p class="muted" data-testid="result-count">${list.length} contract${list.length === 1 ? '' : 's'}</p>`;
}

function contractPage(user, c, flash) {
  c = contractRow(c);
  const kd = K.keyDate(c, today());
  const docs = db.prepare('SELECT * FROM document WHERE contract_id = ? ORDER BY uploaded_at').all(c.id);
  const terms = db.prepare('SELECT * FROM term WHERE contract_id = ? ORDER BY seq').all(c.id);
  const events = db.prepare('SELECT * FROM event WHERE contract_id = ? ORDER BY id DESC').all(c.id);
  const edit = canEdit(user, c);
  return `${flash ? `<div class="msg">${esc(flash)}</div>` : ''}
  <h1 data-testid="contract-title">${c.number} · ${esc(c.title)} ${c.confidential ? '<span class="pill conf">Confidential</span>' : ''} ${c.late_notice ? '<span class="pill bad" data-testid="late-notice">Late notice: check with the counterparty</span>' : ''}</h1>
  <div class="cols"><div>
  <div class="card"><div class="kv" data-testid="details">
    <div>Counterparty</div><div><a href="/counterparties/${c.counterparty_id}">${esc(c.counterparty.name)}</a> (${c.counterparty.kind})</div>
    <div>Type</div><div>${esc(c.type)}</div><div>Owner</div><div data-testid="owner">${esc(c.owner.name)}</div>
    <div>Annual value</div><div>${money(c.annual_value_cents)}</div><div>Tags</div><div>${esc(c.tags || '—')}</div>
    <div>Current term</div><div data-testid="current-term">${D.fmt(c.start_date)} to ${c.end_date ? D.fmt(c.end_date) : 'no end date (evergreen)'}</div>
    <div>Renewal</div><div>${c.auto_renew ? `Auto-renews for ${c.renewal_term_months} months; ${c.notice_days} days' notice` : (c.end_date ? "Doesn't renew" : `Evergreen; ${c.notice_days} days' notice`)}</div>
    <div>Key date</div><div data-testid="contract-key-date">${esc(kd.label)}${kd.date && kd.kind === 'notice' && D.isWeekend(kd.date) ? ` <span class="muted">(a ${D.weekday(kd.date)})</span>` : ''}</div>
    <div>Status</div><div data-testid="status">${esc(c.status)}</div>
  </div>${edit ? `<p><a href="/contracts/${c.number}/edit" data-testid="edit-link">Edit contract</a></p>` : ''}</div>
  <div class="card"><h2 style="margin-top:0">Documents</h2>
    <ul data-testid="documents">${docs.map((d) => `<li><a href="/documents/${d.id}">${esc(d.label)}</a> <span class="muted">${esc(d.filename)} · ${(d.size_bytes / 1024).toFixed(0)} KB · ${esc(d.uploaded_at.slice(0, 10))}</span></li>`).join('') || '<li class="muted">No documents yet.</li>'}</ul>
    ${edit ? `<form id="upload" data-testid="upload-form" onsubmit="return uploadDoc(event)"><input name="label" placeholder="Label, e.g. Original" required> <input type="file" name="file" accept="application/pdf"> <button>Upload PDF</button> <span id="upload-result" data-testid="upload-result"></span></form>
    <script>async function uploadDoc(e){e.preventDefault();const f=e.target;const file=f.file.files[0];const out=document.getElementById('upload-result');
      if(!file){out.textContent='Choose a PDF.';return false}
      const r=await fetch('/contracts/${c.number}/documents?label='+encodeURIComponent(f.label.value)+'&filename='+encodeURIComponent(file.name),{method:'POST',headers:{'Content-Type':file.type||'application/octet-stream'},body:file});
      const j=await r.json().catch(()=>({error:'Upload failed'}));if(r.ok){location.reload()}else{out.textContent=j.error;out.className='err'}return false}</script>` : ''}
  </div>
  <div class="card"><h2 style="margin-top:0">Event log</h2><ul data-testid="events">${events.map((e) => `<li><span class="muted">${esc(e.at.slice(0, 16).replace('T', ' '))}</span> ${esc(e.type)} · ${esc(e.actor)}</li>`).join('')}</ul></div>
  </div><div>
  ${decisionPanel(user, c)}
  ${remindersCard(c)}
  <div class="card"><h2 style="margin-top:0">Terms</h2><ul data-testid="terms">${terms.map((t) => `<li>${D.fmt(t.start_date)} to ${t.end_date ? D.fmt(t.end_date) : 'open'} <span class="muted">(${t.how.replace('_', ' ')})</span></li>`).join('')}</ul></div>
  </div></div>`;
}

function remindersCard(c) {
  const sent = db.prepare('SELECT * FROM reminder_sent WHERE contract_id = ? ORDER BY for_date, days_before DESC').all(c.id);
  const t = today();
  const isSent = (r) => sent.some((x) => x.kind === r.kind && x.days_before === r.days_before && x.for_date === r.for_date);
  const due = c.status === 'ended' ? [] : K.reminderSchedule(c, settings()).filter((r) => !isSent(r) && r.for_date >= t);
  return `<div class="card"><h2 style="margin-top:0">Reminders</h2><ul data-testid="reminders">
    ${sent.map((r) => `<li>${r.kind === 'notice' ? 'Notice' : 'Expiry'} reminder, ${r.days_before} days before ${D.fmt(r.for_date)}: <span class="pill ok">sent ${D.fmt(r.sent_on)}</span></li>`).join('')}
    ${due.map((r) => `<li>${r.kind === 'notice' ? 'Notice' : 'Expiry'} reminder, ${r.days_before} days before ${D.fmt(r.for_date)}: <span class="pill">due ${D.fmt(r.on)}</span>${r.cc_admins ? ' <span class="muted">(admins copied)</span>' : ''}</li>`).join('')}
    ${sent.length || due.length ? '' : '<li class="muted">None.</li>'}</ul></div>`;
}
function decisionPanel(user, c) {
  const label = { none: 'No decision yet', renew: 'Renew', renegotiate: 'Renegotiate', cancel: 'Cancel' }[c.decision];
  const final = ['renew', 'cancel'].includes(c.decision);
  const canAct = canEdit(user, c) && c.status !== 'ended' && !final;
  return `<div class="card" data-testid="decision-panel"><h2 style="margin-top:0">Decision</h2>
    <p data-testid="decision">${esc(label)}${c.decision_note ? ` <span class="muted">— ${esc(c.decision_note)}</span>` : ''}${c.notice_sent_on ? `<br><span class="muted">Notice sent ${D.fmt(c.notice_sent_on)}</span>` : ''}</p>
    ${c.late_notice ? '<p class="err">Late notice: check with the counterparty</p>' : ''}
    ${canAct ? `<form id="decide" data-testid="decision-form" onsubmit="return decide(event)" style="display:grid;gap:8px">
      <label><select name="decision" data-testid="decision-select">${c.auto_renew ? '<option value="renew">Renew</option>' : ''}<option value="renegotiate">Renegotiate</option><option value="cancel">Cancel</option></select></label>
      <label>Notice sent on (for cancel)<br><input type="date" name="notice_sent_on" data-testid="notice-sent-on" value="${today()}"></label>
      <label>Note<br><textarea name="note" rows="2" data-testid="decision-note" style="width:100%"></textarea></label>
      <button data-testid="record-decision">Record decision</button><span class="err" id="decide-err" style="display:none" data-testid="decision-error"></span></form>
      <script>async function decide(e,confirmLate){e&&e.preventDefault();const f=document.getElementById('decide');const body={decision:f.decision.value,notice_sent_on:f.notice_sent_on.value,note:f.note.value};if(confirmLate)body.confirm_late=1;
        const r=await fetch('/contracts/${c.number}/decision',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json();
        if(r.ok){location.href='/contracts/${c.number}?msg='+encodeURIComponent('Decision recorded');return false}
        if(j.needs_confirmation){if(confirm(j.error)){return decide(null,true)}return false}
        const el=document.getElementById('decide-err');el.textContent=j.error;el.style.display='block';return false}</script>` : ''}
    ${final && isAdmin(user) && c.status !== 'ended' ? `<form id="undo" onsubmit="return undo(event)"><input name="reason" placeholder="Reason" required data-testid="undo-reason"> <button class="secondary" data-testid="undo">Undo decision</button></form>
      <script>async function undo(e){e.preventDefault();const r=await fetch('/contracts/${c.number}/undo',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason:document.getElementById('undo').reason.value})});const j=await r.json();if(r.ok)location.reload();else alert(j.error);return false}</script>` : ''}
  </div>`;
}

// ---------- documents (R6) ----------
async function uploadDocument(req, res, user, c, url) {
  const label = (url.searchParams.get('label') || '').trim() || 'Document';
  const filename = (url.searchParams.get('filename') || 'document.pdf').replace(/[^\w.\- ]/g, '_');
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_DOC_BYTES) { req.resume(); return send(res, 413, JSON.stringify({ error: 'Files can be up to 25 MB.' }), 'application/json', { Connection: 'close' }); }
  let buf;
  try { buf = await readBody(req, MAX_DOC_BYTES); } catch (e) { return send(res, 413, JSON.stringify({ error: 'Files can be up to 25 MB.' }), 'application/json', { Connection: 'close' }); }
  const ct = (req.headers['content-type'] || '').split(';')[0].trim();
  if (ct !== 'application/pdf' || buf.subarray(0, 5).toString('latin1') !== '%PDF-' || !/\.pdf$/i.test(filename)) {
    return send(res, 415, JSON.stringify({ error: 'Only PDF files can be uploaded.' }), 'application/json');
  }
  const id = 'doc_' + crypto.randomBytes(8).toString('hex');
  const key = crypto.randomBytes(16).toString('hex') + '.pdf';
  fs.writeFileSync(path.join(DOC_DIR, key), buf);
  db.prepare('INSERT INTO document (id, contract_id, label, storage_key, filename, size_bytes, uploaded_at, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, c.id, label, key, filename, buf.length, nowIso(), user.id);
  logEvent(user.name, 'document.uploaded', c.id, { label, filename, size: buf.length });
  return send(res, 201, JSON.stringify({ id, label }), 'application/json');
}

// ---------- counterparties, people, settings ----------
function counterpartiesPage(user, flash) {
  const cps = db.prepare('SELECT * FROM counterparty ORDER BY name').all();
  const vis = visibleContracts(user);
  return `<h1>Counterparties</h1>${flash ? `<div class="err">${esc(flash)}</div>` : ''}
  <table data-testid="counterparties"><thead><tr><th>Name</th><th>Kind</th><th>Contact</th><th>Contracts</th></tr></thead><tbody>
  ${cps.map((cp) => `<tr data-testid="cp-${cp.id}"><td><a href="/counterparties/${cp.id}">${esc(cp.name)}</a></td><td>${cp.kind}</td><td>${esc(cp.contact_email)}</td><td>${vis.filter((c) => c.counterparty_id === cp.id).map((c) => `<a href="/contracts/${c.number}">${c.number} ${esc(c.title)}</a>`).join('<br>') || '<span class="muted">None you can see</span>'}</td></tr>`).join('')}
  </tbody></table>
  ${isAdmin(user) ? `<h2>Add a counterparty</h2><form class="filters card" method="post" action="/counterparties"><label>Name<input name="name" required></label><label>Kind<select name="kind">${['customer', 'supplier', 'landlord', 'insurer', 'other'].map((k) => `<option>${k}</option>`).join('')}</select></label><label>Contact email<input name="contact_email" type="email"></label><button>Add</button></form>` : ''}`;
}

function peoplePage(user, flash, isErr) {
  const people = db.prepare('SELECT * FROM person ORDER BY active DESC, name').all();
  const active = people.filter((p) => p.active);
  const owned = (id) => db.prepare("SELECT COUNT(*) n FROM contract WHERE owner_id = ? AND status IN ('active','ending')").get(id).n;
  return `<h1>People</h1>${flash ? `<div class="${isErr ? 'err' : 'msg'}" data-testid="${isErr ? 'error' : 'flash'}">${esc(flash)}</div>` : ''}
  <table data-testid="people"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Active contracts owned</th><th></th></tr></thead><tbody>
  ${people.map((p) => `<tr data-testid="person-${p.id}"><td>${esc(p.name)}</td><td>${esc(p.email)}</td><td>${p.role}</td><td>${p.active ? 'Active' : 'Inactive'}</td><td>${owned(p.id)}</td><td>
    ${p.active ? `<form method="post" action="/people/${p.id}/deactivate" style="display:inline"><button class="secondary" data-testid="deactivate-${p.id}">Deactivate</button></form>
    ${owned(p.id) ? `<form method="post" action="/people/${p.id}/reassign" style="display:inline"> <select name="to_id">${active.filter((o) => o.id !== p.id).map((o) => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}</select><button class="secondary">Reassign contracts</button></form>` : ''}` : `<form method="post" action="/people/${p.id}/activate" style="display:inline"><button class="secondary">Reactivate</button></form>`}</td></tr>`).join('')}
  </tbody></table>
  <h2>Add a person</h2><form class="filters card" method="post" action="/people"><label>Name<input name="name" required></label><label>Email<input name="email" type="email" required></label><label>Role<select name="role"><option>member</option><option>admin</option></select></label><button>Add</button></form>`;
}

function settingsPage(user, flash, isErr) {
  const s = settings();
  return `<h1>Settings</h1>${flash ? `<div class="${isErr ? 'err' : 'msg'}">${esc(flash)}</div>` : ''}
  <form class="grid card" method="post" action="/settings">
    <label>Company name<input name="company_name" value="${esc(s.company_name)}" required></label>
    <label>Time zone<input name="time_zone" value="${esc(s.time_zone)}" required></label>
    <label>Notice reminders (days before the notice deadline)<input name="notice_reminder_days" value="${s.notice_reminder_days.join(', ')}"></label>
    <label>Expiry reminders (days before the end date)<input name="expiry_reminder_days" value="${s.expiry_reminder_days.join(', ')}"></label>
    <div><button>Save settings</button></div></form>`;
}
function parseDayList(s) {
  const a = String(s || '').split(',').map((x) => Number(x.trim())).filter((x) => x !== 0 || true);
  if (!a.length || a.some((x) => !Number.isInteger(x) || x < 1 || x > 365)) return null;
  return [...new Set(a)].sort((x, y) => y - x);
}

function signInPage(msg) {
  return page(null, 'Sign in', `<div class="card" style="max-width:420px"><h1>Sign in</h1>${msg ? `<div class="err" data-testid="signin-error">${esc(msg)}</div>` : ''}
   <form method="post" action="/sign-in" class="filters"><label>Company email<input name="email" type="email" required data-testid="signin-email"></label><button>Sign in</button></form>
   <p class="muted">Production uses the platform's sign-in (or Google limited to your company domain). In development, use “Sign in as” above.</p></div>`);
}

// ---------- router ----------
const routes = [];
const on = (method, pattern, fn, opts = {}) => routes.push({ method, re: new RegExp('^' + pattern + '$'), fn, opts });

on('GET', '/sign-in', (req, res) => send(res, 200, signInPage()), { public: true });
on('POST', '/sign-in', async (req, res) => {
  const f = await readForm(req);
  const p = db.prepare('SELECT * FROM person WHERE email = ?').get(String(f.email || '').trim().toLowerCase());
  if (!p || !p.active) return send(res, 403, signInPage('Ask an admin to add you.'));
  // Stand-in for the platform's verified sign-in: development only.
  if (!DEV) return send(res, 403, signInPage('Use the company sign-in.'));
  return redirect(res, '/', { 'Set-Cookie': `uid=${p.id}; Path=/; HttpOnly; SameSite=Lax` });
}, { public: true });
on('GET', '/sign-out', (req, res) => redirect(res, '/sign-in', { 'Set-Cookie': 'uid=; Path=/; Max-Age=0' }), { public: true });

on('POST', '/dev/sign-in-as', async (req, res) => {
  const f = await readForm(req);
  const p = db.prepare('SELECT * FROM person WHERE id = ? AND active = 1').get(f.person_id || '');
  if (!p) return redirect(res, '/sign-in');
  const back = req.headers.referer && !/sign-in/.test(req.headers.referer) ? new URL(req.headers.referer).pathname : '/';
  return redirect(res, back, { 'Set-Cookie': `uid=${p.id}; Path=/; HttpOnly; SameSite=Lax` });
}, { public: true, dev: true });
on('POST', '/dev/clock', async (req, res) => {
  const f = await readForm(req);
  const target = f.date;
  if (!D.isIsoDate(target)) return send(res, 400, 'Pick a date');
  const t = today();
  if (target < t) return send(res, 400, page(null, 'Clock', '<div class="err">The clock only moves forward. Reset to go back.</div>'));
  const add = D.daysBetween(t, target) * 86400000;
  db.prepare('UPDATE dev_clock SET offset_ms = offset_ms + ? WHERE id = 1').run(add);
  return redirect(res, req.headers.referer ? new URL(req.headers.referer).pathname + new URL(req.headers.referer).search : '/');
}, { public: true, dev: true });
on('POST', '/dev/reset', (req, res) => {
  DB.seed(db, D.dateInZone(Date.now(), 'America/Chicago'));
  for (const f of fs.readdirSync(DOC_DIR)) fs.unlinkSync(path.join(DOC_DIR, f));
  return redirect(res, req.headers.referer ? new URL(req.headers.referer).pathname : '/');
}, { public: true, dev: true });

// ---------- Phase 3: dashboard and calendar ----------
function dashboardData(user) {
  const t = today(); const horizon = D.addDays(t, 90);
  const list = visibleContracts(user).filter((c) => c.status !== 'ended');
  const notices = list.map((c) => ({ c, d: K.noticeDeadline(c) })).filter((x) => x.d && x.d >= t && x.d <= horizon).sort((a, b) => (a.d < b.d ? -1 : 1));
  const expiring = list.filter((c) => c.end_date && (!c.auto_renew || c.decision === 'cancel') && c.end_date >= t && c.end_date <= horizon).sort((a, b) => (a.end_date < b.end_date ? -1 : 1));
  const waiting = notices.filter((x) => ['none', 'renegotiate'].includes(x.c.decision));
  const late = list.filter((c) => c.late_notice);
  const committed = CM.committedByType(list, t);
  return { t, notices, expiring, waiting, late, committed };
}
function dashboardPage(user) {
  const d = dashboardData(user);
  const link = (c) => `<a href="/contracts/${c.number}">${esc(c.title)}</a>`;
  const left = (iso) => { const n = D.daysBetween(d.t, iso); return n === 0 ? 'today' : `in ${n} day${n === 1 ? '' : 's'}`; };
  return `<h1>Dashboard</h1>
  <div class="cols"><div>
  <div class="card"><h2 style="margin-top:0">Notice deadlines in the next 90 days</h2><table data-testid="dash-notices"><tbody>
    ${d.notices.map(({ c, d: dl }) => `<tr data-testid="notice-${c.number}"><td>${link(c)}<br><span class="muted">${esc(c.counterparty.name)} · ${esc(c.owner.name)}</span></td><td>${D.fmt(dl)}${D.isWeekend(dl) ? ` <span class="muted">(${D.weekday(dl)})</span>` : ''}<br><span class="muted">${left(dl)}</span></td><td>${c.decision === 'none' ? '<span class="pill warn">No decision</span>' : `<span class="pill">${esc(c.decision)}</span>`}</td></tr>`).join('') || '<tr><td class="muted">None.</td></tr>'}
  </tbody></table></div>
  <div class="card"><h2 style="margin-top:0">Expiring in the next 90 days</h2><table data-testid="dash-expiring"><tbody>
    ${d.expiring.map((c) => `<tr data-testid="expiring-${c.number}"><td>${link(c)}<br><span class="muted">${esc(c.counterparty.name)} · ${esc(c.owner.name)}</span></td><td>${D.fmt(c.end_date)}<br><span class="muted">${left(c.end_date)}</span></td><td><span class="pill">${c.decision === 'cancel' ? 'cancelled' : "doesn't renew"}</span></td></tr>`).join('') || '<tr><td class="muted">None.</td></tr>'}
  </tbody></table></div>
  </div><div>
  <div class="card"><h2 style="margin-top:0">Decisions waiting</h2><ul data-testid="dash-waiting">${d.waiting.map(({ c, d: dl }) => `<li data-testid="waiting-${c.number}">${link(c)} <span class="muted">notice by ${D.fmtShort(dl)}</span></li>`).join('') || '<li class="muted">None.</li>'}</ul></div>
  <div class="card"><h2 style="margin-top:0">Late notices</h2><ul data-testid="dash-late">${d.late.map((c) => `<li>${link(c)} <span class="pill bad">Late notice</span></li>`).join('') || '<li class="muted">None.</li>'}</ul></div>
  <div class="card" data-testid="dash-committed"><h2 style="margin-top:0">Committed, next 12 months</h2><p class="muted">${D.fmt(d.committed.window.start)} to ${D.fmt(d.committed.window.end)}</p>
    <table><tbody>${d.committed.byType.map(([type, cents]) => `<tr data-testid="committed-${esc(type)}"><td>${esc(type)}</td><td class="num">${money(cents)}</td></tr>`).join('')}
    <tr><th>Total</th><th class="num" data-testid="committed-total">${money(d.committed.total)}</th></tr></tbody></table></div>
  <p class="muted">Your calendar feed: <a href="/calendar/${user.calendar_token}.ics" data-testid="calendar-link">/calendar/${esc(user.calendar_token)}.ics</a></p>
  </div></div>`;
}
// ---------- Phase 4: CSV export (section 12, R5) ----------
function csvCell(v) { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function filterContracts(user, q) {
  return visibleContracts(user).filter((c) => matchesSearch(c, q.q)
    && (!q.type || c.type === q.type) && (!q.owner || c.owner_id === q.owner) && (!q.counterparty || c.counterparty_id === q.counterparty)
    && (!q.status || c.status === q.status) && (!q.tag || c.tags.toLowerCase().split(', ').includes(q.tag.toLowerCase()))
    && (!q.auto_renew || String(c.auto_renew) === q.auto_renew));
}
on('GET', '/export.csv', (req, res, user, m, url) => {
  const list = filterContracts(user, Object.fromEntries(url.searchParams));
  const head = ['number', 'title', 'counterparty', 'type', 'owner', 'confidential', 'annual value', 'start', 'end', 'auto-renew', 'renewal term', 'notice days', 'notice deadline', 'decision', 'status'];
  const rows = list.map((c) => [c.number, c.title, c.counterparty.name, c.type, c.owner.name, c.confidential ? 'yes' : 'no', (c.annual_value_cents / 100).toFixed(2), c.start_date, c.end_date || '', c.auto_renew ? 'yes' : 'no', c.renewal_term_months ?? '', c.notice_days, K.noticeDeadline(c) || '', c.decision, c.status]);
  const csv = [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  logEvent(user.name, 'contracts.exported', null, { rows: list.length });
  return send(res, 200, csv, 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="contracts-${today()}.csv"` });
});
on('GET', '/', (req, res, user) => send(res, 200, page(user, 'Dashboard', dashboardPage(user), req, 'dash')));
on('GET', '/calendar/([\\w-]+)\\.ics', (req, res, user, m) => {
  const p = db.prepare('SELECT * FROM person WHERE calendar_token = ? AND active = 1').get(m[1]);
  if (!p) return send(res, 404, 'Not found', 'text/plain');
  const stamp = new Date(nowMs()).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const ics = (s) => String(s).replace(/[\\,;]/g, (x) => '\\' + x);
  const ev = [];
  for (const c of visibleContracts(p).filter((x) => x.status !== 'ended')) {
    const nd = K.noticeDeadline(c);
    if (nd) ev.push([`notice-${c.id}-${nd}`, nd, `Notice deadline: ${c.title}`, `Last day to give notice to ${c.counterparty.name}; otherwise it renews on ${D.fmt(D.addDays(c.end_date, 1))}.`]);
    if (c.end_date && (!c.auto_renew || c.decision === 'cancel')) ev.push([`end-${c.id}-${c.end_date}`, c.end_date, `Contract ends: ${c.title}`, `${c.title} with ${c.counterparty.name} ends.`]);
  }
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Contract Tracker//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:Contracts (${ics(p.name)})`];
  for (const [uid, date, summary, desc] of ev) {
    const d0 = date.replace(/-/g, ''); const d1 = D.addDays(date, 1).replace(/-/g, '');
    lines.push('BEGIN:VEVENT', `UID:${uid}@contract-tracker`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${d0}`, `DTEND;VALUE=DATE:${d1}`, `SUMMARY:${ics(summary)}`, `DESCRIPTION:${ics(desc)}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return send(res, 200, lines.join('\r\n') + '\r\n', 'text/calendar; charset=utf-8');
}, { public: true });

on('GET', '/contracts', (req, res, user, m, url) => send(res, 200, page(user, 'Contracts', contractsPage(user, Object.fromEntries(url.searchParams)), req, 'contracts')));
on('GET', '/contracts/new', (req, res, user) => {
  if (!isAdmin(user)) return fail(req, res, 403, 'Only admins can add contracts.', user);
  return send(res, 200, page(user, 'New contract', `<h1>New contract</h1>${contractForm(user, null, null, '/contracts')}`, req, 'contracts'));
});
on('POST', '/contracts', async (req, res, user) => {
  if (!isAdmin(user)) return fail(req, res, 403, 'Only admins can add contracts.', user);
  const f = await readForm(req);
  const { errors, values } = validateContract(f);
  if (errors.length) {
    if (wantsJson(req)) return send(res, 422, JSON.stringify({ errors }), 'application/json');
    return send(res, 422, page(user, 'New contract', `<h1>New contract</h1>${contractForm(user, f, errors, '/contracts')}`, req, 'contracts'));
  }
  const n = db.prepare("SELECT COUNT(*) n FROM contract").get().n + 1;
  let number = 'C-' + String(n).padStart(3, '0');
  while (getContractByNumber(number)) number = 'C-' + String(Number(number.slice(2)) + 1).padStart(3, '0');
  const id = 'ct_' + crypto.randomBytes(6).toString('hex');
  const v = values;
  db.prepare(`INSERT INTO contract (id, number, title, counterparty_id, type, owner_id, confidential, tags, annual_value_cents, start_date, end_date, auto_renew, renewal_term_months, notice_days)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, number, v.title, v.counterparty_id, v.type, v.owner_id, v.confidential, v.tags, v.annual_value_cents, v.start_date, v.end_date, v.auto_renew, v.renewal_term_months, v.notice_days);
  db.prepare("INSERT INTO term (contract_id, start_date, end_date, how) VALUES (?, ?, ?, 'signed')").run(id, v.start_date, v.end_date);
  logEvent(user.name, 'contract.created', id, { number, ...v });
  if (wantsJson(req)) return send(res, 201, JSON.stringify({ number }), 'application/json');
  return redirect(res, '/contracts/' + number);
});
on('GET', '/contracts/(C-\\d+)', (req, res, user, m, url) => {
  const c = getContractByNumber(m[1]);
  if (!c || !canSee(user, c)) return fail(req, res, 404, 'Contract not found.', user);
  if (wantsJson(req)) return send(res, 200, JSON.stringify(c), 'application/json');
  return send(res, 200, page(user, c.title, contractPage(user, c, url.searchParams.get('msg')), req, 'contracts'));
});
on('GET', '/contracts/(C-\\d+)/edit', (req, res, user, m) => {
  const c = getContractByNumber(m[1]);
  if (!c || !canSee(user, c)) return fail(req, res, 404, 'Contract not found.', user);
  if (!canEdit(user, c)) return fail(req, res, 403, 'Only the owner or an admin can edit this contract.', user);
  return send(res, 200, page(user, 'Edit ' + c.title, `<h1>Edit ${c.number} · ${esc(c.title)}</h1>${contractForm(user, c, null, '/contracts/' + c.number)}`, req, 'contracts'));
});
on('POST', '/contracts/(C-\\d+)', async (req, res, user, m) => {
  const c = getContractByNumber(m[1]);
  if (!c || !canSee(user, c)) return fail(req, res, 404, 'Contract not found.', user);
  if (!canEdit(user, c)) return fail(req, res, 403, 'Only the owner or an admin can edit this contract.', user);
  const f = await readForm(req);
  if (!isAdmin(user)) { f.owner_id = c.owner_id; f.confidential = c.confidential; } // owners can't reassign or change confidentiality
  const { errors, values } = validateContract(f, c);
  if (errors.length) {
    if (wantsJson(req)) return send(res, 422, JSON.stringify({ errors }), 'application/json');
    return send(res, 422, page(user, 'Edit', `<h1>Edit ${c.number} · ${esc(c.title)}</h1>${contractForm(user, { ...c, ...f }, errors, '/contracts/' + c.number)}`, req, 'contracts'));
  }
  const v = values;
  const changed = Object.keys(v).filter((k) => String(v[k] ?? '') !== String(c[k] ?? ''));
  db.prepare(`UPDATE contract SET title=?, counterparty_id=?, type=?, owner_id=?, confidential=?, tags=?, annual_value_cents=?, start_date=?, end_date=?, auto_renew=?, renewal_term_months=?, notice_days=? WHERE id=?`)
    .run(v.title, v.counterparty_id, v.type, v.owner_id, v.confidential, v.tags, v.annual_value_cents, v.start_date, v.end_date, v.auto_renew, v.renewal_term_months, v.notice_days, c.id);
  if (v.end_date && c.end_date && v.end_date > c.end_date) db.prepare("INSERT INTO term (contract_id, start_date, end_date, how) VALUES (?, ?, ?, 'extended')").run(c.id, D.addDays(c.end_date, 1), v.end_date);
  if (changed.length) logEvent(user.name, 'contract.updated', c.id, Object.fromEntries(changed.map((k) => [k, { from: c[k], to: v[k] }])));
  if (wantsJson(req)) return send(res, 200, JSON.stringify({ ok: true }), 'application/json');
  return redirect(res, '/contracts/' + c.number);
});
on('POST', '/contracts/(C-\\d+)/documents', async (req, res, user, m, url) => {
  const c = getContractByNumber(m[1]);
  if (!c || !canSee(user, c)) { req.resume(); return send(res, 404, JSON.stringify({ error: 'Contract not found.' }), 'application/json'); }
  if (!canEdit(user, c)) { req.resume(); return send(res, 403, JSON.stringify({ error: 'Only the owner or an admin can upload documents.' }), 'application/json'); }
  return uploadDocument(req, res, user, c, url);
});
on('GET', '/documents/(doc_[0-9a-f]+)', (req, res, user, m) => {
  const d = db.prepare('SELECT * FROM document WHERE id = ?').get(m[1]);
  const c = d && db.prepare('SELECT * FROM contract WHERE id = ?').get(d.contract_id);
  if (!d || !c || !canSee(user, c)) return fail(req, res, 404, 'Document not found.', user);
  res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${d.filename}"`, 'Cache-Control': 'private, no-store' });
  fs.createReadStream(path.join(DOC_DIR, d.storage_key)).pipe(res);
});

on('GET', '/counterparties', (req, res, user, m, url) => send(res, 200, page(user, 'Counterparties', counterpartiesPage(user, url.searchParams.get('err')), req, 'cps')));
on('GET', '/counterparties/(cp_[\\w]+)', (req, res, user, m) => {
  const cp = db.prepare('SELECT * FROM counterparty WHERE id = ?').get(m[1]);
  if (!cp) return fail(req, res, 404, 'Not found.', user);
  const list = visibleContracts(user).filter((c) => c.counterparty_id === cp.id);
  return send(res, 200, page(user, cp.name, `<h1>${esc(cp.name)}</h1><p class="muted">${cp.kind} · ${esc(cp.contact_email)}</p>
   <table><thead><tr><th>Number</th><th>Title</th><th>Key date</th><th class="num">Annual value</th><th>Status</th></tr></thead><tbody>${list.map((c) => `<tr><td>${c.number}</td><td><a href="/contracts/${c.number}">${esc(c.title)}</a></td><td>${keyDateHtml(c)}</td><td class="num">${money(c.annual_value_cents)}</td><td>${c.status}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No contracts you can see.</td></tr>'}</tbody></table>`, req, 'cps'));
});
on('POST', '/counterparties', async (req, res, user) => {
  if (!isAdmin(user)) return fail(req, res, 403, 'Only admins can add counterparties.', user);
  const f = await readForm(req);
  const name = String(f.name || '').trim();
  if (!name || !['customer', 'supplier', 'landlord', 'insurer', 'other'].includes(f.kind)) return redirect(res, '/counterparties?err=' + encodeURIComponent('Name and kind are required.'));
  if (db.prepare('SELECT 1 FROM counterparty WHERE lower(name) = lower(?)').get(name)) return redirect(res, '/counterparties?err=' + encodeURIComponent('A counterparty with that name already exists.'));
  const id = 'cp_' + crypto.randomBytes(5).toString('hex');
  db.prepare('INSERT INTO counterparty (id, name, kind, contact_email) VALUES (?, ?, ?, ?)').run(id, name, f.kind, String(f.contact_email || '').trim().toLowerCase());
  logEvent(user.name, 'counterparty.created', null, { id, name });
  return redirect(res, '/counterparties');
});

on('GET', '/people', (req, res, user, m, url) => {
  if (!isAdmin(user)) return fail(req, res, 403, 'Admins only.', user);
  return send(res, 200, page(user, 'People', peoplePage(user, url.searchParams.get('msg') || url.searchParams.get('err'), !!url.searchParams.get('err')), req, 'people'));
});
on('POST', '/people', async (req, res, user) => {
  if (!isAdmin(user)) return fail(req, res, 403, 'Admins only.', user);
  const f = await readForm(req);
  const email = String(f.email || '').trim().toLowerCase();
  if (!f.name || !/^[^@\s]+@[^@\s]+$/.test(email) || !['admin', 'member'].includes(f.role)) return redirect(res, '/people?err=' + encodeURIComponent('Name, email and role are required.'));
  if (db.prepare('SELECT 1 FROM person WHERE email = ?').get(email)) return redirect(res, '/people?err=' + encodeURIComponent('That email is already in use.'));
  const id = 'p_' + crypto.randomBytes(5).toString('hex');
  db.prepare('INSERT INTO person (id, name, email, role, active, calendar_token) VALUES (?, ?, ?, ?, 1, ?)').run(id, String(f.name).trim(), email, f.role, 'cal-' + crypto.randomBytes(12).toString('hex'));
  logEvent(user.name, 'person.added', null, { id, email, role: f.role });
  return redirect(res, '/people?msg=' + encodeURIComponent('Added ' + f.name));
});
on('POST', '/people/(p_\\w+)/deactivate', (req, res, user, m) => {
  if (!isAdmin(user)) return fail(req, res, 403, 'Admins only.', user);
  const p = db.prepare('SELECT * FROM person WHERE id = ?').get(m[1]);
  if (!p) return fail(req, res, 404, 'Not found.', user);
  const n = db.prepare("SELECT COUNT(*) n FROM contract WHERE owner_id = ? AND status IN ('active','ending')").get(p.id).n;
  if (n) {
    const msg = `${p.name} owns ${n} active contract${n === 1 ? '' : 's'}. Reassign them before deactivating.`;
    if (wantsJson(req)) return send(res, 409, JSON.stringify({ error: msg }), 'application/json');
    return send(res, 409, page(user, 'People', peoplePage(user, msg, true), req, 'people'));
  }
  if (p.role === 'admin' && db.prepare("SELECT COUNT(*) n FROM person WHERE role='admin' AND active=1").get().n <= 1) return fail(req, res, 409, 'The last active admin cannot be deactivated.', user);
  db.prepare('UPDATE person SET active = 0 WHERE id = ?').run(p.id);
  logEvent(user.name, 'person.deactivated', null, { id: p.id });
  return redirect(res, '/people?msg=' + encodeURIComponent('Deactivated ' + p.name));
});
on('POST', '/people/(p_\\w+)/activate', (req, res, user, m) => {
  if (!isAdmin(user)) return fail(req, res, 403, 'Admins only.', user);
  db.prepare('UPDATE person SET active = 1 WHERE id = ?').run(m[1]);
  logEvent(user.name, 'person.reactivated', null, { id: m[1] });
  return redirect(res, '/people');
});
on('POST', '/people/(p_\\w+)/reassign', async (req, res, user, m) => {
  if (!isAdmin(user)) return fail(req, res, 403, 'Admins only.', user);
  const f = await readForm(req);
  const to = db.prepare('SELECT * FROM person WHERE id = ? AND active = 1').get(f.to_id || '');
  if (!to) return redirect(res, '/people?err=' + encodeURIComponent('Choose an active person.'));
  const list = db.prepare("SELECT * FROM contract WHERE owner_id = ? AND status IN ('active','ending')").all(m[1]);
  for (const c of list) {
    db.prepare('UPDATE contract SET owner_id = ? WHERE id = ?').run(to.id, c.id);
    logEvent(user.name, 'contract.reassigned', c.id, { from: m[1], to: to.id });
  }
  return redirect(res, '/people?msg=' + encodeURIComponent(`Reassigned ${list.length} contract(s) to ${to.name}`));
});

on('GET', '/settings', (req, res, user, m, url) => {
  if (!isAdmin(user)) return fail(req, res, 403, 'Admins only.', user);
  return send(res, 200, page(user, 'Settings', settingsPage(user, url.searchParams.get('msg') || url.searchParams.get('err'), !!url.searchParams.get('err')), req, 'settings'));
});
on('POST', '/settings', async (req, res, user) => {
  if (!isAdmin(user)) return fail(req, res, 403, 'Admins only.', user);
  const f = await readForm(req);
  const nr = parseDayList(f.notice_reminder_days); const er = parseDayList(f.expiry_reminder_days);
  let tzOk = true; try { new Intl.DateTimeFormat('en-US', { timeZone: f.time_zone }); } catch { tzOk = false; }
  if (!nr || !er || !tzOk || !String(f.company_name || '').trim()) return redirect(res, '/settings?err=' + encodeURIComponent('Check the time zone and reminder days (1 to 365, comma-separated).'));
  db.prepare('UPDATE settings SET company_name=?, time_zone=?, notice_reminder_days=?, expiry_reminder_days=? WHERE id=1').run(String(f.company_name).trim(), f.time_zone, JSON.stringify(nr), JSON.stringify(er));
  logEvent(user.name, 'settings.updated', null, { time_zone: f.time_zone, notice_reminder_days: nr, expiry_reminder_days: er });
  return redirect(res, '/settings?msg=Saved');
});

// ---------- Phase 2: daily job, decisions, outbox ----------
function runJob(trigger) { return JOB.runDaily(db, { today: today(), nowIso: nowIso(), settings: settings(), trigger }); }
on('POST', '/jobs/daily', (req, res, user) => {
  if (!isAdmin(user) && !DEV) return fail(req, res, 403, 'Admins only.', user);
  const s = runJob('run now');
  if (wantsJson(req)) return send(res, 200, JSON.stringify(s), 'application/json');
  const msg = `Daily job ran for ${D.fmt(today())}: ${s.reminders.length} reminder(s), ${s.rolledOver.length} roll-over(s), ${s.ended.length} ended.`;
  const back = req.headers.referer ? new URL(req.headers.referer) : new URL('http://x/outbox');
  back.searchParams.set('msg', msg);
  return redirect(res, back.pathname + back.search);
});
// Scheduler: once a day at 08:00 company time (or the first minute after it while the server is up).
function schedulerTick() {
  try {
    const s = settings();
    if (D.hourInZone(nowMs(), s.time_zone) < 8) return;
    if (db.prepare("SELECT 1 FROM job_run WHERE run_date = ? AND trigger = 'schedule'").get(today())) return;
    runJob('schedule');
  } catch (e) { console.error('scheduler', e); }
}
if (require.main === module && process.env.SCHEDULER !== 'off') setInterval(schedulerTick, 60000).unref();

const DECISION_LABEL = { renew: 'Renew', renegotiate: 'Renegotiate', cancel: 'Cancel' };
on('POST', '/contracts/(C-\\d+)/decision', async (req, res, user, m) => {
  const c0 = getContractByNumber(m[1]);
  if (!c0 || !canSee(user, c0)) return fail(req, res, 404, 'Contract not found.', user);
  if (!canEdit(user, c0)) return fail(req, res, 403, 'Only the owner or an admin can record a decision.', user);
  const f = await readForm(req);
  const c = contractRow(c0);
  const t = today();
  const decision = f.decision;
  const note = String(f.note || '').trim();
  const err = (status, message, extra = {}) => send(res, status, JSON.stringify({ error: message, ...extra }), 'application/json');
  if (!DECISION_LABEL[decision]) return err(422, 'Choose renew, renegotiate or cancel.');
  if (c.status === 'ended') return err(409, 'This contract has ended.');
  if (['renew', 'cancel'].includes(c.decision)) return err(409, `${DECISION_LABEL[c.decision]} is already recorded. An admin can undo it before the end date.`);
  if (decision === 'renew' && !c.auto_renew) return err(422, "This contract doesn't auto-renew. Edit its end date to extend it.");
  if (decision === 'renegotiate' && !note) return err(422, 'Add a note about what you are renegotiating.');
  let late = 0;
  const deadline = K.noticeDeadline(c);
  if (decision === 'cancel') {
    if (!D.isIsoDate(f.notice_sent_on)) return err(422, 'Enter the date the notice was sent.');
    if (f.notice_sent_on > t) return err(422, "The notice date can't be in the future.");
    if (!note) return err(422, 'Add a note (for example, how the notice was sent).');
    if (deadline && f.notice_sent_on > deadline) {
      if (!['1', 'true', true, 1].includes(f.confirm_late)) {
        return err(409, `Notice sent on ${D.fmt(f.notice_sent_on)} is after the notice deadline (${D.fmt(deadline)}). Record it as late notice?`, { needs_confirmation: true });
      }
      late = 1;
    }
  }
  const status = decision === 'cancel' ? 'ending' : c.status;
  db.prepare('UPDATE contract SET decision = ?, decision_note = ?, notice_sent_on = ?, late_notice = ?, status = ? WHERE id = ?')
    .run(decision, note, decision === 'cancel' ? f.notice_sent_on : null, late, status, c.id);
  logEvent(user.name, 'decision.recorded', c.id, { decision, note, notice_sent_on: decision === 'cancel' ? f.notice_sent_on : null, late_notice: !!late });
  const admins = db.prepare("SELECT email FROM person WHERE role = 'admin' AND active = 1").all().map((p) => p.email);
  const subj = decision === 'cancel' ? `Cancel recorded: ${c.title} (notice sent ${D.fmtShort(f.notice_sent_on)})` : `${DECISION_LABEL[decision]} recorded: ${c.title}`;
  N.email(db, nowIso(), 'decision', admins, subj, `${user.name} recorded ${decision} on ${c.title} (${c.number}). Note: ${note || '—'}`);
  if (late) {
    N.email(db, nowIso(), 'late_notice', [c.owner.email, ...admins], `Late notice: ${c.title}; check with ${c.counterparty.name}`,
      `Notice to cancel ${c.title} (${c.number}) was sent on ${D.fmt(f.notice_sent_on)}, after the notice deadline of ${D.fmt(deadline)}. Check with ${c.counterparty.name} whether they accept it; otherwise the contract may renew on ${D.fmt(D.addDays(c.end_date, 1))}.`);
  }
  return send(res, 200, JSON.stringify({ ok: true, decision, status, late_notice: !!late }), 'application/json');
});
on('POST', '/contracts/(C-\\d+)/undo', async (req, res, user, m) => {
  const c = getContractByNumber(m[1]);
  if (!c || !canSee(user, c)) return fail(req, res, 404, 'Contract not found.', user);
  const err = (status, message) => send(res, status, JSON.stringify({ error: message }), 'application/json');
  if (!isAdmin(user)) return err(403, 'Only an admin can undo a decision.');
  const f = await readForm(req);
  const reason = String(f.reason || '').trim();
  if (c.decision === 'none') return err(409, 'There is no decision to undo.');
  if (c.status === 'ended' || (c.end_date && today() > c.end_date)) return err(409, 'A decision can only be undone before the end date.');
  if (!reason) return err(422, 'Give a reason for undoing the decision.');
  db.prepare("UPDATE contract SET decision = 'none', decision_note = '', notice_sent_on = NULL, late_notice = 0, status = 'active' WHERE id = ?").run(c.id);
  logEvent(user.name, 'decision.undone', c.id, { previous: c.decision, reason });
  return send(res, 200, JSON.stringify({ ok: true }), 'application/json');
});
on('GET', '/outbox', (req, res, user, m, url) => {
  if (!isAdmin(user)) return fail(req, res, 403, 'Admins only.', user);
  const rows = db.prepare('SELECT * FROM notification ORDER BY id DESC').all();
  const runs = db.prepare('SELECT * FROM job_run ORDER BY id DESC LIMIT 5').all();
  return send(res, 200, page(user, 'Outbox', `<h1>Outbox</h1>${url.searchParams.get('msg') ? `<div class="msg" data-testid="flash">${esc(url.searchParams.get('msg'))}</div>` : ''}
    <form method="post" action="/jobs/daily" style="margin-bottom:12px"><button data-testid="run-job-admin">Run daily job now</button> <span class="muted">Runs automatically every day at 08:00 (${esc(settings().time_zone)}). Last runs: ${runs.map((r) => `${D.fmtShort(r.run_date)} (${esc(r.trigger)})`).join(', ') || 'none'}</span></form>
    <table data-testid="outbox"><thead><tr><th>#</th><th>Created</th><th>To</th><th>Subject</th><th>Status</th></tr></thead><tbody>
    ${rows.map((n) => `<tr data-testid="mail-${n.id}"><td>${n.id}</td><td class="muted">${esc(n.created_at.slice(0, 16).replace('T', ' '))}</td><td>${esc(n.to_email)}</td><td title="${esc(n.body)}">${esc(n.subject)}</td><td><span class="pill">${n.status}</span>${n.error ? ` <span class="muted">${esc(n.error)}</span>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No emails yet.</td></tr>'}
    </tbody></table>`, req, 'outbox'));
});

const helpers = { page, send, redirect, fail, readForm, wantsJson, logEvent, nowMs, nowIso, today, settings, isAdmin, canSee, canEdit, visibleContracts, contractRow, getContractByNumber, keyDateHtml, esc, money };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.re);
      if (!m) continue;
      if (r.opts.dev && !DEV) return send(res, 404, 'Not found');
      const user = currentUser(req);
      if (!r.opts.public && !user) {
        if (req.method === 'GET' && !wantsJson(req)) return redirect(res, '/sign-in');
        return send(res, 401, JSON.stringify({ error: 'Sign in first.' }), 'application/json');
      }
      return await r.fn(req, res, user, m, url);
    }
    return send(res, 404, page(currentUser(req), 'Not found', '<div class="err">Not found.</div>', req));
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, err.status || 500, JSON.stringify({ error: err.message }), 'application/json');
  }
});
if (require.main === module) server.listen(PORT, () => console.log(`Contract Tracker on http://localhost:${PORT} (today ${today()})`));
module.exports = { server, db, helpers };

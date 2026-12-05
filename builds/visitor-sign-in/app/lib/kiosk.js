// Kiosk (section 6, section 9 screen 1), kiosk API (R8) and badge print view (screen 6).
import QRCode from 'qrcode';
import { settings, logEvent } from './db.js';
import { now, localDate, dayLabel } from './time.js';
import { esc, md } from './html.js';
import { createVisit, documentNeeded, lookupReturning, RuleError } from './core.js';

export const kioskHooks = { welcomeButtons: [], screens: '', script: '', api: [] };

const KIOSK_CSS = `
*{box-sizing:border-box} body{margin:0;font:22px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;background:#eef2f6;color:#14202e;min-height:100vh}
.wrap{max-width:900px;margin:0 auto;padding:36px 28px} h1{font-size:40px;margin:10px 0 24px} h2{font-size:30px;margin:0 0 18px}
.office{font-size:18px;color:#4a5a6c;letter-spacing:.02em} .big{display:block;width:100%;font-size:28px;padding:26px;border-radius:14px;border:0;margin:0 0 16px;cursor:pointer;background:#16324f;color:#fff;text-align:left}
.big.alt{background:#fff;color:#16324f;border:2px solid #16324f} .choices{display:grid;grid-template-columns:1fr 1fr;gap:16px} .choices .big{margin:0}
label{display:block;font-size:18px;font-weight:600;margin:18px 0 6px} input{width:100%;font-size:26px;padding:16px;border-radius:10px;border:2px solid #b8c4d2}
.nav{display:flex;gap:14px;margin-top:26px} .nav button{flex:1;font-size:24px;padding:20px;border-radius:12px;border:0;background:#16324f;color:#fff;cursor:pointer} .nav button.back{background:#d5dde6;color:#14202e;flex:0 0 200px}
.doc{background:#fff;border:2px solid #d8d0b0;border-radius:12px;padding:6px 24px;max-height:380px;overflow:auto;font-size:19px}
.hosts button{font-size:22px;padding:14px 18px;margin:8px 8px 0 0;border-radius:10px;border:2px solid #16324f;background:#fff;color:#16324f;cursor:pointer} .hosts button.on{background:#16324f;color:#fff}
.err{background:#fdecea;border:2px solid #f1aaa4;border-radius:10px;padding:12px 16px;margin:14px 0;font-size:20px} .offline{position:fixed;left:0;right:0;top:0;background:#b3261e;color:#fff;padding:16px;text-align:center;font-size:22px}
.privacy{background:#fff;border-radius:12px;padding:16px 22px;font-size:19px} .done{text-align:center;padding-top:60px} .done h1{font-size:46px}
.muted{color:#5b6877;font-size:17px} .match button{font-size:22px} [hidden]{display:none!important} iframe.badge{width:1px;height:1px;border:0;position:absolute;left:-10px}
@media (max-width:600px){.wrap{padding:20px 16px} h1{font-size:30px} .choices{grid-template-columns:1fr} .big{font-size:22px;padding:18px}}
`;

function kioskPage(db) {
  const s = settings(db);
  const types = db.prepare('SELECT id, name, requires_host, asks_company, prints_badge FROM visit_type WHERE active = 1 ORDER BY rowid').all();
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kiosk · ${esc(s.office_name)}</title><style>${KIOSK_CSS}</style></head><body>
<div class="offline" id="offline" hidden data-testid="offline">Please wait or ask for help. <button onclick="K.retry()">Try again</button></div>
<div class="wrap">
 <section id="s-welcome" data-testid="kiosk-welcome"><div class="office">${esc(s.office_name)}</div><h1>Welcome</h1>
  <button class="big" data-testid="k-sign-in" onclick="K.start()">Sign in</button>
  ${kioskHooks.welcomeButtons.join('')}
 </section>
 <section id="s-type" hidden><h2>What brings you here today?</h2><div class="choices">
  ${types.map((t) => `<button class="big alt" data-type="${t.id}" onclick="K.pickType('${t.id}')">${esc(t.name)}</button>`).join('')}</div>
  <div class="nav"><button class="back" onclick="K.home()">Back</button></div></section>
 <section id="s-details" hidden><h2>Your details</h2>
  <label for="k-email">Email <span class="muted" id="email-opt">(optional)</span></label><input id="k-email" type="email" autocomplete="off" onchange="K.lookup()" data-testid="k-email">
  <label for="k-name">Full name</label><input id="k-name" autocomplete="off" data-testid="k-name">
  <div id="company-wrap"><label for="k-company">Company</label><input id="k-company" autocomplete="off" data-testid="k-company"></div>
  <div id="host-wrap"><label for="k-host">Who are you here to see?</label><input id="k-host" autocomplete="off" placeholder="Start typing a name" oninput="K.hosts()" data-testid="k-host">
   <div class="hosts" id="host-list" data-testid="k-host-list"></div></div>
  <div class="err" id="details-err" hidden data-testid="k-error"></div>
  <div class="nav"><button class="back" onclick="K.show('type')">Back</button><button onclick="K.details()" data-testid="k-next">Next</button></div></section>
 <section id="s-doc" hidden><h2 id="doc-title" data-testid="k-doc-title"></h2><div class="doc" id="doc-body" data-testid="k-doc-body"></div>
  <label for="k-typed">Type your full name to sign</label><input id="k-typed" autocomplete="off" data-testid="k-typed">
  <div class="err" id="doc-err" hidden></div>
  <div class="nav"><button class="back" onclick="K.show('details')">Back</button><button onclick="K.sign()" data-testid="k-sign">Sign</button></div></section>
 <section id="s-privacy" hidden><h2>Before you sign in</h2><div class="privacy" data-testid="k-privacy">${esc(s.privacy_notice)}</div>
  <div class="err" id="privacy-err" hidden data-testid="k-submit-error"></div>
  <div class="nav"><button class="back" onclick="K.back()">Back</button><button onclick="K.submit()" data-testid="k-submit">Sign in</button></div></section>
 <section id="s-done" hidden class="done"><h1 id="done-title" data-testid="k-done-title"></h1><p id="done-msg" data-testid="k-done"></p><p id="badge-msg" data-testid="k-badge-msg"></p><div id="badge-frame"></div>
  <div class="nav"><button onclick="K.home()">Done</button></div></section>
 ${kioskHooks.screens}
</div>
<script>
const TYPES = ${JSON.stringify(types)};
const K = {
  st: {}, idle: null, pending: null,
  show(name) { document.querySelectorAll('section').forEach((s) => s.hidden = s.id !== 's-' + name); this.st.screen = name; this.touch(); },
  touch() { clearTimeout(this.idle); if (this.st.screen && this.st.screen !== 'welcome') this.idle = setTimeout(() => K.home(), 30000); },
  home() { this.st = {}; document.querySelectorAll('input').forEach((i) => i.value = ''); document.querySelectorAll('.err').forEach((e) => e.hidden = true); document.getElementById('badge-frame').innerHTML = ''; this.show('welcome'); },
  start() { this.st = { screen: 'type' }; this.show('type'); },
  pickType(id) {
    const t = TYPES.find((x) => x.id === id); this.st.type = t;
    document.getElementById('company-wrap').hidden = !t.asks_company;
    document.getElementById('host-wrap').hidden = !t.requires_host;
    document.getElementById('email-opt').textContent = this.st.invite ? '' : '(optional)';
    this.show('details');
  },
  async api(path, body) {
    // Never lose a half-completed sign-in silently: keep state, show the banner, let them retry.
    try {
      const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      document.getElementById('offline').hidden = true;
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, status: r.status, data };
    } catch (e) {
      this.pending = [path, body]; document.getElementById('offline').hidden = false; return { ok: false, offline: true, data: {} };
    }
  },
  retry() { document.getElementById('offline').hidden = true; if (this.st.screen === 'privacy') this.submit(); },
  async lookup() {
    const email = document.getElementById('k-email').value.trim();
    if (!email || this.st.invite) return;
    const r = await this.api('/api/kiosk/returning?email=' + encodeURIComponent(email));
    if (r.ok && r.data.found) {
      document.getElementById('k-name').value = r.data.name;
      if (!this.st.type.asks_company || !document.getElementById('k-company').value) document.getElementById('k-company').value = r.data.company || '';
    }
  },
  async hosts() {
    const q = document.getElementById('k-host').value.trim(); this.st.host = null;
    const box = document.getElementById('host-list');
    if (!q) { box.innerHTML = ''; return; }
    const r = await this.api('/api/kiosk/hosts?q=' + encodeURIComponent(q));
    box.innerHTML = '';
    for (const h of (r.data.hosts || [])) {
      const b = document.createElement('button'); b.textContent = h.name; b.type = 'button';
      b.onclick = () => { K.st.host = h; document.getElementById('k-host').value = h.name; box.querySelectorAll('button').forEach((x) => x.classList.remove('on')); b.classList.add('on'); };
      box.appendChild(b);
    }
  },
  err(id, msg) { const e = document.getElementById(id); e.textContent = msg; e.hidden = !msg; },
  async details() {
    const t = this.st.type, name = document.getElementById('k-name').value.trim(), email = document.getElementById('k-email').value.trim();
    const errs = [];
    if (name.length < 2 || name.length > 80) errs.push('Please enter your name (2 to 80 characters).');
    if (email && !/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email)) errs.push('Please enter a valid email address or leave it empty.');
    if (this.st.invite && !email) errs.push('Please enter the email address your invite was sent to.');
    if (t.requires_host && !this.st.host) errs.push('Please choose who you are here to see.');
    this.err('details-err', errs.join(' ')); if (errs.length) return;
    Object.assign(this.st, { name, email, company: t.asks_company ? document.getElementById('k-company').value.trim() : '' });
    const r = await this.api('/api/kiosk/document', { visit_type_id: t.id, email });
    if (r.offline) return;
    this.st.doc = r.data.document || null;
    if (this.st.doc) {
      document.getElementById('doc-title').textContent = this.st.doc.title + ', version ' + this.st.doc.version;
      document.getElementById('doc-body').innerHTML = this.st.doc.html; this.show('doc');
    } else this.show('privacy');
  },
  sign() {
    const typed = document.getElementById('k-typed').value.trim();
    if (!typed) return this.err('doc-err', 'Please type your full name to sign.');
    if (typed.toLowerCase().replace(/\\s+/g, ' ') !== this.st.name.toLowerCase().replace(/\\s+/g, ' ')) return this.err('doc-err', 'Please type your full name exactly as you entered it: ' + this.st.name);
    this.err('doc-err', ''); this.st.typed = typed; this.show('privacy');
  },
  back() { this.show(this.st.doc ? 'doc' : 'details'); },
  async submit() {
    const s = this.st;
    const r = await this.api('/api/kiosk/visits', { visit_type_id: s.type.id, visitor_name: s.name, visitor_email: s.email, company: s.company, host_id: s.host?.id || '',
      typed_name: s.typed || '', document_version: s.doc?.version || null, invite_code: s.invite?.code || '' });
    if (r.offline) return;
    if (!r.ok) return this.err('privacy-err', r.data.error || 'Something went wrong. Please ask for help.');
    document.getElementById('done-title').textContent = 'Welcome, ' + r.data.first_name + '.';
    document.getElementById('done-msg').textContent = (r.data.host_name || 'Reception') + " has been told you're here.";
    document.getElementById('badge-msg').textContent = r.data.prints_badge ? 'Your badge is printing.' : '';
    if (r.data.prints_badge) document.getElementById('badge-frame').innerHTML = '<iframe class="badge" data-testid="badge-frame" src="/badge/' + r.data.visit_id + '?print=1"></iframe>';
    this.show('done'); clearTimeout(this.idle); this.idle = setTimeout(() => K.home(), 15000);
  },
};
document.addEventListener('click', () => K.touch()); document.addEventListener('input', () => K.touch());
window.addEventListener('offline', () => { document.getElementById('offline').hidden = false; });
${kioskHooks.script}
</script></body></html>`;
}

export function register({ route, db, send, json, redirect, startSession, forbidden, readBody }) {
  route('GET', '/kiosk', (req, res, ctx) => {
    const token = ctx.query.get('token');
    if (token) {
      const d = db.prepare('SELECT * FROM device WHERE token = ? AND active = 1').get(token);
      if (!d) return send(res, 403, '<h1>This kiosk link is not valid.</h1>');
      return redirect(res, '/kiosk', { 'set-cookie': startSession('device', d.id) });
    }
    if (ctx.session?.kind !== 'device') return forbidden(res, ctx, 'Open the kiosk with its device link.');
    send(res, 200, kioskPage(db));
  });
  route('GET', '/api/kiosk/hosts', (req, res, ctx) => {
    const q = `%${(ctx.query.get('q') || '').trim()}%`;
    json(res, 200, { hosts: db.prepare('SELECT id, name FROM person WHERE active = 1 AND name LIKE ? ORDER BY name LIMIT 8').all(q) });
  }, 'device');
  route('GET', '/api/kiosk/returning', (req, res, ctx) => {
    const r = lookupReturning(db, ctx.query.get('email'));
    json(res, 200, r ? { found: true, ...r } : { found: false });
  }, 'device');
  route('POST', '/api/kiosk/document', async (req, res) => {
    const b = await readBody(req);
    const d = documentNeeded(db, b.visit_type_id, b.email);
    json(res, 200, { document: d ? { ...d, html: md(d.body) } : null });
  }, 'device');
  route('POST', '/api/kiosk/visits', async (req, res, ctx) => {
    const b = await readBody(req);
    try {
      const pre = kioskHooks.beforeCreate ? kioskHooks.beforeCreate(db, b, ctx) : {};
      json(res, 201, createVisit(db, { ...b, ...pre.override }, ctx.actor, pre.extra || {}));
    } catch (e) {
      if (e instanceof RuleError) return json(res, e.status, { error: e.message });
      throw e;
    }
  }, 'device');
  for (const a of kioskHooks.api) route(...a);

  // Badge print view at badge_size (screen 6). Kiosk: visits on site now; staff: their own; admins: all.
  route('GET', /^\/badge\/([\w]+)$/, async (req, res, ctx, [vid]) => {
    const v = db.prepare('SELECT v.*, p.name AS host_name FROM visit v LEFT JOIN person p ON p.id = v.host_id WHERE v.id = ?').get(vid);
    if (!v) return send(res, 404, 'Not found');
    const ok = ctx.session?.kind === 'device' ? !v.signed_out_at : (ctx.person.role === 'admin' || v.host_id === ctx.person.id);
    if (!ok) return forbidden(res, ctx);
    const s = settings(db);
    const [w, h] = (s.badge_size.match(/\d+(\.\d+)?/g) || [62, 100]).map(Number);
    const qr = await QRCode.toString(v.badge_code, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
    const date = dayLabel(localDate(v.signed_in_at, s.time_zone));
    send(res, 200, `<!doctype html><html><head><meta charset="utf-8"><title>Badge · ${esc(v.visitor_name)}</title><style>
      @page { size: ${w}mm ${h}mm; margin: 0 } *{box-sizing:border-box} body{margin:0;font-family:system-ui,sans-serif;background:#ccd3db}
      .badge{width:${w}mm;height:${h}mm;background:#fff;padding:5mm;display:flex;flex-direction:column;margin:10mm auto;overflow:hidden}
      .office{font-size:9pt;color:#555;text-transform:uppercase;letter-spacing:.05em} .name{font-size:20pt;font-weight:700;line-height:1.1;margin:4mm 0 1mm}
      .company{font-size:12pt} .host{font-size:10pt;margin-top:3mm} .date{font-size:10pt;color:#333} .qr{margin-top:auto;width:30mm;height:30mm} .qr svg{width:100%;height:100%}
      .kind{font-size:9pt;font-weight:700;background:#16324f;color:#fff;padding:1mm 2mm;align-self:flex-start}
      @media print { body{background:#fff} .badge{margin:0} }</style></head><body>
      <div class="badge" data-testid="badge" data-size="${w}x${h}mm"><div class="office">${esc(s.office_name)}</div><div class="kind">VISITOR</div>
      <div class="name" data-testid="badge-name">${esc(v.visitor_name)}</div><div class="company" data-testid="badge-company">${esc(v.company || '')}</div>
      <div class="host" data-testid="badge-host">Host: ${esc(v.host_name || 'Reception')}</div><div class="date" data-testid="badge-date">${date}</div>
      <div class="qr" data-testid="badge-qr" data-code="${esc(v.badge_code)}">${qr}</div></div>
      ${ctx.query.get('print') ? '<script>window.addEventListener("load", () => setTimeout(() => window.print(), 300));</script>' : ''}</body></html>`);
  }, 'device-or-person');
  void logEvent; void now;
}

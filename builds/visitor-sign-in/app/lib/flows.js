// Phase 3: invites (section 7, R5), every way of signing out (R6), the automatic sign-out job and emails.
import QRCode from 'qrcode';
import { id, code, settings, logEvent, seedHooks } from './db.js';
import { now, localDate, localTime, atLocal, dayLabel, monthDay } from './time.js';
import { esc } from './html.js';
import { queueEmail, RuleError, normEmail, normName } from './core.js';
import { kioskHooks } from './kiosk.js';

// Synchronous SVG QR code (the qrcode package's matrix, drawn as rects).
export function qrSvg(text, size = 160) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size, d = qr.modules.data, m = 2, cell = size / (n + 2 * m);
  let rects = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (d[y * n + x]) rects += `<rect x="${((x + m) * cell).toFixed(2)}" y="${((y + m) * cell).toFixed(2)}" width="${cell.toFixed(2)}" height="${cell.toFixed(2)}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" class="qr" data-qr="${esc(text)}" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function inviteEmail(db, inv) {
  const s = settings(db);
  const date = localDate(inv.expected_at, s.time_zone), time = localTime(inv.expected_at, s.time_zone);
  const host = db.prepare('SELECT name FROM person WHERE id = ?').get(inv.host_id)?.name || '';
  const subject = `Your visit to ${s.office_name} on ${dayLabel(date)} at ${time}`;
  const body = `<div><p>Hello ${esc(inv.visitor_name)},</p><p>${esc(host)} has invited you to ${esc(s.office_name)}.</p>
  <p><strong>When:</strong> ${dayLabel(date)} at ${time}<br><strong>Where:</strong> ${esc(s.address)}<br><strong>Host:</strong> ${esc(host)}</p>
  <p>When you arrive, scan this code at the reception tablet, or type the code <strong data-testid="invite-code">${esc(inv.code)}</strong>.</p>${qrSvg(inv.code)}</div>`;
  queueEmail(db, 'invite', inv.visitor_email, subject, body);
}

export function createInvite(db, b, actor, me) {
  const s = settings(db);
  const name = normName(b.visitor_name), email = normEmail(b.visitor_email);
  const type = db.prepare('SELECT * FROM visit_type WHERE id = ? AND active = 1').get(b.visit_type_id || '');
  const hostId = me.role === 'admin' && b.host_id ? b.host_id : me.id;
  const host = db.prepare('SELECT * FROM person WHERE id = ? AND active = 1').get(hostId);
  const errs = [];
  if (name.length < 2 || name.length > 80) errs.push('Visitor name must be 2 to 80 characters.');
  if (!EMAIL_RE.test(email)) errs.push('A valid visitor email is required for an invite.');
  if (!type) errs.push('Choose a visit type.');
  if (!host) errs.push('Choose an active host.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || !/^\d{2}:\d{2}$/.test(b.time || '')) errs.push('Choose a date and time.');
  else if (b.date < localDate(now(), s.time_zone)) errs.push('The date cannot be in the past.');
  if (errs.length) throw new RuleError(errs.join(' '));
  const inv = { id: id('inv'), visitor_name: name, visitor_email: email, company: (b.company || '').trim() || null, host_id: host.id, visit_type_id: type.id,
    expected_at: atLocal(b.date, b.time, s.time_zone).toISOString(), code: code(), status: 'expected' };
  db.prepare('INSERT INTO invite VALUES (?,?,?,?,?,?,?,?,?,NULL)').run(inv.id, inv.visitor_name, inv.visitor_email, inv.company, inv.host_id, inv.visit_type_id, inv.expected_at, inv.code, inv.status);
  logEvent(db, actor, 'invite.created', { invite_id: inv.id, host_id: host.id });
  inviteEmail(db, inv);
  return inv;
}
// The seed's invites were "sent" too: their invite emails are in the outbox.
seedHooks.push((db) => { for (const inv of db.prepare('SELECT * FROM invite ORDER BY expected_at').all()) inviteEmail(db, inv); });

// R5: an invite code works once, on the expected date only.
export function checkInvite(db, rawCode) {
  const s = settings(db);
  const c = String(rawCode || '').trim().toUpperCase();
  const inv = db.prepare('SELECT * FROM invite WHERE code = ?').get(c);
  if (!inv) throw new RuleError("We couldn't find that invite. Please check the code or sign in without it.", 404);
  if (inv.status === 'arrived') throw new RuleError('This invite has already been used.', 409);
  if (inv.status === 'cancelled') throw new RuleError('This invite was cancelled. Please sign in without it.', 409);
  const day = localDate(inv.expected_at, s.time_zone);
  if (day !== localDate(now(), s.time_zone)) throw new RuleError(`This invite is for ${dayLabel(day)}.`, 409);
  if (inv.status !== 'expected') throw new RuleError('This invite can no longer be used.', 409);
  return inv;
}

// R6: once per visit, recording the method.
export function signOut(db, visitId, method, actor, at = now()) {
  const r = db.prepare('UPDATE visit SET signed_out_at = ?, sign_out_method = ? WHERE id = ? AND signed_out_at IS NULL').run(at.toISOString(), method, visitId);
  if (!r.changes) throw new RuleError('This visit is already signed out.', 409);
  logEvent(db, actor, 'visit.signed_out', { visit_id: visitId, method });
}

// The 15-minute job: automatic sign-out at auto_sign_out_time, and today's unused invites become no_show. Safe to run twice.
export function runAutoSignOut(db, actor = 'job') {
  const s = settings(db);
  const t = now();
  let signedOut = 0, noShows = 0;
  for (const v of db.prepare('SELECT v.*, p.email AS host_email FROM visit v LEFT JOIN person p ON p.id = v.host_id WHERE v.signed_out_at IS NULL ORDER BY v.signed_in_at').all()) {
    const cutoff = atLocal(localDate(v.signed_in_at, s.time_zone), s.auto_sign_out_time, s.time_zone);
    if (t < cutoff) continue;
    try { signOut(db, v.id, 'auto', actor, cutoff); } catch { continue; }
    signedOut++;
    queueEmail(db, 'auto_sign_out', v.host_email || s.reception_email, `${v.visitor_name} was signed out automatically at ${s.auto_sign_out_time}`,
      `${v.visitor_name}${v.company ? ` (${v.company})` : ''} was still signed in at ${s.auto_sign_out_time} and has been signed out automatically.`);
  }
  for (const inv of db.prepare("SELECT * FROM invite WHERE status = 'expected'").all()) {
    const cutoff = atLocal(localDate(inv.expected_at, s.time_zone), s.auto_sign_out_time, s.time_zone);
    if (t < cutoff) continue;
    const r = db.prepare("UPDATE invite SET status = 'no_show' WHERE id = ? AND status = 'expected'").run(inv.id);
    if (r.changes) { noShows++; logEvent(db, actor, 'invite.no_show', { invite_id: inv.id }); }
  }
  if (signedOut || noShows) logEvent(db, actor, 'job.auto_sign_out', { signed_out: signedOut, no_shows: noShows });
  return { signedOut, noShows };
}

export const jobs = { 'auto-sign-out': runAutoSignOut };

const STATUS_LABEL = { expected: 'Expected', arrived: 'Arrived', cancelled: 'Cancelled', no_show: 'No-show' };

export function register({ route, db, readBody, send, json, redirect, layout, forbidden, hm, fmtLocal }) {
  const tz = () => settings(db).time_zone;

  // ---- kiosk: invites and signing out ----
  kioskHooks.welcomeButtons.push(
    '<button class="big alt" data-testid="k-invite" onclick="K.inviteStart()">I have an invite</button>',
    '<button class="big alt" data-testid="k-sign-out" onclick="K.outStart()">Sign out</button>');
  kioskHooks.screens = `
 <section id="s-invite" hidden><h2>Scan the QR code in your invite</h2>
  <video id="cam" playsinline muted style="width:100%;max-height:300px;background:#000;border-radius:12px" hidden></video>
  <p class="muted" id="cam-msg">Hold the code up to the camera, or type it below.</p>
  <label for="k-code">Invite code</label><input id="k-code" autocomplete="off" autocapitalize="characters" data-testid="k-code">
  <div class="err" id="invite-err" hidden data-testid="k-invite-error"></div>
  <div class="nav"><button class="back" onclick="K.stopCam();K.home()">Back</button><button onclick="K.useInvite()" data-testid="k-use-invite">Continue</button></div></section>
 <section id="s-out" hidden><h2>Sign out</h2>
  <label for="k-out-name">Type your name</label><input id="k-out-name" autocomplete="off" oninput="K.outSearch()" data-testid="k-out-name">
  <div class="match" id="out-list" data-testid="k-out-list"></div>
  <label for="k-badge">Or scan your badge</label><input id="k-badge" autocomplete="off" data-testid="k-badge" onkeydown="if(event.key==='Enter')K.outBadge()">
  <div class="err" id="out-err" hidden data-testid="k-out-error"></div>
  <div class="nav"><button class="back" onclick="K.home()">Back</button><button onclick="K.outBadge()" data-testid="k-badge-go">Sign out with badge</button></div></section>
 <section id="s-outdone" hidden class="done"><h1 data-testid="k-out-done">Goodbye!</h1><p id="out-msg" data-testid="k-out-msg"></p><div class="nav"><button onclick="K.home()">Done</button></div></section>`;
  kioskHooks.script = `
Object.assign(K, {
  async inviteStart() { this.st = {}; this.show('invite'); this.startCam(); },
  async startCam() {
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices) return;
    try {
      const v = document.getElementById('cam'); const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
      v.srcObject = stream; v.hidden = false; await v.play(); const det = new BarcodeDetector({ formats: ['qr_code'] });
      this.camTimer = setInterval(async () => { const c = await det.detect(v).catch(() => []); if (c[0]) { document.getElementById('k-code').value = c[0].rawValue; this.stopCam(); this.useInvite(); } }, 400);
    } catch (e) { document.getElementById('cam-msg').textContent = 'The camera is not available. Type the code below.'; }
  },
  stopCam() { clearInterval(this.camTimer); const v = document.getElementById('cam'); if (v.srcObject) v.srcObject.getTracks().forEach((t) => t.stop()); v.hidden = true; },
  async useInvite() {
    const c = document.getElementById('k-code').value.trim(); if (!c) return this.err('invite-err', 'Please type the code from your invite.');
    const r = await this.api('/api/kiosk/invite', { code: c }); if (r.offline) return;
    if (!r.ok) return this.err('invite-err', r.data.error);
    this.err('invite-err', ''); this.stopCam();
    const i = r.data.invite; this.st.invite = { code: i.code };
    this.pickType(i.visit_type_id);
    document.getElementById('k-name').value = i.visitor_name; document.getElementById('k-email').value = i.visitor_email;
    document.getElementById('k-company').value = i.company || '';
    if (i.host) { this.st.host = i.host; document.getElementById('k-host').value = i.host.name; document.getElementById('host-list').innerHTML = ''; }
  },
  outStart() { this.st = {}; this.show('out'); },
  async outSearch() {
    const q = document.getElementById('k-out-name').value.trim(); const box = document.getElementById('out-list'); box.innerHTML = '';
    if (q.length < 2) return;
    const r = await this.api('/api/kiosk/on-site?name=' + encodeURIComponent(q));
    for (const m of (r.data.matches || [])) {
      const b = document.createElement('button'); b.className = 'big alt'; b.type = 'button'; b.dataset.testid = 'k-out-match';
      b.textContent = m.visitor_name + (m.company ? ' · ' + m.company : '') + ' · since ' + m.since;
      b.onclick = () => K.outDo({ visit_id: m.id }); box.appendChild(b);
    }
    if (!(r.data.matches || []).length) box.innerHTML = '<p class="muted">Nobody signed in today matches that name.</p>';
  },
  outBadge() { const c = document.getElementById('k-badge').value.trim(); if (!c) return this.err('out-err', 'Please scan your badge.'); this.outDo({ badge_code: c }); },
  async outDo(body) {
    const r = await this.api('/api/kiosk/sign-out', body); if (r.offline) return;
    if (!r.ok) return this.err('out-err', r.data.error);
    this.err('out-err', ''); document.getElementById('out-msg').textContent = 'Thanks for visiting, ' + r.data.first_name + '. You are signed out.';
    this.show('outdone'); clearTimeout(this.idle); this.idle = setTimeout(() => K.home(), 10000);
  },
});`;
  kioskHooks.beforeCreate = (db2, b, ctx) => {
    if (!b.invite_code) return {};
    const inv = checkInvite(db, b.invite_code);
    return {
      override: { visit_type_id: inv.visit_type_id, host_id: inv.host_id, visitor_email: b.visitor_email || inv.visitor_email },
      extra: {
        invite_id: inv.id,
        beforeInsert: () => {
          const r = db.prepare("UPDATE invite SET status = 'arrived' WHERE id = ? AND status = 'expected'").run(inv.id);
          if (!r.changes) throw new RuleError('This invite has already been used.', 409);
          logEvent(db, ctx.actor, 'invite.arrived', { invite_id: inv.id });
        },
      },
    };
  };
  route('POST', '/api/kiosk/invite', async (req, res) => {
    const b = await readBody(req);
    try {
      const inv = checkInvite(db, b.code);
      const host = db.prepare('SELECT id, name FROM person WHERE id = ? AND active = 1').get(inv.host_id);
      json(res, 200, { invite: { code: inv.code, visitor_name: inv.visitor_name, visitor_email: inv.visitor_email, company: inv.company, visit_type_id: inv.visit_type_id, host } });
    } catch (e) { if (e instanceof RuleError) return json(res, e.status, { error: e.message }); throw e; }
  }, 'device');
  route('GET', '/api/kiosk/on-site', (req, res, ctx) => {
    const q = normName(ctx.query.get('name'));
    if (q.length < 2) return json(res, 200, { matches: [] });
    const start = atLocal(localDate(now(), tz()), '00:00', tz()).toISOString();
    const rows = db.prepare('SELECT id, visitor_name, company, signed_in_at FROM visit WHERE signed_out_at IS NULL AND signed_in_at >= ? AND visitor_name LIKE ? ORDER BY signed_in_at').all(start, `%${q}%`);
    json(res, 200, { matches: rows.map((r) => ({ id: r.id, visitor_name: r.visitor_name, company: r.company, since: hm(r.signed_in_at) })) });
  }, 'device');
  route('POST', '/api/kiosk/sign-out', async (req, res, ctx) => {
    const b = await readBody(req);
    let v;
    if (b.badge_code) v = db.prepare('SELECT * FROM visit WHERE badge_code = ?').get(String(b.badge_code).trim().toUpperCase());
    else v = db.prepare('SELECT * FROM visit WHERE id = ?').get(b.visit_id || '');
    if (!v) return json(res, 404, { error: "We couldn't find that visit. Please ask reception." });
    try { signOut(db, v.id, b.badge_code ? 'badge' : 'kiosk', ctx.actor); } catch (e) { if (e instanceof RuleError) return json(res, e.status, { error: e.message }); throw e; }
    json(res, 200, { ok: true, first_name: v.visitor_name.split(' ')[0] });
  }, 'device');

  // ---- staff: sign out from On site now (host or admin) ----
  route('POST', /^\/visits\/([\w]+)\/sign-out$/, (req, res, ctx, [vid]) => {
    const v = db.prepare('SELECT * FROM visit WHERE id = ?').get(vid);
    if (!v) return send(res, 404, 'Not found');
    const isHost = v.host_id === ctx.person.id;
    if (!isHost && ctx.person.role !== 'admin') return forbidden(res, ctx, 'You can sign out only your own visitors.');
    try { signOut(db, vid, isHost ? 'host' : 'admin', ctx.actor); } catch (e) { if (!(e instanceof RuleError)) throw e; }
    redirect(res, '/');
  }, 'person');

  // ---- My visitors and invites (screen 3) ----
  route('GET', '/mine', (req, res, ctx) => {
    const me = ctx.person, admin = me.role === 'admin';
    const types = db.prepare('SELECT * FROM visit_type WHERE active = 1 ORDER BY rowid').all();
    const staff = db.prepare('SELECT * FROM person WHERE active = 1 ORDER BY name').all();
    const today = localDate(now(), tz());
    const invites = db.prepare(`SELECT i.*, p.name AS host_name, p.active AS host_active, t.name AS type_name FROM invite i JOIN person p ON p.id = i.host_id JOIN visit_type t ON t.id = i.visit_type_id
      WHERE ${admin ? '1=1' : 'i.host_id = ?'} ORDER BY i.expected_at`).all(...(admin ? [] : [me.id]));
    const upcoming = invites.filter((i) => localDate(i.expected_at, tz()) >= today);
    const visits = db.prepare(`SELECT v.*, t.name AS type_name FROM visit v JOIN visit_type t ON t.id = v.visit_type_id WHERE v.host_id = ? ORDER BY v.signed_in_at DESC LIMIT 50`).all(me.id);
    const body = `<h1>My visitors and invites</h1>${ctx.query.get('err') ? `<div class="error" data-testid="error">${esc(ctx.query.get('err'))}</div>` : ''}
    <h2>Invites ${admin ? '<span class="count">(all hosts, as admin)</span>' : ''}</h2>
    <table data-testid="invites"><thead><tr><th>Visitor</th><th>Company</th><th>Type</th><th>Host</th><th>Expected</th><th>Code</th><th>Status</th><th></th></tr></thead><tbody>
    ${upcoming.map((i) => `<tr data-testid="invite-row"><td>${esc(i.visitor_name)}<div class="muted">${esc(i.visitor_email)}</div></td><td>${esc(i.company || '')}</td><td>${esc(i.type_name)}</td>
      <td>${admin ? `<form method="post" action="/invites/${i.id}/host"><select name="host_id" onchange="this.form.submit()">${staff.map((p) => `<option value="${p.id}" ${p.id === i.host_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}${i.host_active ? '' : `<option selected>${esc(i.host_name)} (inactive)</option>`}</select></form>` : esc(i.host_name)}</td>
      <td>${dayLabel(localDate(i.expected_at, tz()))} ${hm(i.expected_at)}</td><td><code>${esc(i.code)}</code></td><td><span class="pill ${i.status}" data-testid="invite-status">${STATUS_LABEL[i.status]}</span></td>
      <td>${i.status === 'expected' ? `<form method="post" action="/invites/${i.id}/cancel" onsubmit="return confirm('Cancel this invite? The visitor is emailed.')"><button class="secondary">Cancel</button></form>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">No upcoming invites.</td></tr>'}
    </tbody></table>
    <h2>New invite</h2><form class="card row" method="post" action="/invites" data-testid="new-invite">
      <label>Visitor name<br><input name="visitor_name" required></label><label>Email<br><input name="visitor_email" type="email" required></label><label>Company<br><input name="company"></label>
      <label>Visit type<br><select name="visit_type_id">${types.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label>
      ${admin ? `<label>Host<br><select name="host_id">${staff.map((p) => `<option value="${p.id}" ${p.id === me.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : ''}
      <label>Date<br><input name="date" type="date" value="${today}" required></label><label>Time<br><input name="time" type="time" value="10:00" required></label><button>Send invite</button></form>
    <h2>My visits</h2><table data-testid="my-visits"><thead><tr><th>Date</th><th>Visitor</th><th>Company</th><th>Type</th><th>In</th><th>Out</th></tr></thead><tbody>
    ${visits.map((v) => `<tr><td>${localDate(v.signed_in_at, tz())}</td><td><a href="/visits/${v.id}">${esc(v.visitor_name)}</a></td><td>${esc(v.company || '')}</td><td>${esc(v.type_name)}</td><td>${hm(v.signed_in_at)}</td><td>${v.signed_out_at ? `${hm(v.signed_out_at)} (${v.sign_out_method})` : 'On site'}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No visits yet.</td></tr>'}</tbody></table>`;
    send(res, 200, layout(ctx, 'My visitors and invites', body, '/mine'));
  }, 'person');
  route('POST', '/invites', async (req, res, ctx) => {
    const b = await readBody(req);
    try { createInvite(db, b, ctx.actor, ctx.person); redirect(res, '/mine'); } catch (e) { if (e instanceof RuleError) return redirect(res, `/mine?err=${encodeURIComponent(e.message)}`); throw e; }
  }, 'person');
  route('POST', /^\/invites\/([\w]+)\/cancel$/, (req, res, ctx, [iid]) => {
    const inv = db.prepare('SELECT * FROM invite WHERE id = ?').get(iid);
    if (!inv) return send(res, 404, 'Not found');
    if (inv.host_id !== ctx.person.id && ctx.person.role !== 'admin') return forbidden(res, ctx, 'Only the host or an admin can cancel this invite.');
    const r = db.prepare("UPDATE invite SET status = 'cancelled' WHERE id = ? AND status = 'expected'").run(iid);
    if (r.changes) {
      logEvent(db, ctx.actor, 'invite.cancelled', { invite_id: iid });
      queueEmail(db, 'invite_cancelled', inv.visitor_email, `Your visit on ${monthDay(localDate(inv.expected_at, tz()))} has been cancelled`,
        `Hello ${inv.visitor_name},\n\nYour visit to ${settings(db).office_name} on ${dayLabel(localDate(inv.expected_at, tz()))} at ${hm(inv.expected_at)} has been cancelled.`);
    }
    redirect(res, '/mine');
  }, 'person');
  route('POST', /^\/invites\/([\w]+)\/host$/, async (req, res, ctx, [iid]) => {
    const b = await readBody(req);
    const host = db.prepare('SELECT * FROM person WHERE id = ? AND active = 1').get(b.host_id || '');
    if (!host) return redirect(res, '/mine');
    db.prepare('UPDATE invite SET host_id = ? WHERE id = ?').run(host.id, iid);
    logEvent(db, ctx.actor, 'invite.reassigned', { invite_id: iid, host_id: host.id });
    redirect(res, '/mine');
  }, 'admin');

  // ---- jobs: CRON_SECRET-protected endpoint, plus "run job now" for admins ----
  const runJob = (name, actor) => { const fn = jobs[name]; if (!fn) throw new RuleError('Unknown job', 404); return fn(db, actor); };
  route('POST', /^\/api\/jobs\/([\w-]+)$/, (req, res, ctx, [name]) => {
    const secret = process.env.CRON_SECRET || 'dev-cron-secret';
    if (req.headers['x-cron-secret'] !== secret) return json(res, 401, { error: 'Bad CRON_SECRET' });
    try { json(res, 200, runJob(name, 'job')); } catch (e) { if (e instanceof RuleError) return json(res, e.status, { error: e.message }); throw e; }
  });
  route('GET', '/jobs', (req, res, ctx) => {
    const r = ctx.query.get('result');
    const body = `<h1>Jobs</h1>${r ? `<div class="flash" data-testid="job-result">${esc(r)}</div>` : ''}
    <div class="card"><p><strong>Automatic sign-out</strong> runs every 15 minutes. At ${esc(settings(db).auto_sign_out_time)} it signs out everyone still on site and marks today's unused invites as no-shows.</p>
    <form method="post" action="/jobs/auto-sign-out"><button data-testid="run-auto-sign-out">Run automatic sign-out now</button></form></div>
    ${Object.keys(jobs).filter((j) => j !== 'auto-sign-out').map((j) => `<div class="card"><form method="post" action="/jobs/${j}"><button data-testid="run-${j}">Run ${j.replace(/-/g, ' ')} now</button></form></div>`).join('')}`;
    send(res, 200, layout(ctx, 'Jobs', body, '/jobs'));
  }, 'admin');
  route('POST', /^\/jobs\/([\w-]+)$/, (req, res, ctx, [name]) => {
    const r = runJob(name, ctx.actor);
    redirect(res, `/jobs?result=${encodeURIComponent(Object.entries(r).map(([k, v]) => `${k.replace(/([A-Z])/g, ' $1').toLowerCase()}: ${v}`).join(', '))}`);
  }, 'admin');
  void fmtLocal;
}

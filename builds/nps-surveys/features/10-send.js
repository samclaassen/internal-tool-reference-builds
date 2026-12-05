'use strict';
const S = require('../lib/sending');

module.exports = (A) => {
  const { db, D, L, clock, route, layout, send, json, redirect, forbidden, notFound, esc, settings, event, tz, fmtDateTime, FEATURES, hooks } = A;
  FEATURES.send = true; FEATURES.outbox = true;
  const BASE_URL = process.env.APP_URL || `http://localhost:${process.env.PORT || 4106}`;

  // ---- outbox: write first, then send ----
  // Customer emails are held while the sending switch is off. With no email provider configured, emails are logged, not sent.
  function deliver(n) {
    if (n.status === 'held') return n;
    if (!process.env.EMAIL_PROVIDER_URL) { db.prepare("UPDATE notification SET status='logged' WHERE id=?").run(n.id); n.status = 'logged'; return n; }
    // A real provider call would go here; failures set status failed with the error.
    db.prepare("UPDATE notification SET status='sent' WHERE id=?").run(n.id); n.status = 'sent'; return n;
  }
  function notify(kind, to, subject, body, { headers = {}, customer = false } = {}) {
    const n = { id: D.id('ntf'), at: clock.now().toISOString(), kind, to_email: to, subject, body, headers: JSON.stringify(headers), status: customer && !settings().sending_enabled ? 'held' : 'queued' };
    db.prepare('INSERT INTO notification (id,at,kind,to_email,subject,body,headers,status) VALUES (?,?,?,?,?,?,?,?)').run(n.id, n.at, n.kind, n.to_email, n.subject, n.body, n.headers, n.status);
    event('system', 'notification.queued', { notification_id: n.id, kind, to });
    return deliver(n);
  }
  A.notify = notify;

  function contactsForSend() { return db.prepare('SELECT * FROM contact').all(); }
  function preview(now) { return S.selectDue(contactsForSend(), settings(), now); }

  // ---- the daily send (R4: safe to run twice) ----
  function dailySend(now, actor) {
    const st = settings(); const parts = L.partsIn(now, st.time_zone); const date = L.localDate(now, st.time_zone);
    if (!S.sendTimeReached(parts, st.send_time)) return `Daily send: not due (${parts.weekday} ${String(parts.hh).padStart(2, '0')}:${String(parts.mm).padStart(2, '0')}, sends on weekdays from ${st.send_time}).`;
    const done = db.prepare("SELECT 1 FROM event WHERE type='daily_send.completed' AND json_extract(data,'$.date')=?").get(date);
    if (done) return `Daily send: already done for ${date}; nothing added.`;
    const { batch, due } = preview(now);
    const held = !st.sending_enabled;
    db.exec('BEGIN');
    try {
      for (const c of batch) {
        const tok = D.token(); const sid = D.id('snd');
        const email = S.surveyEmail({ settings: st, contact: c, token: tok, baseUrl: BASE_URL });
        db.prepare('INSERT INTO survey_send (id,contact_id,token,sent_on,status) VALUES (?,?,?,?,?)').run(sid, c.id, tok, now.toISOString(), held ? 'held' : 'queued');
        db.prepare('UPDATE contact SET last_surveyed_at=? WHERE id=?').run(now.toISOString(), c.id);
        const n = notify('survey', c.email, email.subject, email.body, { headers: email.headers, customer: true });
        if (!held) db.prepare('UPDATE survey_send SET status=? WHERE id=?').run(n.status === 'failed' ? 'failed' : 'sent', sid);
        if (n.status === 'failed') recordFailure(c.id);
      }
      event(actor, 'daily_send.completed', { date, count: batch.length, due: due.length, held });
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return `Daily send for ${date}: ${batch.length} surveys ${held ? 'held in the outbox (sending switch is off)' : 'sent'}; ${due.length - batch.length} due contacts wait for the next weekday.`;
  }
  // Section 13: three failures in a row unsubscribe the contact with the reason "bounced".
  function recordFailure(contactId) {
    const last = db.prepare('SELECT status FROM survey_send WHERE contact_id=? ORDER BY sent_on DESC LIMIT 3').all(contactId);
    if (last.length === 3 && last.every((s) => s.status === 'failed')) {
      db.prepare("UPDATE contact SET unsubscribed_at=?, unsubscribe_reason='bounced' WHERE id=? AND unsubscribed_at IS NULL").run(clock.now().toISOString(), contactId);
      event('system', 'contact.unsubscribed', { contact_id: contactId, reason: 'bounced' });
    }
  }
  function runJob(actor) {
    const now = clock.now(); const lines = [dailySend(now, actor)];
    for (const step of hooks.jobSteps) lines.push(step(now, actor));
    event(actor, 'job.ran', { lines });
    return lines;
  }
  A.runJob = runJob;

  route('POST', '/api/jobs/run', async (ctx, res) => {
    const secret = process.env.CRON_SECRET;
    if (!secret || ctx.req.headers['x-cron-secret'] !== secret) return json(res, 401, { error: 'Missing or wrong CRON_SECRET header' });
    return json(res, 200, { ran: runJob('cron') });
  }, { public: true });
  route('POST', '/jobs/run', async (ctx, res) => {
    if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can run the job.');
    const lines = runJob(ctx.me.id);
    if (ctx.wantsJson) return json(res, 200, { ran: lines });
    return redirect(res, '/send', lines.join(' '));
  });

  route('GET', '/send', async (ctx, res) => {
    if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can see the send preview.');
    const st = settings(); const now = clock.now(); const { due, batch } = preview(now);
    const runs = db.prepare("SELECT * FROM event WHERE type='daily_send.completed' ORDER BY at DESC LIMIT 5").all();
    send(res, 200, layout(ctx, 'Send', `<h1>Daily send</h1>
    <p>Sending switch: <strong data-testid="sending-state">${st.sending_enabled ? 'On: surveys are emailed' : 'Off: surveys are held in the outbox'}</strong> (change in <a href="/settings">Settings</a>). Sends on weekdays at ${esc(st.send_time)} ${esc(st.time_zone)}, at most ${st.daily_send_limit} a day; each contact at most every ${st.throttle_days} days.</p>
    <form method="post" action="/jobs/run"><button data-testid="run-job">Run job now</button> <span class="muted">Runs what the 15-minute job runs: the daily send if it is due, and the Monday digest.</span></form>
    <h2 data-testid="due-summary">${due.length} contacts are due; the next send goes to ${batch.length}</h2>
    <table data-testid="send-preview"><tr><th>#</th><th>Name</th><th>Email</th><th>Company</th><th>Last surveyed</th></tr>
    ${batch.map((c, i) => `<tr data-testid="due-row" data-email="${esc(c.email)}"><td>${i + 1}</td><td>${esc(c.name)}</td><td>${esc(c.email)}</td><td>${esc(c.company)}</td><td>${c.last_surveyed_at ? L.localDate(new Date(c.last_surveyed_at), tz()) : 'Never'}</td></tr>`).join('') || '<tr><td colspan="5">Nobody is due</td></tr>'}</table>
    <h2>Recent sends</h2><ul>${runs.map((r) => { const d = JSON.parse(r.data); return `<li>${esc(d.date)}: ${d.count} ${d.held ? 'held' : 'sent'}</li>`; }).join('') || '<li class="muted">None yet</li>'}</ul>`));
  });

  // ---- outbox ----
  route('GET', '/outbox', async (ctx, res) => {
    if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can see the outbox.');
    const q = ctx.query; let rows = db.prepare('SELECT * FROM notification ORDER BY at DESC, rowid DESC').all();
    if (q.kind) rows = rows.filter((n) => n.kind === q.kind);
    if (q.to) rows = rows.filter((n) => n.to_email.includes(String(q.to).toLowerCase()));
    const kinds = [...new Set(db.prepare('SELECT DISTINCT kind FROM notification').all().map((r) => r.kind))];
    send(res, 200, layout(ctx, 'Outbox', `<h1>Outbox</h1>
    <form class="filters" method="get">${A.sel('kind', 'Kind', kinds.map((k) => [k, k]), q.kind)}<label>To<input name="to" value="${esc(q.to || '')}" data-testid="outbox-to"></label><button data-testid="outbox-filter">Filter</button></form>
    <p class="muted" data-testid="outbox-count">${rows.length} emails</p>
    <table><tr><th>When</th><th>Kind</th><th>To</th><th>Subject</th><th>Status</th></tr>
    ${rows.slice(0, 300).map((n) => `<tr data-testid="outbox-row" data-to="${esc(n.to_email)}" data-kind="${n.kind}"><td>${esc(fmtDateTime(n.at))}</td><td>${n.kind}</td><td>${esc(n.to_email)}</td><td><a href="/outbox/${n.id}">${esc(n.subject)}</a></td><td data-testid="outbox-status">${n.status}</td></tr>`).join('')}</table>`));
  });
  route('GET', /^\/outbox\/([\w-]+)$/, async (ctx, res, m) => {
    if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can see the outbox.');
    const n = db.prepare('SELECT * FROM notification WHERE id=?').get(m[1]); if (!n) return notFound(ctx, res);
    const hdr = JSON.parse(n.headers || '{}');
    const body = esc(n.body).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
    send(res, 200, layout(ctx, n.subject, `<h1 data-testid="email-subject">${esc(n.subject)}</h1><p>To ${esc(n.to_email)} · ${n.kind} · <strong>${n.status}</strong> · ${esc(fmtDateTime(n.at))}</p>
    <pre data-testid="email-headers">${Object.entries(hdr).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join('\n')}</pre><pre data-testid="email-body" style="white-space:pre-wrap;background:#fff;padding:12px;border:1px solid #ddd">${body}</pre>`));
  });

  // ---- public pages ----
  function publicPage(title, body) {
    const st = settings();
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
    <style>body{font:16px/1.5 system-ui,sans-serif;background:#f6f7f9;color:#1d2433;margin:0}main{max-width:560px;margin:40px auto;background:#fff;border:1px solid #e2e5ea;border-radius:10px;padding:24px}
    .scores{display:flex;flex-wrap:wrap;gap:6px}.scores a{display:inline-block;width:38px;text-align:center;padding:6px 0;border:1px solid #c9ced8;border-radius:6px;text-decoration:none;color:#1d2433}.scores a.on{background:#2a4fd6;color:#fff;border-color:#2a4fd6}
    textarea{width:100%;font:inherit;padding:8px}button{background:#2a4fd6;color:#fff;border:0;border-radius:6px;padding:8px 14px;font:inherit}</style></head><body><main>
    <p style="color:#6a7282">${esc(st.company_name)}</p>${body}</main></body></html>`;
  }
  const findSend = (tokenStr) => db.prepare('SELECT * FROM survey_send WHERE token=?').get(tokenStr);
  route('GET', /^\/s\/([\w-]+)\/(\d+)$/, async (ctx, res, m) => {
    const s = findSend(m[1]); const score = Number(m[2]);
    if (!s || !(score >= 0 && score <= 10)) return send(res, 404, publicPage('Link not valid', '<h1>This survey link is not valid.</h1>'));
    const st = settings(); const now = clock.now();
    let r = db.prepare('SELECT * FROM response WHERE send_id=?').get(s.id);
    if (r && !S.canChange(r, now)) {
      return send(res, 200, publicPage('Thanks', `<h1 data-testid="already">Thanks, we already have your answer.</h1><p>${esc(st.question)}</p><p>Your answer: <strong data-testid="your-score">${r.score}</strong></p>`));
    }
    const prev = r ? { score: r.score, category: r.category } : null;
    if (!r) {
      const c = db.prepare('SELECT * FROM contact WHERE id=?').get(s.contact_id);
      r = { id: D.id('rsp'), send_id: s.id, contact_id: c.id, plan: c.plan, account_owner_id: c.account_owner_id, score, category: L.category(score), comment: null, first_clicked_at: now.toISOString(), last_changed_at: now.toISOString(), tags: '[]' };
      db.prepare('INSERT INTO response (id,send_id,contact_id,plan,account_owner_id,score,category,comment,first_clicked_at,last_changed_at,tags) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(r.id, r.send_id, r.contact_id, r.plan, r.account_owner_id, r.score, r.category, r.comment, r.first_clicked_at, r.last_changed_at, r.tags);
      event('customer', 'response.recorded', { response_id: r.id, contact_id: c.id, score });
    } else if (r.score !== score) {
      db.prepare('UPDATE response SET score=?, category=?, last_changed_at=? WHERE id=?').run(score, L.category(score), now.toISOString(), r.id);
      event('customer', 'response.changed', { response_id: r.id, from: r.score, to: score });
      r.score = score; r.category = L.category(score);
    }
    if (!prev || prev.score !== score) for (const h of hooks.afterScore) h(r, prev);
    const links = [...Array(11)].map((_, i) => `<a href="/s/${esc(m[1])}/${i}" class="${i === score ? 'on' : ''}">${i}</a>`).join('');
    send(res, 200, publicPage('Thanks', `<p>${esc(st.question)}</p><div class="scores">${links}</div>
    <p>Your answer: <strong data-testid="your-score">${score}</strong>. Thank you!</p>
    <form method="post" action="/s/${esc(m[1])}/comment"><p><label for="comment"><strong data-testid="follow-up-question">${esc(st.follow_up_question)}</strong></label></p>
    <textarea id="comment" name="comment" rows="4" data-testid="comment-box">${esc(r.comment || '')}</textarea><p><button data-testid="comment-submit">Send</button></p></form>`));
  }, { public: true });
  route('POST', /^\/s\/([\w-]+)\/comment$/, async (ctx, res, m) => {
    const s = findSend(m[1]); if (!s) return send(res, 404, publicPage('Link not valid', '<h1>This survey link is not valid.</h1>'));
    const r = db.prepare('SELECT * FROM response WHERE send_id=?').get(s.id);
    if (!r) return send(res, 400, publicPage('Pick a score', '<h1>Please pick a score first.</h1>'));
    if (!S.canChange(r, clock.now())) return send(res, 200, publicPage('Thanks', '<h1 data-testid="already">Thanks, we already have your answer.</h1>'));
    const comment = String(ctx.body.comment || '').slice(0, 5000);
    db.prepare('UPDATE response SET comment=?, last_changed_at=? WHERE id=?').run(comment, clock.now().toISOString(), r.id);
    event('customer', 'response.commented', { response_id: r.id });
    send(res, 200, publicPage('Thanks', '<h1 data-testid="comment-thanks">Thanks for telling us.</h1>'));
  }, { public: true });
  function unsubscribe(ctx, res, m) {
    const s = findSend(m[1]); if (!s) return send(res, 404, publicPage('Link not valid', '<h1>This link is not valid.</h1>'));
    const c = db.prepare('SELECT * FROM contact WHERE id=?').get(s.contact_id);
    if (!c.unsubscribed_at) {
      db.prepare("UPDATE contact SET unsubscribed_at=?, unsubscribe_reason='Unsubscribed by the customer' WHERE id=?").run(clock.now().toISOString(), c.id);
      event('customer', 'contact.unsubscribed', { contact_id: c.id, reason: 'link' });
    }
    send(res, 200, publicPage('Unsubscribed', `<h1 data-testid="unsubscribed">You're unsubscribed.</h1><p>We won't send ${esc(c.email)} any more surveys.</p>`));
  }
  route('GET', /^\/u\/([\w-]+)$/, async (ctx, res, m) => unsubscribe(ctx, res, m), { public: true });
  route('POST', /^\/u\/([\w-]+)$/, async (ctx, res, m) => unsubscribe(ctx, res, m), { public: true });
};

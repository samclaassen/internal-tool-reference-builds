'use strict';
const F = require('../lib/followups');

module.exports = (A) => {
  const { db, D, L, clock, route, layout, send, json, redirect, forbidden, notFound, esc, settings, people, event, tz, today, fmtDateTime, FEATURES, hooks, tagsAll } = A;
  FEATURES.followups = true; FEATURES.tags = true;
  const fuStatus = (s) => s.replace('_', ' ');

  // ---- R5 ----
  hooks.afterScore.push((r, prev) => {
    const existing = db.prepare('SELECT * FROM follow_up WHERE response_id=?').get(r.id);
    const action = F.followUpAction(r.category, existing);
    if (action === 'create') {
      const ownerId = F.ownerFor(r.account_owner_id, people());
      const due = F.dueOn(r.first_clicked_at, tz());
      const fid = D.id('fu');
      db.prepare("INSERT INTO follow_up (id,response_id,owner_id,status,due_on,notes) VALUES (?,?,?,'open',?, '[]')").run(fid, r.id, ownerId, due);
      event('system', 'follow_up.created', { follow_up_id: fid, response_id: r.id, owner_id: ownerId, due_on: due });
      const c = db.prepare('SELECT * FROM contact WHERE id=?').get(r.contact_id); const owner = db.prepare('SELECT * FROM person WHERE id=?').get(ownerId);
      const base = process.env.APP_URL || `http://localhost:${process.env.PORT || 4106}`;
      A.notify('detractor_alert', owner.email, F.alertSubject(c.name, c.company, r.score, due),
        `${c.name} (${c.company}, ${r.plan}) scored ${r.score}.\n\nFollow up by ${L.shortDate(due)}: ${base}/follow-ups/${fid}`);
    } else if (action === 'cancel') {
      db.prepare("UPDATE follow_up SET status='cancelled' WHERE id=?").run(existing.id);
      event('system', 'follow_up.cancelled', { follow_up_id: existing.id, reason: `score changed to ${r.score}` });
    } else if (action === 'reopen') {
      db.prepare("UPDATE follow_up SET status='open' WHERE id=?").run(existing.id);
      event('system', 'follow_up.reopened', { follow_up_id: existing.id, reason: `score changed to ${r.score}` });
    }
  });

  function followUps() {
    return db.prepare(`SELECT f.*, r.score, r.category, r.comment, r.first_clicked_at, c.name AS contact_name, c.company, c.email AS contact_email, p.name AS owner_name
      FROM follow_up f JOIN response r ON r.id=f.response_id JOIN contact c ON c.id=r.contact_id JOIN person p ON p.id=f.owner_id ORDER BY f.due_on DESC`).all()
      .map((f) => ({ ...f, notes: JSON.parse(f.notes || '[]') }));
  }
  A.setLastNote((fid) => {
    if (!fid) return '';
    const f = db.prepare('SELECT notes FROM follow_up WHERE id=?').get(fid); const n = JSON.parse(f.notes || '[]').slice(-1)[0];
    return n ? `<div class="muted" data-testid="fu-note">${esc(n.text)}</div>` : '';
  });

  route('GET', '/follow-ups', async (ctx, res) => {
    const all = followUps(); const t = today(); const showClosed = ctx.query.show === 'all';
    const vis = all.filter((f) => showClosed || f.status === 'open' || f.status === 'contacted');
    const mine = vis.filter((f) => f.owner_id === ctx.me.id);
    const row = (f) => `<tr data-testid="fu-row" data-contact="${esc(f.contact_email)}" data-owner="${esc(f.owner_name)}"><td><a href="/follow-ups/${f.id}">${esc(f.contact_name)}</a><div class="muted">${esc(f.company)}</div></td><td><span class="pill ${f.category}">${f.score}</span></td>
      <td>${esc(f.comment || '')}</td><td>${esc(f.owner_name)}</td><td>${L.shortDate(f.due_on)}${F.isOverdue(f, t) ? ' <span class="pill detractor">overdue</span>' : ''}</td><td data-testid="fu-status">${fuStatus(f.status)}</td><td>${f.notes.length ? esc(f.notes[f.notes.length - 1].text) : ''}</td></tr>`;
    const table = (rows) => `<table><tr><th>Customer</th><th>Score</th><th>Comment</th><th>Owner</th><th>Due</th><th>Status</th><th>Last note</th></tr>${rows.map(row).join('') || '<tr><td colspan="7">None</td></tr>'}</table>`;
    send(res, 200, layout(ctx, 'Follow-ups', `<h1>Follow-ups</h1><p><a href="/follow-ups${showClosed ? '' : '?show=all'}">${showClosed ? 'Show open only' : 'Include closed and cancelled'}</a></p>
    <h2>Mine (${mine.length})</h2><div data-testid="fu-mine">${table(mine)}</div><h2>All (${vis.length})</h2><div data-testid="fu-all">${table(vis)}</div>`));
  });
  route('GET', /^\/follow-ups\/([\w-]+)$/, async (ctx, res, m) => {
    const f = followUps().find((x) => x.id === m[1]); if (!f) return notFound(ctx, res);
    const pmap = Object.fromEntries(people().map((p) => [p.id, p.name]));
    const can = F.canUpdate(f, ctx.me);
    send(res, 200, layout(ctx, 'Follow-up', `<h1>Follow-up: ${esc(f.contact_name)} (${esc(f.company)})</h1>
    <p>Scored <span class="pill ${f.category}">${f.score}</span> on ${esc(fmtDateTime(f.first_clicked_at))} · Owner ${esc(f.owner_name)} · Due ${L.shortDate(f.due_on)} · Status <strong data-testid="fu-status">${fuStatus(f.status)}</strong></p>
    <blockquote>${esc(f.comment || '(no comment)')}</blockquote>
    <h2>Notes</h2><ul data-testid="fu-notes">${f.notes.map((n) => `<li>${esc(fmtDateTime(n.at))} · ${esc(pmap[n.by] || n.by)}: ${esc(n.text)}</li>`).join('') || '<li class="muted">No notes yet</li>'}</ul>
    ${can ? `<form method="post" action="/follow-ups/${f.id}" class="filters"><label>Status<select name="status" data-testid="fu-new-status">${F.CLOSE_STATUSES.map((s) => `<option value="${s}">${fuStatus(s)}</option>`).join('')}</select></label>
      <label>Note<input name="note" size="50" required data-testid="fu-note-input"></label><button data-testid="fu-save">Save</button></form>` : `<p class="muted" data-testid="fu-readonly">${f.status === 'cancelled' ? 'This follow-up was cancelled because the score changed.' : `Only ${esc(f.owner_name)} or an admin can update this follow-up.`}</p>`}`));
  });
  route('POST', /^\/follow-ups\/([\w-]+)$/, async (ctx, res, m) => {
    const f = db.prepare('SELECT * FROM follow_up WHERE id=?').get(m[1]); if (!f) return notFound(ctx, res);
    if (!F.canUpdate(f, ctx.me)) return forbidden(ctx, res, 'Only the follow-up owner or an admin can update it.');
    const err = F.validateUpdate(ctx.body.status, ctx.body.note);
    if (err) { if (ctx.wantsJson) return json(res, 400, { error: err }); return redirect(res, `/follow-ups/${f.id}`, err); }
    const notes = JSON.parse(f.notes || '[]'); notes.push({ at: clock.now().toISOString(), by: ctx.me.id, text: String(ctx.body.note).trim() });
    db.prepare('UPDATE follow_up SET status=?, notes=? WHERE id=?').run(ctx.body.status, JSON.stringify(notes), f.id);
    event(ctx.me.id, 'follow_up.updated', { follow_up_id: f.id, from: f.status, to: ctx.body.status, note: String(ctx.body.note).trim() });
    if (ctx.wantsJson) return json(res, 200, { ok: true });
    return redirect(res, `/follow-ups/${f.id}`, `Marked ${fuStatus(ctx.body.status)}.`);
  });

  // ---- tags (R7) ----
  const tagNames = () => Object.fromEntries(tagsAll().map((t) => [t.id, t.name]));
  A.themeCountsFor = (rows) => F.themeCounts(rows, tagNames());
  A.setThemeCounts((rows) => {
    const tc = A.themeCountsFor(rows);
    return `<div class="card" data-testid="themes" style="margin-top:10px"><strong>Theme counts</strong> (responses per tag, in this view): ${tc.map((t) => `<span class="pill" data-testid="theme" data-tag="${esc(t.name)}">${esc(t.name)} ${t.count}</span>`).join(' ') || '<span class="muted">No tagged responses</span>'}</div>`;
  });
  A.setTagForm((r, tags) => `<form method="post" action="/responses/${r.id}/tags" class="inline" data-testid="tag-form"><select name="tag_id" data-testid="tag-select">${tags.filter((t) => !r.tagIds.includes(t.id)).map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select><button class="secondary" name="action" value="add" data-testid="tag-add">Tag</button></form>`);
  route('POST', /^\/responses\/([\w-]+)\/tags$/, async (ctx, res, m) => {
    const r = db.prepare('SELECT * FROM response WHERE id=?').get(m[1]); if (!r) return notFound(ctx, res);
    const t = db.prepare('SELECT * FROM tag WHERE id=?').get(ctx.body.tag_id); if (!t) return redirect(res, ctx.referer || '/responses', 'Pick a tag.');
    let ids = JSON.parse(r.tags || '[]');
    if (ctx.body.action === 'remove') ids = ids.filter((x) => x !== t.id); else if (!ids.includes(t.id)) ids.push(t.id);
    db.prepare('UPDATE response SET tags=? WHERE id=?').run(JSON.stringify(ids), r.id);
    event(ctx.me.id, ctx.body.action === 'remove' ? 'response.untagged' : 'response.tagged', { response_id: r.id, tag_id: t.id });
    if (ctx.wantsJson) return json(res, 200, { tags: ids });
    return redirect(res, ctx.referer || '/responses', `Tagged ${t.name}.`);
  });
  route('GET', '/tags', async (ctx, res) => {
    if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can manage tags.');
    const rows = A.allResponses(); const counts = Object.fromEntries(A.themeCountsFor(rows).map((t) => [t.id, t.count]));
    send(res, 200, layout(ctx, 'Tags', `<h1>Tags</h1><table><tr><th>Tag</th><th>Responses (all time)</th><th>Rename</th></tr>${tagsAll().map((t) => `<tr><td>${esc(t.name)}</td><td>${counts[t.id] || 0}</td><td><form method="post" action="/tags/${t.id}" class="inline"><input name="name" value="${esc(t.name)}"><button class="secondary">Rename</button></form></td></tr>`).join('')}</table>
    <h2>Add a tag</h2><form method="post" action="/tags" class="filters"><label>Name<input name="name" required data-testid="new-tag"></label><button>Add</button></form>`));
  });
  route('POST', '/tags', async (ctx, res) => {
    if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can manage tags.');
    const name = String(ctx.body.name || '').trim(); if (!name) return redirect(res, '/tags', 'Name required.');
    if (db.prepare('SELECT 1 FROM tag WHERE name=?').get(name)) return redirect(res, '/tags', 'That tag exists.');
    const tid = D.id('t'); db.prepare('INSERT INTO tag (id,name) VALUES (?,?)').run(tid, name); event(ctx.me.id, 'tag.created', { tag_id: tid, name });
    return redirect(res, '/tags', `Tag ${name} added.`);
  });
  route('POST', /^\/tags\/([\w-]+)$/, async (ctx, res, m) => {
    if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can manage tags.');
    const name = String(ctx.body.name || '').trim(); const t = db.prepare('SELECT * FROM tag WHERE id=?').get(m[1]); if (!t || !name) return notFound(ctx, res);
    if (db.prepare('SELECT 1 FROM tag WHERE name=? AND id<>?').get(name, t.id)) return redirect(res, '/tags', 'That name is taken.');
    db.prepare('UPDATE tag SET name=? WHERE id=?').run(name, t.id); event(ctx.me.id, 'tag.renamed', { tag_id: t.id, from: t.name, to: name });
    return redirect(res, '/tags', 'Renamed.');
  });

  // ---- Monday digest (section 10) ----
  hooks.jobSteps.push((now, actor) => {
    const zone = tz(); const parts = L.partsIn(now, zone); const date = L.localDate(now, zone);
    if (!F.digestTimeReached(parts)) return 'Digest: not due (Mondays from 09:00).';
    if (db.prepare("SELECT 1 FROM event WHERE type='digest.sent' AND json_extract(data,'$.date')=?").get(date)) return `Digest: already sent for ${date}.`;
    const wk = F.lastWeek(date);
    const rows = A.allResponses().filter((r) => { const d = L.localDate(new Date(r.first_clicked_at), zone); return d >= wk.from && d <= wk.to; });
    const result = L.nps(rows);
    const overdue = followUps().filter((f) => F.isOverdue(f, date));
    const subject = F.digestSubject(result, overdue.length);
    const body = [`Last week (${L.shortDate(wk.from)} to ${L.shortDate(wk.to)}): ${result.count ? `NPS ${result.nps} from ${result.count} responses (${result.promoters} promoters, ${result.passives} passives, ${result.detractors} detractors)` : 'No responses'}.`, '',
      `Overdue follow-ups (${overdue.length}):`, ...overdue.map((f) => `- ${f.contact_name} (${f.company}) scored ${f.score}, owner ${f.owner_name}, due ${L.shortDate(f.due_on)}`)].join('\n');
    const admins = people().filter((p) => p.role === 'admin' && p.active);
    for (const a of admins) A.notify('digest', a.email, subject, body);
    event(actor, 'digest.sent', { date, to: admins.map((a) => a.email), subject });
    return `Digest sent to ${admins.length} admin${admins.length === 1 ? '' : 's'}: ${subject}`;
  });
};

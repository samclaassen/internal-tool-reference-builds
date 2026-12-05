'use strict';
// Phase 3: item review (R5), completion (section 7) and the daily reminder job (R4).
const { reminderDue, shortLabel } = require('./schedule');

module.exports = (app) => {
  const { on, db, E, nowIso, today, esc, send, redirect, readBody, parseForm, notify, event, settings, clientById, itemsOf, withRequest, setReviewControls, DEV } = app;
  const jobHooks = app.jobHooks || (app.jobHooks = []);

  const reviewable = (r) => ['sent', 'in_progress', 'submitted'].includes(r.status);
  setReviewControls((me, r, it) => {
    if (!reviewable(r) || it.review === 'accepted') return '';
    const hasContent = E.isDoneForClient({ ...it, review: 'answered' }, it.fileCount);
    if (!hasContent) return '';
    return `<div class="row" style="margin-top:8px"><form method="post" action="/requests/${r.number}/items/${it.id}/accept"><button data-testid="accept">Accept</button></form>
    <form method="post" action="/requests/${r.number}/items/${it.id}/changes" class="row"><input name="comment" placeholder="What needs to change?" aria-label="Comment for ${esc(it.label)}" style="min-width:300px" data-testid="changes-comment"><button class="secondary" data-testid="request-changes">Request changes</button></form></div>`;
  });

  const back = (res, r, q) => redirect(res, `/requests/${r.number}${q}`);

  on('POST', '/requests/:num/items/:iid/accept', withRequest(async (req, res, p, url, me, r) => {
    await readBody(req);
    const it = itemsOf(r.id).find((i) => i.id === p.iid);
    if (!it) return back(res, r, '?err=' + encodeURIComponent('No such item.'));
    if (!reviewable(r)) return back(res, r, '?err=' + encodeURIComponent('This request is not open for review.'));
    if (!E.isDoneForClient({ ...it, review: 'answered' }, it.fileCount)) return back(res, r, '?err=' + encodeURIComponent('There is nothing to accept yet.'));
    db.prepare("UPDATE items SET review = 'accepted', review_comment = NULL, updated_at = ? WHERE id = ?").run(nowIso(), it.id);
    event(r.id, me.id, 'item_accepted', { item: it.label });
    const prog = E.progress(itemsOf(r.id));
    if (prog.allAccepted) {
      db.prepare("UPDATE requests SET status = 'completed', completed_at = ? WHERE id = ?").run(nowIso(), r.id);
      event(r.id, me.id, 'completed', {});
      const c = clientById(r.client_id);
      notify('completed', c.contact_email, `All done: ${r.title}`, `Hello ${c.contact_name},\n\n${settings().firm_name} has accepted everything for ${r.title}. Thank you.`, r.id);
      return back(res, r, '?msg=' + encodeURIComponent('Accepted. Every required item is accepted, so the request is completed.'));
    }
    back(res, r, '?msg=' + encodeURIComponent('Accepted: ' + it.label));
  }));

  on('POST', '/requests/:num/items/:iid/changes', withRequest(async (req, res, p, url, me, r) => {
    const f = parseForm((await readBody(req)).buf);
    const it = itemsOf(r.id).find((i) => i.id === p.iid);
    const comment = (f.comment || '').trim();
    if (!it) return back(res, r, '?err=' + encodeURIComponent('No such item.'));
    if (!reviewable(r)) return back(res, r, '?err=' + encodeURIComponent('This request is not open for review.'));
    if (!comment) { res.statusCode = 400; return send(res, 400, `<!doctype html><meta charset="utf-8"><title>Refused</title><div role="alert" data-testid="refused">A comment is required to request changes.</div><p><a href="/requests/${r.number}">Back to ${r.number}</a></p>`); }
    db.prepare("UPDATE items SET review = 'changes_requested', review_comment = ?, updated_at = ? WHERE id = ?").run(comment, nowIso(), it.id);
    event(r.id, me.id, 'changes_requested', { item: it.label, comment });
    if (r.status === 'submitted') {
      db.prepare("UPDATE requests SET status = 'in_progress', submitted_at = NULL WHERE id = ?").run(r.id);
      event(r.id, 'system', 'status_changed', { to: 'in_progress' });
    }
    const c = clientById(r.client_id);
    notify('changes_requested', c.contact_email, `${settings().firm_name} asked about: ${shortLabel(it.label)}`, `Hello ${c.contact_name},\n\nAbout "${it.label}" in ${r.title}:\n\n${comment}\n\nOpen your link to update it: ${app.linkFor(r)}`, r.id);
    back(res, r, '?msg=' + encodeURIComponent('Changes requested; the client was emailed.'));
  }));

  // R4: the daily job (09:00 in production, by cron or a platform scheduler calling POST /jobs/daily).
  function runReminders() {
    const s = settings(); const t = today(); let sent = 0;
    for (const r of db.prepare("SELECT * FROM requests WHERE status IN ('sent','in_progress')").all()) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const fresh = db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id);
        if (!reminderDue(fresh, s, t)) { db.exec('COMMIT'); continue; }
        const todo = itemsOf(r.id).filter((i) => i.required && !E.isDoneForClient(i, i.fileCount));
        const c = clientById(r.client_id);
        db.prepare('UPDATE requests SET reminders_sent = reminders_sent + 1, last_reminded_on = ? WHERE id = ?').run(t, r.id);
        notify('reminder', c.contact_email, `Reminder: ${todo.length} ${todo.length === 1 ? 'item' : 'items'} still needed for ${r.title}`, `Hello ${c.contact_name},\n\n${settings().firm_name} still needs these for ${r.title} (due ${E.shortDate(r.due_on)}):\n${todo.map((i) => '- ' + i.label).join('\n')}\n\nOpen your link: ${app.linkFor(r)}`, r.id);
        event(r.id, 'system', 'reminder_sent', { number: fresh.reminders_sent + 1, items: todo.length });
        db.exec('COMMIT'); sent++;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
    return `${sent} ${sent === 1 ? 'reminder' : 'reminders'}`;
  }
  jobHooks.unshift(runReminders);

  on('POST', '/jobs/daily', async (req, res) => {
    await readBody(req);
    const secretOk = process.env.JOB_SECRET && req.headers['x-job-secret'] === process.env.JOB_SECRET;
    if (!DEV && !secretOk) return send(res, 403, 'Forbidden');
    const parts = jobHooks.map((fn) => fn());
    const summary = `Daily job ran for ${E.shortDate(today())}: ${parts.join(', ')}.`;
    event(null, 'system', 'daily_job', { summary });
    if ((req.headers.accept || '').includes('application/json')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ summary })); }
    const ref = req.headers.referer && new URL(req.headers.referer).pathname.startsWith('/requests/') ? new URL(req.headers.referer).pathname : '/';
    redirect(res, ref + '?msg=' + encodeURIComponent(summary));
  });
};

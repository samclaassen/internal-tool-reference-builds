'use strict';
// Phase 2: the client view (/r/<token>), access codes (R1), answers and uploads (R2), Submit.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseMultipart } = require('./multipart');
const { checkUpload, MAX_BYTES, UPLOAD_MESSAGE } = require('./uploads');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const CODE_MINUTES = 10, CODE_TRIES = 5;

module.exports = (app) => {
  const { on, db, E, DB, now, nowIso, today, esc, page, send, redirect, readBody, parseForm, notify, event, settings, clientById, staffById, itemsOf, filesOf, cookies, STORAGE } = app;

  const invalid = (res) => send(res, 404, page(null, 'Link not valid', `<h1>This link isn't valid</h1><p>Ask ${esc(settings().firm_name)} to send you a new link.</p>`, { client: true }));

  function requestForToken(token) {
    const r = db.prepare('SELECT * FROM requests WHERE token = ?').get(token);
    if (!r || r.token_revoked || r.status === 'cancelled' || r.status === 'draft') return null;
    if (r.status === 'completed' && r.completed_at) {
      const until = E.addDays(r.completed_at.slice(0, 10), settings().retention_days);
      if (today() >= until) return null; // past retention
    }
    return r;
  }
  function sessionFor(req, r) {
    const v = cookies(req)['cs_' + r.id];
    if (!v) return null;
    return db.prepare('SELECT * FROM client_sessions WHERE request_id = ? AND browser_token_hash = ?').get(r.id, sha(v));
  }
  const actor = (s) => 'client:' + s.id.slice(-4);
  const back = (res, r, q = '') => redirect(res, `/r/${r.token}${q}`);

  function codePage(r, msg, sent) {
    const c = clientById(r.client_id);
    const masked = c.contact_email.replace(/^(.)[^@]*/, '$1•••');
    return page(null, 'Enter your code', `<h1>${esc(r.title)}</h1><p>${esc(settings().firm_name)} has asked you for some documents. To keep them private, we email a 6-digit code to ${esc(c.contact_name)} at ${esc(masked)} the first time you open this link in a browser.</p>
    ${msg ? `<div class="alert ${msg.ok ? 'ok' : ''}" role="alert" data-testid="code-message">${esc(msg.text)}</div>` : ''}
    <form method="post" action="/r/${r.token}/code"><button class="secondary" data-testid="send-code">${sent ? 'Email me a new code' : 'Email me a code'}</button></form>
    <form method="post" action="/r/${r.token}/verify" class="card row"><label>6-digit code <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required data-testid="code-input"></label><button data-testid="verify-code">Continue</button></form>`, { client: true });
  }

  function clientPage(r, msg) {
    const items = itemsOf(r.id);
    const p = E.progress(items);
    const editable = ['sent', 'in_progress'].includes(r.status);
    const label = { empty: 'To do', answered: 'Done', accepted: 'Accepted', changes_requested: 'Changes requested' };
    const itemHtml = items.map((it) => {
      const files = filesOf(it.id);
      const done = E.isDoneForClient(it, it.fileCount);
      const state = it.review === 'accepted' ? 'Accepted' : it.review === 'changes_requested' ? 'Changes requested' : done ? 'Done' : 'To do';
      const locked = !editable || it.review === 'accepted';
      let field = '';
      if (it.kind === 'files') {
        field = `${files.length ? `<ul>${files.map((f) => `<li><a href="/r/${r.token}/files/${f.id}">${esc(f.name)}</a> <span class="muted">${Math.ceil(f.size / 1024)} KB</span>${locked ? '' : ` <form method="post" action="/r/${r.token}/files/${f.id}/delete" style="display:inline"><button class="secondary" aria-label="Delete ${esc(f.name)}">Delete</button></form>`}</li>`).join('')}</ul>` : ''}
        ${locked ? '' : `<form method="post" action="/r/${r.token}/items/${it.id}/upload" enctype="multipart/form-data" class="row"><input type="file" name="file" multiple aria-label="Upload for ${esc(it.label)}" accept=".pdf,.jpg,.jpeg,.png,.heic,.csv,.xlsx,.docx"><button>Upload</button></form>`}`;
      } else {
        const val = esc(it.answer_text || '');
        const input = it.kind === 'long_text' ? `<textarea name="answer" rows="3" cols="50" aria-label="Answer for ${esc(it.label)}" ${locked ? 'disabled' : ''}>${val}</textarea>`
          : it.kind === 'choice' ? `<select name="answer" aria-label="Answer for ${esc(it.label)}" ${locked ? 'disabled' : ''}><option value="">Choose…</option>${it.options.map((o) => `<option ${it.answer_text === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
          : `<input name="answer" type="${it.kind === 'date' ? 'date' : 'text'}" value="${val}" aria-label="Answer for ${esc(it.label)}" ${locked ? 'disabled' : ''} style="min-width:280px">`;
        field = `<form method="post" action="/r/${r.token}/items/${it.id}/answer" class="row">${input}${locked ? '' : '<button>Save</button>'}</form>`;
      }
      return `<div class="card" data-testid="citem-${it.position}"><div class="row" style="justify-content:space-between"><b>${esc(it.label)}${it.required ? '' : ' <span class="muted">(optional)</span>'}</b><span class="badge" data-testid="item-state">${state}</span></div>
      <div class="muted">${esc(it.help_text)}</div>${it.review === 'changes_requested' && it.review_comment ? `<div class="alert" data-testid="staff-comment">${esc(settings().firm_name)}: ${esc(it.review_comment)}</div>` : ''}${field}</div>`;
    }).join('');
    const status = { sent: 'Not started', in_progress: 'In progress', submitted: `Submitted ${E.shortDate(r.submitted_at)}. ${settings().firm_name} is reviewing it.`, completed: `All done ${E.shortDate(r.completed_at)}. Thank you.` }[r.status];
    return page(null, r.title, `<p class="muted" data-testid="firm">${esc(settings().firm_name)} · ${esc(clientById(r.client_id).name)}</p><h1>${esc(r.title)}</h1>
    <div class="row"><span>Due ${E.shortDate(r.due_on)}</span><span class="badge" data-testid="client-status">${esc(status)}</span></div>
    <div class="card"><b data-testid="client-progress">${p.clientText}</b> <span class="muted">required items</span><div class="bar" style="width:100%"><span style="width:${p.total ? Math.round(p.done / p.total * 100) : 0}%"></span></div></div>
    ${msg ? `<div class="alert ${msg.ok ? 'ok' : ''}" role="alert" data-testid="client-message">${esc(msg.text)}</div>` : ''}
    ${itemHtml}
    ${editable ? `<form method="post" action="/r/${r.token}/submit" class="card"><p class="muted">${p.allDone ? 'Everything required is done. Submit when you are ready; you can still be asked for changes.' : `Submit becomes available when every required item is done (${p.total - p.done} to go).`}</p><button data-testid="submit" ${p.allDone ? '' : 'disabled'}>Submit</button></form>` : ''}`, { client: true });
  }

  const MSG = { saved: { ok: true, text: 'Saved.' }, uploaded: { ok: true, text: 'Uploaded.' }, deleted: { ok: true, text: 'File deleted.' }, submitted: { ok: true, text: 'Submitted. Thank you.' } };

  on('GET', '/r/:token', (req, res, p, url) => {
    const r = requestForToken(p.token);
    if (!r) return invalid(res);
    if (!sessionFor(req, r)) {
      const sentNote = url.searchParams.get('code') === 'sent' ? { ok: true, text: 'We emailed a 6-digit code. It works once, within 10 minutes.' } : null;
      return send(res, 200, codePage(r, url.searchParams.get('err') ? { text: url.searchParams.get('err') } : sentNote, !!url.searchParams.get('code')));
    }
    const m = url.searchParams.get('m'); const e = url.searchParams.get('err');
    send(res, 200, clientPage(r, e ? { text: e } : MSG[m] || null));
  });

  on('POST', '/r/:token/code', async (req, res, p) => {
    await readBody(req);
    const r = requestForToken(p.token);
    if (!r) return invalid(res);
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    // A new code replaces any earlier unused one.
    db.prepare('UPDATE access_codes SET used_at = ? WHERE request_id = ? AND used_at IS NULL').run(nowIso(), r.id);
    db.prepare('INSERT INTO access_codes VALUES (?, ?, ?, ?, NULL, 0)').run(DB.id('ac'), r.id, sha(r.id + ':' + code), new Date(now() + CODE_MINUTES * 60000).toISOString());
    const c = clientById(r.client_id);
    notify('access_code', c.contact_email, `Your code for ${settings().firm_name}: ${code}`, `Your code is ${code}. It works once, within ${CODE_MINUTES} minutes.`, r.id);
    event(r.id, 'client', 'access_code_sent', { to: c.contact_email });
    back(res, r, '?code=sent');
  });

  on('POST', '/r/:token/verify', async (req, res, p) => {
    const f = parseForm((await readBody(req)).buf);
    const r = requestForToken(p.token);
    if (!r) return invalid(res);
    const err = (t) => send(res, 400, codePage(r, { text: t }, true));
    const code = (f.code || '').trim();
    const row = db.prepare('SELECT * FROM access_codes WHERE request_id = ? AND code_hash = ?').get(r.id, sha(r.id + ':' + code));
    const latest = db.prepare('SELECT * FROM access_codes WHERE request_id = ? ORDER BY expires_at DESC, rowid DESC LIMIT 1').get(r.id);
    if (row && row.used_at) return err('That code has already been used. Ask for a new code.');
    if (!latest || latest.used_at) return err('Ask for a new code.');
    if (latest.attempts >= CODE_TRIES) return err('Too many tries. Ask for a new code.');
    if (!row || row.id !== latest.id) {
      db.prepare('UPDATE access_codes SET attempts = attempts + 1 WHERE id = ?').run(latest.id);
      const left = CODE_TRIES - latest.attempts - 1;
      return err(left > 0 ? `That code isn't right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many tries. Ask for a new code.');
    }
    if (nowIso() > row.expires_at) return err('That code has expired. Ask for a new code.');
    db.prepare('UPDATE access_codes SET used_at = ? WHERE id = ?').run(nowIso(), row.id);
    const browser = crypto.randomBytes(24).toString('base64url');
    const sid = DB.id('cs');
    db.prepare('INSERT INTO client_sessions VALUES (?, ?, ?, ?)').run(sid, r.id, sha(browser), nowIso());
    event(r.id, 'client:' + sid.slice(-4), 'client_signed_in', {});
    redirect(res, `/r/${r.token}`, { 'set-cookie': `cs_${r.id}=${browser}; Path=/r/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 180}` });
  });

  // Every client action needs a valid link and a session for this request.
  function clientAction(fn, { needEditable = true } = {}) {
    return async (req, res, p, url) => {
      const r = requestForToken(p.token);
      if (!r) { req.resume(); return invalid(res); }
      const s = sessionFor(req, r);
      if (!s) { req.resume(); return send(res, 403, page(null, 'Code needed', `<div class="alert" role="alert">Open your link again and enter the code we email you.</div>`, { client: true })); }
      if (needEditable && !['sent', 'in_progress'].includes(r.status)) { req.resume(); return back(res, r, '?err=' + encodeURIComponent('This request has been submitted and can no longer be changed.')); }
      return fn(req, res, p, url, r, s);
    };
  }
  function itemFor(r, iid) { const it = db.prepare('SELECT * FROM items WHERE id = ? AND request_id = ?').get(iid, r.id); return it; }
  function touch(r, it, s, type, data) {
    db.prepare("UPDATE items SET review = 'answered', review_comment = NULL, updated_at = ? WHERE id = ?").run(nowIso(), it.id);
    event(r.id, actor(s), type, { item: it.label, ...data });
    if (r.status === 'sent') {
      db.prepare("UPDATE requests SET status = 'in_progress' WHERE id = ?").run(r.id);
      event(r.id, 'system', 'status_changed', { to: 'in_progress' });
    }
  }

  on('POST', '/r/:token/items/:iid/answer', clientAction(async (req, res, p, url, r, s) => {
    const f = parseForm((await readBody(req)).buf);
    const it = itemFor(r, p.iid);
    if (!it || it.kind === 'files') return back(res, r, '?err=' + encodeURIComponent('No such question.'));
    if (it.review === 'accepted') return back(res, r, '?err=' + encodeURIComponent('This item has been accepted and can no longer be changed.'));
    const answer = (f.answer || '').trim();
    const opts = JSON.parse(it.options || '[]');
    if (it.kind === 'choice' && answer && !opts.includes(answer)) return back(res, r, '?err=' + encodeURIComponent('Choose one of the options.'));
    if (it.kind === 'date' && answer && !/^\d{4}-\d{2}-\d{2}$/.test(answer)) return back(res, r, '?err=' + encodeURIComponent('Enter a date.'));
    db.prepare('UPDATE items SET answer_text = ? WHERE id = ?').run(answer || null, it.id);
    if (answer) touch(r, it, s, 'answered', { answer: answer.slice(0, 80) });
    else { db.prepare("UPDATE items SET review = 'empty', updated_at = ? WHERE id = ?").run(nowIso(), it.id); event(r.id, actor(s), 'answer_cleared', { item: it.label }); }
    back(res, r, '?m=saved');
  }));

  on('POST', '/r/:token/items/:iid/upload', clientAction(async (req, res, p, url, r, s) => {
    const it = itemFor(r, p.iid);
    const body = await readBody(req, MAX_BYTES + 256 * 1024);
    if (!it || it.kind !== 'files') return back(res, r, '?err=' + encodeURIComponent('No such upload area.'));
    if (it.review === 'accepted') return back(res, r, '?err=' + encodeURIComponent('This item has been accepted and can no longer be changed.'));
    if (body.over) { event(r.id, actor(s), 'upload_refused', { item: it.label, reason: 'too large' }); return send(res, 413, clientPage(r, { text: UPLOAD_MESSAGE })); }
    let parts;
    try { parts = parseMultipart(body.buf, req.headers['content-type']).filter((x) => x.filename); } catch { return send(res, 400, clientPage(r, { text: 'Upload failed, please try again' })); }
    if (!parts.length) return back(res, r, '?err=' + encodeURIComponent('Choose a file to upload.'));
    for (const part of parts) {
      const bad = checkUpload(part.filename, part.data.length);
      if (bad) { event(r.id, actor(s), 'upload_refused', { item: it.label, file: part.filename }); return send(res, 400, clientPage(r, { text: bad })); }
    }
    // Write every file to a temp name first; only rename and record once all are on disk, so nothing partial is saved.
    const written = [];
    try {
      for (const part of parts) {
        const key = DB.id('blob');
        const tmp = path.join(STORAGE, key + '.part');
        fs.writeFileSync(tmp, part.data);
        written.push({ part, key, tmp });
      }
      for (const w of written) fs.renameSync(w.tmp, path.join(STORAGE, w.key));
    } catch (e) {
      for (const w of written) { fs.rmSync(w.tmp, { force: true }); fs.rmSync(path.join(STORAGE, w.key), { force: true }); }
      return send(res, 500, clientPage(r, { text: 'Upload failed, please try again' }));
    }
    for (const w of written) {
      db.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?, NULL)').run(DB.id('fi'), it.id, w.part.filename, w.part.data.length, w.part.contentType || 'application/octet-stream', w.key, nowIso());
    }
    touch(r, it, s, 'file_uploaded', { files: parts.map((x) => x.filename).join(', ') });
    back(res, r, '?m=uploaded');
  }));

  on('POST', '/r/:token/files/:fid/delete', clientAction(async (req, res, p, url, r, s) => {
    await readBody(req);
    const f = db.prepare('SELECT files.*, items.request_id, items.review, items.label, items.kind, items.id AS iid FROM files JOIN items ON items.id = files.item_id WHERE files.id = ? AND files.deleted_at IS NULL').get(p.fid);
    if (!f || f.request_id !== r.id) return back(res, r, '?err=' + encodeURIComponent('No such file.'));
    if (f.review === 'accepted') return back(res, r, '?err=' + encodeURIComponent('This item has been accepted, so its files can no longer be deleted.'));
    db.prepare('DELETE FROM files WHERE id = ?').run(f.id); // a client's own wrong upload is removed outright (the event log keeps the record)
    fs.rmSync(path.join(STORAGE, f.storage_key), { force: true });
    const left = db.prepare('SELECT COUNT(*) n FROM files WHERE item_id = ?').get(f.iid).n;
    if (!left) db.prepare("UPDATE items SET review = 'empty', updated_at = ? WHERE id = ?").run(nowIso(), f.iid);
    event(r.id, actor(s), 'file_deleted', { item: f.label, file: f.name });
    back(res, r, '?m=deleted');
  }));

  on('GET', '/r/:token/files/:fid', clientAction((req, res, p, url, r) => {
    const f = db.prepare('SELECT files.*, items.request_id FROM files JOIN items ON items.id = files.item_id WHERE files.id = ? AND files.deleted_at IS NULL').get(p.fid);
    if (!f || f.request_id !== r.id) return send(res, 404, 'Not found');
    res.writeHead(200, { 'content-type': f.type, 'content-disposition': `attachment; filename="${f.name.replace(/"/g, '')}"` });
    fs.createReadStream(path.join(STORAGE, f.storage_key)).pipe(res);
  }, { needEditable: false }));

  on('POST', '/r/:token/submit', clientAction(async (req, res, p, url, r, s) => {
    await readBody(req);
    const prog = E.progress(itemsOf(r.id));
    if (r.status !== 'in_progress' || !prog.allDone) return back(res, r, '?err=' + encodeURIComponent(`Every required item must be done before you submit (${prog.clientText}).`));
    db.prepare("UPDATE requests SET status = 'submitted', submitted_at = ? WHERE id = ?").run(nowIso(), r.id);
    event(r.id, actor(s), 'submitted', {});
    const owner = staffById(r.owner_id); const c = clientById(r.client_id);
    notify('submitted', owner.email, `${c.name} submitted ${r.title}`, `${c.name} submitted ${r.title} (${r.number}). Review it: /requests/${r.number}`, r.id);
    back(res, r, '?m=submitted');
  }));
};

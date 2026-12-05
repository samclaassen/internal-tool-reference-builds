'use strict';
// Phase 4: zip download (R8), retention with its warning (R7), CSV export (section 12).
const fs = require('node:fs');
const path = require('node:path');
const { makeZip, safeName } = require('./zip');
const { retentionDates, toCsv } = require('./retention');

module.exports = (app) => {
  const { on, db, E, nowIso, today, send, notify, event, settings, clientById, staffById, itemsOf, filesOf, withRequest, staffOnly, STORAGE } = app;

  on('GET', '/requests/:num/download.zip', withRequest((req, res, p, url, me, r) => {
    const entries = [];
    const items = itemsOf(r.id).filter((i) => i.kind === 'files' && i.review === 'accepted');
    for (const it of items) {
      const files = filesOf(it.id);
      if (!files.length) continue;
      const folder = `${String(it.position).padStart(2, '0')} ${safeName(it.label)}/`;
      entries.push({ name: folder, data: Buffer.alloc(0) });
      const used = new Set();
      for (const f of files) {
        let n = safeName(f.name); let k = 2;
        while (used.has(n)) n = safeName(f.name).replace(/(\.[^.]*)?$/, ` (${k++})$1`);
        used.add(n);
        entries.push({ name: folder + n, data: fs.readFileSync(path.join(STORAGE, f.storage_key)) });
      }
    }
    event(r.id, me.id, 'downloaded_zip', { folders: entries.filter((e) => e.name.endsWith('/')).length });
    const c = clientById(r.client_id);
    res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${r.number} ${safeName(c.name)} accepted files.zip"` });
    res.end(makeZip(entries, new Date(app.now())));
  }));

  function runRetention() {
    const s = settings(); const t = today(); let warned = 0, deleted = 0;
    for (const r of db.prepare("SELECT * FROM requests WHERE status IN ('completed','cancelled')").all()) {
      const d = retentionDates(r, s);
      if (!d) continue;
      const live = db.prepare('SELECT files.* FROM files JOIN items ON items.id = files.item_id WHERE items.request_id = ? AND files.deleted_at IS NULL').all(r.id);
      if (!live.length) continue;
      if (t >= d.deleteOn) {
        for (const f of live) {
          db.prepare('UPDATE files SET deleted_at = ? WHERE id = ?').run(nowIso(), f.id);
          fs.rmSync(path.join(STORAGE, f.storage_key), { force: true });
        }
        event(r.id, 'system', 'files_deleted', { files: live.length, retention_days: s.retention_days });
        deleted += live.length;
      } else if (t >= d.warnOn) {
        const already = db.prepare("SELECT 1 FROM events WHERE request_id = ? AND type = 'retention_warning' AND json_extract(data, '$.delete_on') = ?").get(r.id, d.deleteOn);
        if (already) continue;
        const owner = staffById(r.owner_id);
        notify('retention_warning', owner.email, `Files for ${r.number} will be deleted on ${E.shortDate(d.deleteOn)}`, `${live.length} files for ${r.number} (${clientById(r.client_id).name}, ${r.title}) will be deleted on ${E.shortDate(d.deleteOn)}, ${s.retention_days} days after the request was ${r.status}. Answers and the history are kept. Download them first if you need them.`, r.id);
        event(r.id, 'system', 'retention_warning', { delete_on: d.deleteOn, files: live.length });
        warned++;
      }
    }
    return `${warned} retention ${warned === 1 ? 'warning' : 'warnings'}, ${deleted} ${deleted === 1 ? 'file' : 'files'} deleted`;
  }
  app.jobHooks.push(runRetention);

  on('GET', '/export.csv', staffOnly((req, res) => {
    const rows = [['number', 'client', 'title', 'owner', 'status', 'sent', 'submitted', 'completed', 'due', 'required items', 'done', 'accepted', 'reminders sent']];
    for (const r of db.prepare('SELECT * FROM requests ORDER BY number').all()) {
      const p = E.progress(itemsOf(r.id));
      rows.push([r.number, clientById(r.client_id).name, r.title, staffById(r.owner_id).name, r.status, (r.sent_at || '').slice(0, 10), (r.submitted_at || '').slice(0, 10), (r.completed_at || '').slice(0, 10), r.due_on, p.total, p.done, p.accepted, r.reminders_sent]);
    }
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="requests-${today()}.csv"` });
    res.end(toCsv(rows));
  }, true));
};

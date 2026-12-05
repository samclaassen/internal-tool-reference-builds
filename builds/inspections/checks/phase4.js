const fs = require('fs');
const L = require('./lib');
const { BASE, tid, assert } = L;

function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const [head, ...rest] = rows.filter((r) => r.length > 1 || r[0]);
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

async function download(page, buttonId) {
  const [dl] = await Promise.all([page.waitForEvent('download'), tid(page, buttonId).click()]);
  const p = await dl.path();
  return { name: dl.suggestedFilename(), rows: parseCsv(fs.readFileSync(p, 'utf8')) };
}

module.exports = {
  checks: [
    {
      text: "Sites shows October's audit scores: Riverside 89%, Harbor 95%, Hilltop 100%, and Riverside's open action count.",
      async run(page) {
        await L.signInAs(page, 'dana');
        await page.goto(BASE + '/sites');
        const got = {};
        for (const [id, want] of [['s_riverside', '89%'], ['s_harbor', '95%'], ['s_hilltop', '100%']]) {
          const latest = (await tid(page, `site-latest-${id}-t_audit`).innerText()).replace(/\s+/g, ' ').trim();
          const oct = await tid(page, `trend-${id}-t_audit-2026-10`).getAttribute('data-score');
          assert(latest.includes(want), `${id} latest audit "${latest}" (want ${want})`);
          assert(oct + '%' === want, `${id} October trend ${oct}`);
          got[id] = latest;
        }
        const open = (await tid(page, 'site-open-actions-s_riverside').innerText()).replace(/\s+/g, ' ').trim();
        const openCount = Number(await tid(page, 'site-open-actions-s_riverside').getAttribute('data-count'));
        await page.goto(BASE + '/actions?site=s_riverside&status=open');
        const actual = await page.locator('[data-testid^="action-row-"][data-status="open"]').count();
        assert(openCount === 1 && actual === 1, `Riverside open actions: Sites ${openCount}, Actions ${actual}`);
        return `Sites (Dana): latest Monthly store audit Riverside "${got.s_riverside}", Harbor "${got.s_harbor}", Hilltop "${got.s_hilltop}"; October 2026 trend cells 89 / 95 / 100. Riverside open actions "${open}" (count ${openCount}), matching the Actions screen (A-0032).`;
      },
    },
    {
      text: "The actions export for October lists A-0031 and A-0032 with their status and priority, and the inspections export shows Harbor's Oct 14 checklist as missed.",
      async run(page) {
        await L.signInAs(page, 'dana');
        await page.goto(BASE + '/export');
        await tid(page, 'export-site').selectOption('');
        await tid(page, 'export-from').fill('2026-10-01');
        await tid(page, 'export-to').fill('2026-10-31');
        const acts = await download(page, 'export-actions-button');
        const a31 = acts.rows.find((r) => r.Number === 'A-0031');
        const a32 = acts.rows.find((r) => r.Number === 'A-0032');
        assert(a31 && a32, 'actions CSV rows: ' + acts.rows.map((r) => r.Number));
        assert(a31.Status === 'done' && a31.Priority === 'high', 'A-0031 ' + JSON.stringify(a31));
        assert(a32.Status === 'open' && a32.Priority === 'normal', 'A-0032 ' + JSON.stringify(a32));
        await page.goto(BASE + '/export');
        await tid(page, 'export-from').fill('2026-10-01');
        await tid(page, 'export-to').fill('2026-10-31');
        const ins = await download(page, 'export-inspections-button');
        const h14 = ins.rows.filter((r) => r.Site === 'Harbor' && /Daily opening checklist/.test(r.Template) && /2026-10-14/.test(r.Due || ''));
        assert(h14.length === 1, 'Harbor Oct 14 rows: ' + JSON.stringify(h14));
        assert(/missed/i.test(h14[0].Status), 'Harbor Oct 14 status ' + h14[0].Status);
        return `Export page, Oct 1-31, all sites. ${acts.name}: A-0031 ${a31.Question} priority ${a31.Priority}, status ${a31.Status}; A-0032 ${a32.Question} priority ${a32.Priority}, status ${a32.Status} (${acts.rows.length} rows). ${ins.name}: ${h14[0].Number} Daily opening checklist at Harbor, due ${h14[0].Due}, status ${h14[0].Status} (${ins.rows.length} rows).`;
      },
    },
    {
      text: 'Signed in as Sam, the export is refused.',
      async run(page) {
        await L.signInAs(page, 'sam');
        const link = await tid(page, 'nav-export').count();
        const pg = await page.goto(BASE + '/export');
        const st = pg.status();
        const msg = await page.locator('[data-testid="error-message"], [data-testid="error-box"]').allInnerTexts();
        const r1 = await page.request.get(`${BASE}/export/actions.csv?from=2026-10-01&to=2026-10-31`);
        const r2 = await page.request.get(`${BASE}/export/inspections.csv?from=2026-10-01&to=2026-10-31`);
        assert(link === 0, 'Sam sees the Export link');
        assert(st === 403 && r1.status() === 403 && r2.status() === 403, `statuses ${st} ${r1.status()} ${r2.status()}`);
        const body = await r1.text();
        assert(!body.includes('A-0031'), 'refusal leaks data');
        return `Sam has no Export link; opening /export -> ${st} ("${msg.join(' ').trim()}"); direct GET /export/actions.csv -> ${r1.status()}, /export/inspections.csv -> ${r2.status()}.`;
      },
    },
  ],
};

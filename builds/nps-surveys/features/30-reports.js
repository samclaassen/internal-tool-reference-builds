'use strict';
module.exports = (A) => {
  const { db, L, route, layout, send, forbidden, esc, tz, thisMonth, people, tagsAll, allResponses, sendsByMonth, monthStats, filterResponses, FEATURES } = A;
  FEATURES.reports = true;

  // Export rows (section 12). Same categories and NPS as every screen (R2).
  function exportCsv(rows) {
    const header = ['date', 'contact', 'company', 'plan', 'owner', 'score', 'category', 'comment', 'tags', 'follow-up status'];
    const zone = tz();
    return L.toCsv(header, rows.map((r) => [L.localDate(new Date(r.first_clicked_at), zone), `${r.contact_name} <${r.contact_email}>`, r.company, r.plan, r.owner_name, r.score, r.category, r.comment || '', r.tagNames.join('; '), r.follow_up_status ? r.follow_up_status.replace('_', ' ') : '']));
  }
  A.exportCsv = exportCsv;
  route('GET', '/export.csv', async (ctx, res) => {
    if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can export responses.');
    const rows = filterResponses(ctx.query);
    A.event(ctx.me.id, 'responses.exported', { filters: ctx.query, rows: rows.length });
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="responses${ctx.query.month ? '-' + ctx.query.month : ''}.csv"` });
    res.end(exportCsv(rows));
  });

  route('GET', '/reports', async (ctx, res) => {
    const responses = allResponses(); const sends = sendsByMonth(); const cur = thisMonth();
    const month = /^\d{4}-\d{2}$/.test(ctx.query.month || '') ? ctx.query.month : L.shiftMonth(cur, -1);
    const months = [...Array(12)].map((_, i) => L.shiftMonth(cur, i - 11));
    const trend = months.map((k) => monthStats(k, responses, sends));
    const inMonth = responses.filter((r) => r.month === month);
    const pmap = Object.fromEntries(people().map((p) => [p.id, p.name]));
    const seg = (keyFn, labelFn) => {
      const g = new Map(); for (const r of inMonth) { const k = keyFn(r) || ''; if (!g.has(k)) g.set(k, []); g.get(k).push(r); }
      return [...g.entries()].map(([k, rs]) => ({ key: k, label: labelFn(k), ...L.nps(rs) })).sort((a, b) => a.label.localeCompare(b.label));
    };
    const byPlan = seg((r) => r.plan, (k) => k || '(no plan)');
    const byOwner = seg((r) => r.account_owner_id, (k) => pmap[k] || '(no owner)');
    const total = L.nps(inMonth);
    const segTable = (id, title, rows) => `<h2>${title}</h2><table data-testid="${id}"><tr><th>${title.replace('NPS by ', '')}</th><th>NPS</th><th>Responses</th><th>Promoters</th><th>Passives</th><th>Detractors</th></tr>
      ${rows.map((s) => `<tr data-testid="${id}-row" data-key="${esc(s.label)}"><td>${esc(s.label)}</td><td data-testid="nps">${s.count ? s.nps : 'No responses'}</td><td data-testid="count">${s.count}</td><td>${s.promoters}</td><td>${s.passives}</td><td>${s.detractors}</td></tr>`).join('')}
      <tr data-testid="${id}-total"><th>Total</th><th>${total.count ? total.nps : 'No responses'}</th><th data-testid="count">${total.count}</th><th>${total.promoters}</th><th>${total.passives}</th><th>${total.detractors}</th></tr></table>`;
    const tags = tagsAll(); const six = months.slice(-6);
    const themeRows = tags.map((t) => ({ t, counts: six.map((k) => responses.filter((r) => r.month === k && r.tagIds.includes(t.id)).length) })).filter((x) => x.counts.some(Boolean));
    const monthSel = `<form class="filters" method="get"><label>Month<select name="month" data-testid="report-month">${months.slice().reverse().map((k) => `<option value="${k}" ${k === month ? 'selected' : ''}>${L.monthLabel(k)}</option>`).join('')}</select></label><button data-testid="report-go">Show</button>
      ${ctx.me.role === 'admin' ? `<a class="btn secondary" href="/export.csv?month=${month}" data-testid="export-month">Export ${L.monthLabel(month)} (CSV)</a>` : ''}</form>`;
    send(res, 200, layout(ctx, 'Reports', `<h1>Reports</h1>
    <h2>NPS by month</h2><table data-testid="report-trend"><tr><th>Month</th><th>NPS</th><th>Responses</th><th>Surveys sent</th><th>Response rate</th></tr>
    ${trend.map((s) => `<tr data-testid="report-trend-row" data-month="${s.key}"><td>${L.monthLabel(s.key)}</td><td data-testid="nps">${s.count ? s.nps : 'No responses'}</td><td>${s.count}</td><td>${s.sent}</td><td>${s.rate != null ? s.rate + '%' : '—'}</td></tr>`).join('')}</table>
    <h2 style="margin-top:28px">Segments for ${L.monthLabel(month)}</h2>${monthSel}
    ${segTable('by-plan', 'NPS by plan', byPlan)}${segTable('by-owner', 'NPS by account owner', byOwner)}
    <p class="muted">Plan and account owner are the ones the customer had when they first answered.</p>
    <h2>Theme counts by month</h2><table data-testid="themes-by-month"><tr><th>Tag</th>${six.map((k) => `<th>${L.monthLabel(k)}</th>`).join('')}</tr>
    ${themeRows.map((x) => `<tr data-testid="theme-row" data-tag="${esc(x.t.name)}"><td>${esc(x.t.name)}</td>${x.counts.map((c, i) => `<td data-month="${six[i]}">${c}</td>`).join('')}</tr>`).join('') || '<tr><td>No tagged responses</td></tr>'}</table>`));
  });
};

import { route, db, requireStaff, page, send } from '../app.js';
import { h } from '../lib/html.js';
import { money } from '../lib/core.js';
import { today, settings } from '../lib/db.js';
import { localDateOf } from '../lib/dates.js';
import { dowDate, shortDate, addMonths } from '../lib/dates.js';
import { openByPriority, overdue, timeToComplete, pmCompliance, costs, workOrdersCsv, complianceCsv, parseRange } from '../lib/reports.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

route('GET', '/reports', (req, res, m, q) => {
  if (!requireStaff(req, res, 'admin')) return;
  const t = today(db);
  const [from, to] = parseRange(db, q); const ym = from.slice(0, 7);
  const months = Array.from({ length: 12 }, (_, i) => addMonths(t.slice(0, 7) + '-01', -i).slice(0, 7));
  const pri = openByPriority(db), od = overdue(db), ttc = timeToComplete(db, 30), pm = pmCompliance(db, from, to), cost = costs(db, from, to);
  const body = `<h1>Reports</h1><form class="inline noprint" method="get" action="/reports"><label for="month" style="margin:0">Period</label><select id="month" name="month" data-testid="report-month">${months.map(x => `<option value="${x}" ${x === ym ? 'selected' : ''}>${monthName(x)}</option>`).join('')}</select><button class="sec">Show</button></form>
  <div class="grid" style="margin-top:12px"><div class="card"><h2 style="margin-top:0">Open by priority (now)</h2><span class="stat"><b data-testid="open-high">${pri.high}</b>High</span><span class="stat"><b data-testid="open-medium">${pri.medium}</b>Medium</span><span class="stat"><b data-testid="open-low">${pri.low}</b>Low</span></div>
  <div class="card"><h2 style="margin-top:0">Preventive maintenance compliance, ${monthName(ym)}</h2><span class="stat"><b data-testid="pm-compliance">${pm.pct == null ? '—' : pm.pct + '%'}</b>${pm.onTime} of ${pm.due} on time</span>
    <div class="muted">Preventive work orders due ${shortDate(from)} to ${shortDate(to)} completed on or before their due date.</div></div></div>
  <h2>Overdue (${od.length})</h2><table data-testid="overdue-list"><tbody>${od.map(w => `<tr><td><a href="/work-orders/${w.number}">${w.number}</a></td><td>${h(w.title)}</td><td>${h(w.assignee_name || 'Unassigned')}</td><td class="overdue">${w.days} day${w.days === 1 ? '' : 's'} overdue</td></tr>`).join('') || '<tr><td class="muted">None.</td></tr>'}</tbody></table>
  <h2>Average time to complete, last 30 days: <span data-testid="avg-ttc">${ttc.avg == null ? '—' : (Math.round(ttc.avg * 10) / 10) + ' days'}</span></h2>
  <p class="muted">Work completed ${dowDate(ttc.from)} to ${dowDate(ttc.to)}; days from created to completed.</p>
  <table data-testid="ttc"><thead><tr><th>Work order</th><th>Title</th><th>Created</th><th>Completed</th><th>Days</th></tr></thead><tbody>${ttc.rows.map(w => `<tr data-number="${w.number}"><td>${w.number}</td><td>${h(w.title)}</td><td>${shortDate(localDateOf(w.created_at, settings(db).time_zone))}</td><td>${shortDate(w.done_on)}</td><td data-testid="days">${w.days} day${w.days === 1 ? '' : 's'}</td></tr>`).join('')}</tbody></table>
  <div class="grid"><div><h2>Cost by location, ${monthName(ym)}</h2><table data-testid="cost-location"><thead><tr><th>Location</th><th>Time</th><th>Parts cost</th></tr></thead><tbody>${cost.locs.map(l => `<tr data-name="${h(l.name)}"><td>${h(l.name)}</td><td>${l.minutes} min</td><td data-testid="cost">${money(l.cents).replace(/\.00$/, l.cents ? '.00' : '')}</td></tr>`).join('')}</tbody></table></div>
  <div><h2>Cost by asset, ${monthName(ym)}</h2><table data-testid="cost-asset"><thead><tr><th>Asset</th><th>Time</th><th>Parts cost</th></tr></thead><tbody>${cost.assets.map(a => `<tr><td>${h(a.name)} <span class="muted">${h(a.location)}</span></td><td>${a.minutes} min</td><td>${money(a.cents)}</td></tr>`).join('')}</tbody></table></div></div>
  <p class="muted">Costs are parts for work orders created in the period; time is shown in minutes (no labor rate).</p>
  <h2>Export</h2><p><a class="btn" data-testid="export-wo" href="/reports/work-orders.csv?from=${from}&to=${to}">Work orders CSV, ${monthName(ym)}</a> <a class="btn" href="/reports/pm-compliance.csv?from=${from}&to=${to}">Preventive compliance CSV, ${monthName(ym)}</a></p>
  <form class="inline noprint" method="get" action="/reports/work-orders.csv"><label style="margin:0">Custom range</label><input type="date" name="from" value="${from}"><input type="date" name="to" value="${to}"><button class="sec">Export work orders</button></form>`;
  page(res, req, { title: 'Reports', active: 'reports', body });
});
const csv = (res, name, body) => send(res, 200, body, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` });
route('GET', '/reports/work-orders.csv', (req, res, m, q) => { if (!requireStaff(req, res, 'admin')) return; const [f, t] = parseRange(db, q); csv(res, `work-orders-${f}-to-${t}.csv`, workOrdersCsv(db, f, t)); });
route('GET', '/reports/pm-compliance.csv', (req, res, m, q) => { if (!requireStaff(req, res, 'admin')) return; const [f, t] = parseRange(db, q); csv(res, `pm-compliance-${f}-to-${t}.csv`, complianceCsv(db, f, t)); });

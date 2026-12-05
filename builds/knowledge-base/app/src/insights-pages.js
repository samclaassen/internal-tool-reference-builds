// Section 10, screens 6 and 10: Insights and Admin → Export. Both are admin-only: the routes in src/app.js
// call requireAdmin first, and these pages only read (R18).
import { html, raw } from './html.js';
import { formatDate, localDate } from './time.js';
import { insightsData, cardsCsvRows, toCsv, cardsCsvFilename } from './insights.js';
import { kb } from './card-ops.js';

export function createInsightScreens({ db, clock, reply, send }) {
  const day = (iso) => formatDate(localDate(Date.parse(iso), clock.timeZone()), clock.today());
  const ofText = (s) => `${s.verified} of ${s.total} verified (${s.percentText})`;

  function insightsPage(ctx) {
    const d = insightsData(db, clock);
    const body = html`<h1>Insights</h1>
<h2>Verification score</h2>
<p class="score" id="score-overall"><strong>${d.score.percentText}</strong> · ${ofText(d.score)}</p>
<table class="list" id="score-by-collection">
<thead><tr><th>Collection</th><th>Verified</th><th>Score</th></tr></thead>
<tbody>${d.byCollection.map((c) => html`<tr data-collection="${c.name}">
  <td data-label="Collection">${c.name}</td>
  <td data-label="Verified">${c.verified} of ${c.total}</td>
  <td data-label="Score">${c.percentText}</td>
</tr>`)}</tbody>
</table>

<h2>Needs review</h2>
${d.needsReview.length ? html`<div id="needs-review">${d.needsReview.map((g) => html`<section class="panel" data-owner="${g.ownerName}">
  <h3 style="margin:0 0 .4rem">${g.ownerName}${g.inactive ? raw(' <span class="inactive">(inactive)</span>') : ''} <span class="muted">(${g.cards.length})</span></h3>
  <ul class="plain">${g.cards.map((c) => html`<li data-card="${kb(c.number)}"><a href="/cards/${c.number}">${kb(c.number)} ${c.title}</a> <span class="muted">· ${c.collectionName}</span><br><span class="trust-text">${c.reason}</span></li>`)}</ul>
</section>`)}</div>` : html`<p class="muted">Every published card is verified.</p>`}

<h2>Searches with no results</h2>
<p class="muted">The last 30 days. Who searched is never recorded.</p>
${d.noResults.length ? html`<table class="list" id="no-results">
<thead><tr><th>Search</th><th>Searches</th><th>Last searched</th></tr></thead>
<tbody>${d.noResults.map((r) => html`<tr data-query="${r.query}">
  <td data-label="Search">${r.query}</td>
  <td data-label="Searches">${r.count}</td>
  <td data-label="Last searched">${day(r.last)}</td>
</tr>`)}</tbody>
</table>` : html`<p class="muted">No searches without results in the last 30 days.</p>`}`;
    return reply(ctx, 200, {
      title: 'Insights', active: 'insights', body,
      json: {
        score: d.score,
        by_collection: d.byCollection,
        needs_review: d.needsReview.map((g) => ({ owner: g.ownerName, inactive: g.inactive, cards: g.cards })),
        no_results: d.noResults.map((r) => ({ query: r.query, count: r.count, last: r.last, last_text: day(r.last) })),
      },
    });
  }

  function exportPage(ctx, adminNav) {
    const today = clock.today();
    const count = db.prepare('SELECT COUNT(*) AS n FROM card').get().n;
    const body = html`<h1>Admin</h1>
${adminNav('export')}
<h2>Export</h2>
<div class="panel">
  <p><strong>Cards CSV</strong>: one row per card in any status (${count} ${count === 1 ? 'card' : 'cards'}), ordered by number, with its trust, owner, review dates, open flags, tags and alternate questions.</p>
  <p><a class="button" id="cards-csv" href="/admin/export/cards.csv" download="${cardsCsvFilename(today)}">Cards CSV</a> <span class="muted">${cardsCsvFilename(today)}</span></p>
  <p class="muted">Timestamps are UTC (2026-10-13T14:00:00Z); dates are in the team time zone (${clock.timeZone()}).</p>
</div>`;
    return reply(ctx, 200, { title: 'Admin · Export', active: 'admin', body });
  }

  function cardsCsv(ctx) {
    const csv = toCsv(cardsCsvRows(db, clock));
    return send(ctx.res, 200, 'text/csv', csv, {
      'content-disposition': `attachment; filename="${cardsCsvFilename(clock.today())}"`,
    });
  }

  return { insightsPage, exportPage, cardsCsv };
}

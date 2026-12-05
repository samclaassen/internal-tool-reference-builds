// Section 10, screen 1: Search (home), with Recently changed when the box is empty.
import { html, raw } from './html.js';
import { formatDate, localDate } from './time.js';
import { displayQuery } from './search.js';
import { runSearch, recentlyChanged } from './search-ops.js';
import { kb } from './card-ops.js';

export function createSearchScreens({ db, clock, reply }) {
  const day = (iso) => formatDate(localDate(Date.parse(iso), clock.timeZone()), clock.today());

  function trustBlock(c) {
    if (!c.trust) return '';
    const badge = c.trust === 'verified'
      ? html`<span class="badge verified">Verified</span>`
      : html`<span class="badge unverified">Unverified</span>`;
    return html`${badge}${c.dueSoon ? html` <span class="badge soon">Due soon</span>` : ''} <span class="trust-text">${c.trustText}</span>`;
  }

  /** "KB-104 Who approves software purchases? · Tue 13 Oct · Sam Okafor · Added the $500 yearly limit" */
  function recentLine(r) {
    return `${kb(r.number)} ${r.title} · ${day(r.published_at)} · ${r.author_name} · ${r.version === 1 ? 'Published' : r.change_note}`;
  }

  /**
   * GET / and GET /?q=…: a submitted search (the box sends q) runs the search and logs it (R14);
   * with an empty box the page shows Recently changed and writes nothing (R18).
   */
  function home(ctx) {
    const q = ctx.url.searchParams.get('q');
    const shown = displayQuery(q);
    const form = html`<form class="search" method="get" action="/" role="search">
  <label for="q" class="visually-hidden">Search the knowledge base</label>
  <input id="q" type="search" name="q" value="${shown}" placeholder="Ask a question, e.g. how do I connect to the VPN?" maxlength="500" autocomplete="off"${shown ? '' : raw(' autofocus')}>
  <button type="submit">Search</button>
</form>`;

    if (!shown) {
      const recent = recentlyChanged(db, ctx.person);
      const body = html`<h1>Search</h1>
${form}
<h2>Recently changed</h2>
${recent.length ? html`<ul class="cards" id="recently-changed">${recent.map((r) => html`<li data-card="${kb(r.number)}" data-version="${r.version}"><a href="/cards/${r.number}">${kb(r.number)} ${r.title}</a> <span class="muted">· ${day(r.published_at)} · ${r.author_name} · ${r.version === 1 ? 'Published' : r.change_note}</span></li>`)}</ul>`
    : html`<p class="muted">No published cards yet.</p>`}`;
      return reply(ctx, 200, {
        title: 'Search', active: 'search', body,
        json: { query: '', recently_changed: recent.map((r) => ({ number: r.number, version: r.version, line: recentLine(r) })) },
      });
    }

    // HEAD requests read the page without counting as a submitted search.
    const result = runSearch(db, clock, ctx.person, q, { log: ctx.req.method === 'GET' });
    let summary;
    if (result.message) summary = html`<p class="muted" id="search-message">${result.message}</p>`;
    else if (!result.results.length) summary = html`<p id="search-message">No cards match "${shown}".</p>`;
    else if (result.total > result.results.length) summary = html`<p class="muted" id="search-message">The best ${result.results.length} of ${result.total} matching cards.</p>`;
    else summary = html`<p class="muted" id="search-message">${result.total === 1 ? '1 card matches' : `${result.total} cards match`} "${shown}".</p>`;

    const body = html`<h1>Search</h1>
${form}
${summary}
${result.results.length ? html`<ul class="cards" id="results">${result.results.map(({ card: c, score }) => html`<li data-card="${kb(c.number)}" data-score="${score}">
  <a href="/cards/${c.number}"><strong>${kb(c.number)} ${c.title}</strong></a> <span class="muted">· ${c.collectionName}</span><br>
  ${trustBlock(c)}<br>
  <span class="muted">Updated ${day(c.updatedAt)}</span>
</li>`)}</ul>` : ''}`;
    const message = result.message || (result.results.length ? '' : `No cards match "${shown}".`);
    return reply(ctx, 200, {
      title: `Search: ${shown}`, active: 'search', body,
      json: {
        query: shown,
        terms: result.terms,
        message,
        total: result.total,
        results: result.results.map(({ card: c, score }) => ({
          number: c.number, title: c.title, collection: c.collectionName, score,
          trust: c.trust, trust_text: c.trustText, updated: `Updated ${day(c.updatedAt)}`,
        })),
      },
    });
  }

  return { home };
}

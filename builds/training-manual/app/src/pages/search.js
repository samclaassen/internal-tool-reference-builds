'use strict';
// Screen 3: Search across the published subjects I can see (R7 is applied on the server).
const { search, parseQuery, MAX_QUERY } = require('../search');
const { h, slug, layout } = require('../views');

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Escape text and wrap every occurrence of a term in <mark>.
function highlight(text, terms) {
  if (!terms.length) return h(text);
  const re = new RegExp(`(${terms.map(escapeRe).join('|')})`, 'gi');
  return String(text).split(re).map((part, i) => (i % 2 ? `<mark>${h(part)}</mark>` : h(part))).join('');
}

function searchForm(q, autofocus) {
  return `<form method="get" action="/search" class="row" role="search" data-testid="search-form">
    <label for="search-q" class="inline" style="font-weight:600">Search</label>
    <input type="search" id="search-q" name="q" value="${h(q)}" maxlength="${MAX_QUERY}" placeholder="e.g. grinder"
      style="flex:1;min-width:10rem;padding:.5rem;border:1px solid #c9c6bd;border-radius:6px;font:inherit"${autofocus ? ' autofocus' : ''} data-testid="search-input">
    <button type="submit" data-testid="search-submit">Search</button>
  </form>`;
}

function searchPage(ctx, req) {
  const q = (req.query.get('q') || '').slice(0, MAX_QUERY);
  const { text, terms } = parseQuery(q);
  const results = text ? search(ctx, req.person, text) : [];
  const stepHits = results.reduce((n, r) => n + r.steps.length, 0);

  const list = results.map(({ subject, titleMatch, steps }) => {
    const k = slug(subject.title);
    const kind = subject.kind === 'policy' ? `Policy, version ${subject.version}` : 'Process';
    const stepItems = steps.map((st) => `<li data-testid="search-result-${k}-step-${st.n}" data-subject="${h(subject.id)}" data-subject-title="${h(subject.title)}"
        data-step="${st.n}" data-step-title="${h(st.title)}" style="margin:.4rem 0">
        <a href="/subjects/${h(subject.id)}?step=${st.n}" data-testid="search-link-${k}-step-${st.n}">Step ${st.n}: ${highlight(st.title, terms)}</a>
        <div class="muted" data-testid="search-snippet">${highlight(st.snippet, terms)}</div></li>`).join('');
    return `<div class="card" data-testid="search-result-${k}" data-subject="${h(subject.id)}" data-title-match="${titleMatch ? 1 : 0}" data-steps="${steps.length}">
      <h2 style="margin:0"><a href="/subjects/${h(subject.id)}" data-testid="search-subject-link-${k}">${highlight(subject.title, terms)}</a></h2>
      <div class="muted">${h(kind)}${steps.length ? ` · ${steps.length} matching step${steps.length === 1 ? '' : 's'}` : ''}</div>
      ${stepItems ? `<ul style="padding-left:1.2rem;margin:.5rem 0 0">${stepItems}</ul>` : ''}</div>`;
  }).join('');

  let body;
  if (!text) {
    body = '<p class="muted" data-testid="search-hint">Search the titles and text of every published subject you can read.</p>';
  } else if (!results.length) {
    body = `<p class="card" data-testid="search-empty">Nothing matches “${h(text)}” in the subjects you can read.</p>`;
  } else {
    body = `<p class="muted" data-testid="search-count" data-subjects="${results.length}" data-steps="${stepHits}">${results.length} subject${results.length === 1 ? '' : 's'},
      ${stepHits} matching step${stepHits === 1 ? '' : 's'} for “${h(text)}”.</p>${list}`;
  }
  return layout(ctx, req, {
    title: text ? `Search: ${text}` : 'Search',
    body: `<h1>Search</h1><div class="card">${searchForm(text, !text)}</div>${body}`,
  });
}

function register(r) {
  r.get('/search', searchPage);
}

module.exports = { register, searchForm, highlight };

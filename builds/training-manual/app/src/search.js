'use strict';
// Section 9, screen 3: search across the published subjects the person can see (R7).
// Matches subject titles and each step's title and text (Markdown stripped). For policies the
// text searched is the current published version, the same text the reader shows.
const m = require('./model');

const MAX_QUERY = 200;
const MAX_TERMS = 10;
const SNIPPET = 160;

// Markdown to plain text, enough for matching and snippets.
function plainText(md) {
  return String(md || '')
    .replace(/\r\n?/g, '\n')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/(^|[^\w])[*_]([^*_\s][^*_]*)[*_](?!\w)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseQuery(q) {
  const text = String(q || '').slice(0, MAX_QUERY).trim();
  const terms = [...new Set(text.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, MAX_TERMS);
  return { text, terms };
}

const has = (hay, term) => hay.toLowerCase().includes(term);

// Published subjects the person can see: admins every published subject; others those assigned
// to them, open to everyone, or owned by them (canReadSubject, section 9 screen 3 + R7).
function searchableSubjects(ctx, person) {
  return ctx.db.prepare("SELECT * FROM subject WHERE status = 'published' ORDER BY title COLLATE NOCASE").all()
    .filter((s) => m.canReadSubject(ctx, person, s));
}

// A short piece of text around the first match.
function snippet(text, terms) {
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  if (text.length <= SNIPPET) return text;
  const start = Math.max(0, (at === -1 ? 0 : at) - 50);
  const end = Math.min(text.length, start + SNIPPET);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

/**
 * Returns [{ subject, titleMatch, steps: [{ n, title, snippet }] }], best first.
 * A subject's title matches when it contains every term. A step matches when every term appears
 * in the subject title, the step title or the step text, and at least one appears in the step itself.
 */
function search(ctx, person, q) {
  const { terms } = parseQuery(q);
  if (!terms.length) return [];
  const results = [];
  for (const subject of searchableSubjects(ctx, person)) {
    const titleMatch = terms.every((t) => has(subject.title, t));
    const steps = [];
    m.subjectSteps(ctx, subject).forEach((st, i) => {
      const body = plainText(st.body);
      const own = `${st.title} ${body}`;
      if (!terms.some((t) => has(own, t))) return;
      if (!terms.every((t) => has(own, t) || has(subject.title, t))) return;
      steps.push({ n: i + 1, title: st.title, snippet: snippet(body, terms) });
    });
    if (titleMatch || steps.length) results.push({ subject, titleMatch, steps });
  }
  results.sort((a, b) => (b.titleMatch - a.titleMatch) || (b.steps.length - a.steps.length)
    || a.subject.title.localeCompare(b.subject.title));
  return results;
}

module.exports = { search, searchableSubjects, plainText, parseQuery, snippet, MAX_QUERY };

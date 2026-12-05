// R5: similar posts are suggested by matching title words before posting.
const STOP = new Set(`a an the to for of in on and or with without please add adding support supports be is are it its
i we you my our your me us allow allows ability able option options feature features new make let lets have has get
more from at by as so can could would should will want need like just some any all into via also`.split(/\s+/));

function stem(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function titleWords(text) {
  return [...new Set(
    String(text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 2 && !STOP.has(w))
      .map(stem)
  )];
}

function wordsMatch(q, t) {
  if (q === t) return true;
  if (q.length >= 3 && t.startsWith(q)) return true; // still typing: "expo" -> "export"
  if (t.length >= 4 && q.startsWith(t)) return true; // "exporting" -> "export"
  return false;
}

// candidates: [{ title, votes, ... }]. Returns those sharing at least one title word,
// best match first (more shared words, then more votes).
export function rankSimilar(query, candidates, limit = 5) {
  const q = titleWords(query);
  if (q.length === 0) return [];
  const scored = [];
  for (const c of candidates) {
    const t = titleWords(c.title);
    const score = q.filter((qw) => t.some((tw) => wordsMatch(qw, tw))).length;
    if (score > 0) scored.push({ c, score });
  }
  scored.sort((a, b) => b.score - a.score || (b.c.votes ?? 0) - (a.c.votes ?? 0) || a.c.number - b.c.number);
  return scored.slice(0, limit).map((s) => s.c);
}

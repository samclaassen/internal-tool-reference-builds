// A small, safe Markdown renderer for card bodies (R16): paragraphs, line breaks, bold, italics,
// bulleted and numbered lists, inline code, and http or https links. Everything else, including raw HTML,
// is shown as text: the input is escaped piece by piece and only the tags below are ever added.
import { esc } from './html.js';

const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d{1,9}[.)]\s+(.*)$/;

export function renderMarkdown(src) {
  const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  let list = null; // { tag, items }

  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>\n')}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`);
    list = null;
  };

  for (const line of lines) {
    if (line.trim() === '') { flushPara(); flushList(); continue; }
    const b = BULLET.exec(line);
    const n = b ? null : NUMBERED.exec(line);
    if (b || n) {
      const tag = b ? 'ul' : 'ol';
      flushPara();
      if (list && list.tag !== tag) flushList();
      if (!list) list = { tag, items: [] };
      list.items.push((b || n)[1]);
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return out.join('\n');
}

const LINK = /\[([^\]\n]+)\]\((https?:\/\/[^\s()<>"]+)\)|(https?:\/\/[^\s<>"]+)/g;

/** Inline Markdown: code spans first (nothing inside them is formatted), then links, then bold and italics. */
export function inline(text) {
  const parts = String(text).split(/(`[^`\n]+`)/);
  return parts.map((part, i) => (i % 2 === 1 ? `<code>${esc(part.slice(1, -1))}</code>` : links(part))).join('');
}

function links(text) {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    let url = m[2] || m[3];
    let trailing = '';
    if (m[3]) {
      // A bare URL doesn't take trailing punctuation from the sentence.
      const t = /[.,;:!?)]+$/.exec(url);
      if (t) { trailing = t[0]; url = url.slice(0, -t[0].length); }
    }
    out += emphasis(esc(text.slice(last, m.index)));
    const label = m[1] ? emphasis(esc(m[1])) : esc(url);
    out += `<a href="${esc(url)}" rel="noopener noreferrer">${label}</a>${esc(trailing)}`;
    last = m.index + m[0].length;
  }
  return out + emphasis(esc(text.slice(last)));
}

/** Bold and italics on already escaped text (escaping never produces * or _). */
function emphasis(s) {
  return s
    .replace(/\*\*(?=\S)([^*]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?=\S)([^_]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/\*(?=\S)([^*]*?\S)\*/g, '<em>$1</em>')
    .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>');
}

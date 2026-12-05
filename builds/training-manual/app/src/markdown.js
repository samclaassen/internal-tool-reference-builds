'use strict';
// Small, safe Markdown renderer: everything is escaped first, then a known subset is turned into HTML.
// Supports headings, paragraphs, bulleted and numbered lists, quotes, bold, italic, code, links,
// images, and YouTube / Vimeo / Loom links on a line of their own as embedded video.

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// URLs arrive already HTML-escaped; only http(s) and site-relative URLs are allowed.
function safeUrl(url) {
  return /^(https?:\/\/|\/(?!\/))/i.test(url) ? url : null;
}

function videoEmbed(line) {
  const url = line.trim();
  let m = url.match(/^https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?(?:[^\s]*&(?:amp;)?)?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{6,})/i);
  if (m) return `https://www.youtube-nocookie.com/embed/${m[1]}`;
  m = url.match(/^https?:\/\/(?:www\.)?vimeo\.com\/(\d+)\/?$/i);
  if (m) return `https://player.vimeo.com/video/${m[1]}`;
  m = url.match(/^https?:\/\/(?:www\.)?loom\.com\/(?:share|embed)\/([\w]+)/i);
  if (m) return `https://www.loom.com/embed/${m[1]}`;
  return null;
}

function inline(raw) {
  const slots = [];
  const keep = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  let s = escapeHtml(raw);
  s = s.replace(/`([^`]+)`/g, (_, code) => keep(`<code>${code}</code>`));
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, url) => (safeUrl(url) ? keep(`<img src="${url}" alt="${alt}" loading="lazy">`) : m));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, url) => (safeUrl(url) ? keep(`<a href="${url}" target="_blank" rel="noopener">${text}</a>`) : m));
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\w*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[Number(i)]);
}

function renderMarkdown(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  let list = null; // { tag, items }
  let quote = [];
  const flushPara = () => { if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; };
  const flushList = () => { if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; };
  const flushQuote = () => { if (quote.length) out.push(`<blockquote>${quote.map(inline).join('<br>')}</blockquote>`); quote = []; };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };

  for (const line of lines) {
    let m;
    if (!line.trim()) { flushAll(); continue; }
    if ((m = line.match(/^(#{1,4})\s+(.*)$/))) {
      flushAll();
      const level = Math.min(m[1].length + 2, 6); // step titles are h2, so "#" becomes h3
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
      continue;
    }
    const embed = videoEmbed(line);
    if (embed) {
      flushAll();
      out.push(`<div class="video"><iframe src="${escapeHtml(embed)}" title="Embedded video" allowfullscreen loading="lazy"></iframe></div>`);
      continue;
    }
    if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) {
      flushPara(); flushQuote();
      if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; }
      list.items.push(m[1]);
      continue;
    }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flushPara(); flushQuote();
      if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; }
      list.items.push(m[1]);
      continue;
    }
    if ((m = line.match(/^>\s?(.*)$/))) {
      flushPara(); flushList();
      quote.push(m[1]);
      continue;
    }
    flushList(); flushQuote();
    para.push(line.trim());
  }
  flushAll();
  return out.join('\n');
}

module.exports = { renderMarkdown, escapeHtml, videoEmbed };

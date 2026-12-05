export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// Tiny Markdown: headings, paragraphs, bullet lists. Escapes everything first.
export function md(text) {
  const out = [];
  let list = false;
  for (const raw of String(text || '').split('\n')) {
    const line = esc(raw);
    if (/^- /.test(raw)) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${line.slice(2)}</li>`); continue; }
    if (list) { out.push('</ul>'); list = false; }
    const h = raw.match(/^(#{1,3}) (.*)$/);
    if (h) out.push(`<h${h[1].length + 1}>${esc(h[2])}</h${h[1].length + 1}>`);
    else if (raw.trim()) out.push(`<p>${line}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('\n');
}

export const CSS = `
*{box-sizing:border-box} body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#1d2430;background:#f6f7f9}
a{color:#1f5fbf} header.top{background:#16324f;color:#fff;padding:10px 24px;display:flex;gap:18px;align-items:center;flex-wrap:wrap}
header.top a{color:#dbe7f5;text-decoration:none} header.top a.on{color:#fff;font-weight:600;border-bottom:2px solid #8fc1ff}
header.top .brand{font-weight:700;color:#fff;margin-right:8px} header.top .who{margin-left:auto;font-size:13px;color:#cfe0f2}
.devbar{background:#fff7d6;border-bottom:1px solid #ead98a;padding:6px 24px;font-size:13px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.devbar form{display:inline-flex;gap:6px;align-items:center;margin:0} .devbar select,.devbar input{font-size:13px;padding:2px 4px}
main{padding:24px;max-width:1180px;margin:0 auto} h1{font-size:24px;margin:0 0 16px} h2{font-size:18px;margin:24px 0 10px}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #dde2e8} th,td{text-align:left;padding:9px 12px;border-bottom:1px solid #e8ecf0;vertical-align:top}
th{background:#f0f3f6;font-size:13px;color:#4a5563;font-weight:600} .muted{color:#6b7480;font-size:13px}
button,.btn{background:#1f5fbf;color:#fff;border:0;border-radius:6px;padding:7px 14px;font-size:14px;cursor:pointer;text-decoration:none;display:inline-block}
button.secondary,.btn.secondary{background:#e6ebf1;color:#1d2430} button.danger{background:#b3261e}
input,select,textarea{font:inherit;padding:6px 8px;border:1px solid #c4ccd6;border-radius:6px} textarea{width:100%;min-height:160px}
form.stack label{display:block;margin:10px 0 4px;font-weight:600;font-size:13px} .card{background:#fff;border:1px solid #dde2e8;border-radius:8px;padding:16px 18px;margin-bottom:16px}
.flash{background:#e7f4ea;border:1px solid #a9d5b4;padding:8px 12px;border-radius:6px;margin-bottom:14px} .error{background:#fdecea;border:1px solid #f1aaa4;padding:8px 12px;border-radius:6px;margin-bottom:14px}
.pill{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;background:#e6ebf1} .pill.arrived{background:#d9f0de} .pill.cancelled{background:#f6d7d4} .pill.no_show{background:#f3e5c2}
.doc{background:#fffdf6;border:1px solid #e9e1c4;padding:4px 16px;border-radius:6px} .row{display:flex;gap:12px;flex-wrap:wrap;align-items:end}
.count{font-size:13px;color:#4a5563;margin-left:8px;font-weight:400}
@media (max-width:600px){main{padding:14px} table{font-size:13px} th,td{padding:7px 6px} header.top{padding:8px 12px;gap:10px}}
`;

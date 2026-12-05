export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2430;background:#f6f7f9}
a{color:#1f5fbf}header{background:#1d2a3a;color:#fff;padding:10px 20px;display:flex;gap:18px;align-items:center;flex-wrap:wrap}
header a{color:#dfe8f5;text-decoration:none}header a.on{color:#fff;font-weight:600;border-bottom:2px solid #7fb0ff}
header .brand{font-weight:700;color:#fff;margin-right:8px}header .me{margin-left:auto;color:#b9c6d8;font-size:14px}
main{padding:20px;max-width:1400px;margin:0 auto}h1{font-size:22px;margin:4px 0 14px}h2{font-size:17px;margin:20px 0 8px}
.dev{background:#fff7df;border-bottom:1px solid #ecd9a0;padding:6px 20px;font-size:13px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.dev form{display:inline-flex;gap:6px;align-items:center;margin:0}.dev b{color:#7a5a00}
table{border-collapse:collapse;background:#fff;width:100%}th,td{border-bottom:1px solid #e3e6eb;padding:7px 9px;text-align:left;vertical-align:top}
th{font-size:13px;color:#5a6575;font-weight:600;background:#fafbfc}
.card{background:#fff;border:1px solid #e3e6eb;border-radius:8px;padding:14px 16px;margin-bottom:14px}
.err{background:#fdecec;border:1px solid #f2b8b8;color:#8a1f1f;padding:9px 12px;border-radius:6px;margin:8px 0}
.ok{background:#e9f7ee;border:1px solid #b5e0c3;color:#1c5a32;padding:9px 12px;border-radius:6px;margin:8px 0}
.muted{color:#6b7684;font-size:13px}button,.btn{background:#1f5fbf;color:#fff;border:0;border-radius:6px;padding:6px 12px;font:inherit;cursor:pointer;text-decoration:none;display:inline-block}
button.secondary{background:#e8edf4;color:#1d2430}button.danger{background:#b3261e}
input,select,textarea{font:inherit;padding:5px 7px;border:1px solid #c9d0da;border-radius:5px}
label{display:block;margin:8px 0 3px;font-size:13px;color:#4a5564}
.tabs{display:flex;gap:6px;margin:10px 0}.tabs a{padding:6px 12px;border-radius:6px;background:#e8edf4;text-decoration:none;color:#1d2430}.tabs a.on{background:#1f5fbf;color:#fff}
.grid{display:grid;background:#fff;border:1px solid #e3e6eb;border-radius:8px;overflow:hidden}
.grid .h{font-size:11px;color:#6b7684;padding:4px 0 4px 3px;border-left:1px solid #eef0f3;white-space:nowrap}
.grid .rn{padding:8px 10px;font-weight:600;border-top:1px solid #e3e6eb;font-size:14px}.grid .rn small{display:block;font-weight:400;color:#6b7684;font-size:12px}
.grid .slot{border-top:1px solid #e3e6eb;border-left:1px solid #f1f3f6;min-height:54px;display:block}
.grid a.slot:hover{background:#eaf2ff}.grid .past{background:#f7f8fa}
.bk{margin:4px 1px;border-radius:5px;padding:4px 6px;font-size:12px;line-height:1.25;overflow:hidden;z-index:2;background:#d7e6ff;border:1px solid #9cbcf0;color:#11325f}
.bk.checked_in{background:#d6f2df;border-color:#8fcfa5;color:#134d28}.bk.released{background:repeating-linear-gradient(45deg,#f3f3f3,#f3f3f3 6px,#e9e9e9 6px,#e9e9e9 12px);border-color:#d5d5d5;color:#777}
.bk.block{background:#ffe4cc;border-color:#f1b27c;color:#6e3a0b}
.pill{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;background:#e8edf4}
.display{max-width:760px;margin:30px auto;background:#fff;border-radius:14px;padding:28px;border:1px solid #e3e6eb}
.display h1{font-size:34px}.display .status{font-size:24px;margin:12px 0 18px}.display.free{border-top:10px solid #2e9d5b}.display.busy{border-top:10px solid #c0392b}.display.pending{border-top:10px solid #e0a106}
.row{display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end}
@media (max-width:700px){main{padding:12px}header{gap:10px;padding:10px 12px}table{font-size:13px}}
`;

export function page({ title, user, nav, body, dev, devBar, current }) {
  const links = (nav || []).map(([href, label]) => `<a href="${href}" class="${current === href ? 'on' : ''}">${esc(label)}</a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Room Booking</title><style>${CSS}</style></head><body>
${dev ? devBar : ''}
<header><span class="brand">Room Booking</span>${links}${user ? `<span class="me" data-testid="me">${esc(user.name)}${user.role === 'admin' ? ' (admin)' : ''} · <a href="/signout">Sign out</a></span>` : ''}</header>
<main>${body}</main></body></html>`;
}

export function bare(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

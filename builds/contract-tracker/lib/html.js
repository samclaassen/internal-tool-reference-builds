'use strict';
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function money(cents) {
  if (!cents) return '—';
  return '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

const CSS = `
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1d2433;background:#f5f6f8}
a{color:#1f5fbf;text-decoration:none}a:hover{text-decoration:underline}
header.top{background:#16233b;color:#fff;display:flex;align-items:center;gap:22px;padding:0 24px;height:54px;flex-wrap:wrap}
header.top .brand{font-weight:700;letter-spacing:.2px}header.top nav a{color:#cdd6e6;margin-right:16px}header.top nav a.on{color:#fff;font-weight:600}
header.top .me{margin-left:auto;font-size:14px;color:#cdd6e6}
.devbar{background:#fff7d6;border-bottom:1px solid #ecd98a;padding:6px 24px;font-size:13px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
.devbar form{display:flex;gap:6px;align-items:center;margin:0}.devbar select,.devbar input{font-size:13px;padding:2px 4px}
main{max-width:1240px;margin:0 auto;padding:22px 24px 60px}
h1{font-size:24px;margin:0 0 14px}h2{font-size:17px;margin:22px 0 10px}
.card{background:#fff;border:1px solid #e1e5ec;border-radius:8px;padding:16px 18px;margin-bottom:16px}
table{width:100%;border-collapse:collapse;background:#fff}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #e8ebf0;vertical-align:top}
th{font-size:12px;text-transform:uppercase;letter-spacing:.4px;color:#5b6577;background:#fafbfc}
td.num,th.num{text-align:right}
.pill{display:inline-block;font-size:12px;padding:1px 8px;border-radius:10px;background:#eef1f5;color:#394357}
.pill.warn{background:#fff1d6;color:#8a5a00}.pill.bad{background:#fde3e1;color:#a3261b}.pill.ok{background:#e2f4e6;color:#1d6b30}.pill.conf{background:#ece4fb;color:#5a3a9a}
.err{background:#fde3e1;color:#a3261b;padding:8px 12px;border-radius:6px;margin-bottom:12px}
.msg{background:#e2f4e6;color:#1d6b30;padding:8px 12px;border-radius:6px;margin-bottom:12px}
form.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 18px}
form.grid label{display:flex;flex-direction:column;font-size:13px;color:#4b5568;gap:3px}
input,select,textarea{font:inherit;padding:6px 8px;border:1px solid #c9d0db;border-radius:6px;background:#fff}
button{font:inherit;padding:6px 14px;border-radius:6px;border:1px solid #1f5fbf;background:#1f5fbf;color:#fff;cursor:pointer}
button.secondary{background:#fff;color:#1f5fbf}
.filters{display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin-bottom:12px}.filters label{display:flex;flex-direction:column;font-size:12px;color:#5b6577}
.kv{display:grid;grid-template-columns:180px 1fr;gap:6px 14px}.kv div:nth-child(odd){color:#5b6577}
.cols{display:grid;grid-template-columns:2fr 1fr;gap:16px}
.muted{color:#6b7486;font-size:13px}
@media (max-width:760px){header.top{height:auto;padding:10px 14px;gap:8px}header.top nav a{margin-right:10px}main{padding:14px}.cols{grid-template-columns:1fr}form.grid{grid-template-columns:1fr}
 .hide-sm{display:none}.kv{grid-template-columns:1fr 1.4fr}table{font-size:13px}th,td{padding:6px}}
`;

module.exports = { esc, money, CSS };

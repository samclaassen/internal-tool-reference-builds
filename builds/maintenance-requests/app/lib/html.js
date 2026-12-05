export const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const DEV = process.env.NODE_ENV !== 'production';

const CSS = `
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2430;background:#f5f6f8}
a{color:#1f5fbf}header{background:#1d2b3a;color:#fff;padding:10px 16px;display:flex;flex-wrap:wrap;gap:6px 18px;align-items:center}
header .brand{font-weight:700;margin-right:8px}header a{color:#dbe6f5;text-decoration:none}header a.on{color:#fff;font-weight:600;border-bottom:2px solid #7fb2ff}
header .who{margin-left:auto;font-size:13px;color:#b8c6d8}main{max-width:1180px;margin:0 auto;padding:18px 16px 60px}
h1{font-size:22px;margin:4px 0 14px}h2{font-size:17px;margin:22px 0 8px}.card{background:#fff;border:1px solid #dde2ea;border-radius:8px;padding:14px 16px;margin-bottom:14px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #dde2ea;border-radius:8px;overflow:hidden}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #edf0f4;vertical-align:top}
th{font-size:12px;text-transform:uppercase;letter-spacing:.03em;color:#5b6676;background:#fafbfc}tr:last-child td{border-bottom:0}
.tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}.tabs a{padding:6px 12px;border-radius:16px;background:#e8ecf2;text-decoration:none;color:#2a3442;font-size:14px}.tabs a.on{background:#1f5fbf;color:#fff}
.pill{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;font-weight:600;background:#e8ecf2;color:#2a3442}
.p-high{background:#fde2e1;color:#a32019}.p-medium{background:#fff1cf;color:#7a5600}.p-low{background:#e3f1e6;color:#1e6b33}
.overdue{color:#b3261e;font-weight:600}.flag{color:#b3261e;font-weight:600}.muted{color:#6b7584;font-size:13px}
.err{background:#fde2e1;border:1px solid #f3b4b0;color:#8c1d16;padding:10px 12px;border-radius:6px;margin-bottom:12px}
.ok{background:#e3f1e6;border:1px solid #b5dbbf;color:#1e5b2e;padding:10px 12px;border-radius:6px;margin-bottom:12px}
label{display:block;font-size:13px;font-weight:600;margin:10px 0 4px}input,select,textarea{font:inherit;padding:8px 10px;border:1px solid #c5ccd6;border-radius:6px;width:100%;max-width:520px;background:#fff}
textarea{min-height:80px}button,.btn{font:inherit;padding:8px 14px;border-radius:6px;border:1px solid #1f5fbf;background:#1f5fbf;color:#fff;cursor:pointer;text-decoration:none;display:inline-block}
button.sec{background:#fff;color:#1f5fbf}form.inline{display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap;margin:4px 0}form.inline input,form.inline select{width:auto}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}@media(max-width:760px){.grid{grid-template-columns:1fr}th.hide-m,td.hide-m{display:none}header .who{margin-left:0}}
.dev{background:#fff7d6;border-bottom:1px solid #e6d37a;padding:6px 16px;font-size:13px;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center}
.dev form{display:inline-flex;gap:4px;align-items:center}.dev select,.dev input{width:auto;padding:3px 6px;font-size:13px}.dev button{padding:3px 8px;font-size:13px}
.qr{display:inline-block;text-align:center;border:1px dashed #9aa5b4;padding:10px;margin:6px;border-radius:6px;background:#fff;width:200px}.qr svg{width:160px;height:160px}
dl.kv{display:grid;grid-template-columns:130px 1fr;gap:4px 10px;margin:0}dl.kv dt{color:#5b6676;font-size:13px}dl.kv dd{margin:0}
.stat{display:inline-block;margin:0 18px 8px 0}.stat b{display:block;font-size:22px}
@media print{header,.dev,.noprint{display:none}}
`;

export function layout({ title, me, active = '', body, devBar = '' }) {
  const nav = me ? [
    ['/work-orders', 'Work orders', 'wo'], ['/requests', 'Requests', 'req'], ['/assets', 'Assets', 'assets'], ['/pm', 'Preventive', 'pm'],
    ...(me.role === 'admin' ? [['/reports', 'Reports', 'reports'], ['/templates', 'Checklists', 'templates'], ['/people', 'People', 'people'], ['/settings', 'Settings', 'settings'], ['/outbox', 'Outbox', 'outbox']] : []),
  ].map(([href, label, key]) => `<a href="${href}" class="${key === active ? 'on' : ''}">${label}</a>`).join('') : '';
  const who = me ? `<span class="who" data-testid="signed-in-as">${h(me.name)} · ${h(me.role)} <form method="post" action="/signout" style="display:inline"><button class="sec" style="padding:2px 8px;font-size:12px">Sign out</button></form></span>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)} · Maintenance</title><style>${CSS}</style></head>
<body>${devBar}<header><span class="brand">Juniper Kitchens Maintenance</span>${nav}${who}</header><main>${body}</main></body></html>`;
}

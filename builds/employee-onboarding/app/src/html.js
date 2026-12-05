// Tiny HTML templating: html`...` escapes every interpolated value unless it is raw().

class SafeHtml {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}

export const raw = (s) => new SafeHtml(String(s));

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderValue(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(renderValue).join('');
  return esc(v);
}

export function html(strings, ...values) {
  let out = strings[0];
  values.forEach((v, i) => { out += renderValue(v) + strings[i + 1]; });
  return new SafeHtml(out);
}

export function alertBox(messages) {
  const list = (Array.isArray(messages) ? messages : [messages]).filter(Boolean);
  if (!list.length) return '';
  if (list.length === 1) return html`<div class="alert" role="alert">${list[0]}</div>`;
  return html`<div class="alert" role="alert"><ul>${list.map((m) => html`<li>${m}</li>`)}</ul></div>`;
}

export function noticeBox(message) {
  return message ? html`<div class="notice" role="status">${message}</div>` : '';
}

export const CSS = `
*{box-sizing:border-box}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d232b;background:#f6f7f9}
a{color:#1f5fbf}
header{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1rem;padding:.75rem 1rem;background:#fff;border-bottom:1px solid #dde1e6}
header .brand{font-weight:700;text-decoration:none;color:#1d232b;margin-right:auto}
header nav{display:flex;flex-wrap:wrap;gap:.25rem .9rem}
header .who{font-weight:600}
header form{margin:0}
main{max-width:1000px;margin:0 auto;padding:1rem}
h1{font-size:1.5rem;margin:.5rem 0 1rem}
h2{font-size:1.2rem;margin:1.5rem 0 .5rem}
h3{font-size:1.05rem;margin:1rem 0 .5rem}
.alert{background:#fdecec;border:1px solid #e8a3a3;color:#7a1414;padding:.6rem .8rem;border-radius:6px;margin:0 0 1rem}
.alert ul{margin:0;padding-left:1.2rem}
.notice{background:#e9f6ee;border:1px solid #9fd3b1;color:#145a2e;padding:.6rem .8rem;border-radius:6px;margin:0 0 1rem}
.card{background:#fff;border:1px solid #dde1e6;border-radius:8px;padding:1rem;margin:0 0 1rem}
.muted{color:#5d6773}
.tag{display:inline-block;font-size:.8rem;padding:0 .45rem;border-radius:999px;background:#eef1f5;border:1px solid #d5dbe2;margin-left:.3rem;vertical-align:middle}
.tag.off{background:#fbeeee;border-color:#e5b8b8}
table{width:100%;border-collapse:collapse;background:#fff;margin:0 0 1rem}
th,td{text-align:left;padding:.45rem .55rem;border-bottom:1px solid #e6e9ee;vertical-align:top}
th{font-size:.85rem;color:#5d6773;font-weight:600}
td.actions form{display:inline}
form.stack{display:grid;gap:.6rem;max-width:560px}
form.stack label{display:grid;gap:.2rem;font-weight:600}
form.stack label.check{display:flex;gap:.4rem;align-items:center;font-weight:400}
input,select,textarea,button{font:inherit}
input[type=text],input[type=email],input[type=date],input[type=time],input[type=number],select,textarea{padding:.4rem .5rem;border:1px solid #c3cad3;border-radius:6px;background:#fff;width:100%}
button{padding:.4rem .8rem;border:1px solid #1f5fbf;background:#1f5fbf;color:#fff;border-radius:6px;cursor:pointer}
button.secondary{background:#fff;color:#1f5fbf}
button.danger{background:#fff;color:#a12020;border-color:#a12020}
button.link{background:none;border:none;color:#1f5fbf;padding:0;text-decoration:underline}
td.actions{min-width:9rem}
td.actions form,td.actions details{display:inline-block;margin:0 .3rem .3rem 0;vertical-align:top}
details.action summary{display:inline-block;padding:.4rem .8rem;border:1px solid #1f5fbf;color:#1f5fbf;border-radius:6px;cursor:pointer;list-style:none}
details.action[open]{display:block}
details.action form{display:grid;gap:.4rem;margin-top:.4rem}
.tag.overdue{background:#fdecec;border-color:#e8a3a3;color:#7a1414}
.tag.status-cancelled{background:#fbeeee;border-color:#e5b8b8}
.tag.status-completed{background:#e9f6ee;border-color:#9fd3b1}
.warning{background:#fff6e0;border:1px solid #e6c46a;color:#6b4e00;padding:.6rem .8rem;border-radius:6px;margin:0 0 1rem}
.check-in-note{margin-top:.3rem;padding:.3rem .5rem;background:#f3f0fb;border-left:3px solid #7a5cc0}
.card.cancelled{background:#fbeeee;border-color:#e5b8b8}
dl.facts{display:grid;grid-template-columns:max-content 1fr;gap:.25rem 1rem;margin:0 0 .75rem}
dl.facts dt{font-weight:600;color:#5d6773}
dl.facts dd{margin:0}
form.inline,form.filter{display:flex;flex-wrap:wrap;gap:.5rem;align-items:flex-end;margin:0 0 1rem}
form.inline input,form.filter select{width:auto}
fieldset{border:1px solid #dde1e6;border-radius:6px;display:grid;gap:.5rem}
.buttons{display:flex;gap:.5rem;flex-wrap:wrap}
pre.email-body{white-space:pre-wrap;font:inherit;font-size:.9rem;background:#f6f7f9;padding:.5rem;border-radius:6px}
ol.activity{padding-left:1.2rem}
#dev-tools{max-width:1000px;margin:2rem auto 1rem;padding:1rem;border:2px dashed #c9a227;background:#fffbea;border-radius:8px}
#dev-tools h2{margin-top:0;font-size:1rem}
#dev-tools form{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.4rem 0}
#dev-tools select,#dev-tools input{width:auto}
@media (max-width:640px){
  table thead{display:none}
  table,tbody,tr,td{display:block;width:100%}
  tr{border:1px solid #dde1e6;border-radius:8px;margin:0 0 .6rem;background:#fff}
  td{border:none;padding:.3rem .6rem}
  td[data-label]::before{content:attr(data-label) ": ";font-weight:600;color:#5d6773}
}
`;

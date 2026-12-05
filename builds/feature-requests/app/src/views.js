import { esc, STATUS_LABELS, STATUSES } from './util.js';
import { formatMrr, formatMoney } from './accounts.js';

const CSS = `
*{box-sizing:border-box}
body{margin:0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d2230;background:#f6f7f9}
a{color:#2953d6}
header.top{background:#fff;border-bottom:1px solid #e3e6ec}
header.top .in{max-width:880px;margin:0 auto;padding:14px 20px;display:flex;align-items:center;gap:18px;flex-wrap:wrap}
header.top .brand{font-weight:700;font-size:18px;color:#1d2230;text-decoration:none}
header.top nav{display:flex;gap:14px;align-items:center;flex:1}
header.top .who{display:flex;gap:10px;align-items:center;font-size:14px;color:#555}
main{max-width:880px;margin:0 auto;padding:24px 20px 60px}
h1{font-size:28px;margin:0 0 12px;line-height:1.2}
h2{font-size:18px;margin:28px 0 10px}
.btn,button{font:inherit;font-size:14px;border:1px solid #c9cfdb;background:#fff;color:#1d2230;border-radius:8px;padding:7px 14px;cursor:pointer;text-decoration:none;display:inline-block}
.btn.primary,button.primary{background:#2953d6;border-color:#2953d6;color:#fff}
button.link{border:0;background:none;color:#2953d6;padding:0;text-decoration:underline}
input[type=text],input[type=email],input[type=search],input[type=number],textarea,select{font:inherit;font-size:15px;border:1px solid #c9cfdb;border-radius:8px;padding:8px 10px;background:#fff}
textarea{width:100%;min-height:120px}
label{display:block;font-weight:600;margin:14px 0 6px}
.hint{color:#667085;font-size:13px}
.flash{border-radius:8px;padding:10px 14px;margin:0 0 16px;border:1px solid}
.flash.error{background:#fdecec;border-color:#f3b4b4;color:#8a1c1c}
.flash.ok{background:#eaf7ee;border-color:#a9dcb7;color:#1d5e2f}
.card{background:#fff;border:1px solid #e3e6ec;border-radius:12px;padding:18px 20px}
.filters{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 16px}
.filters input[type=search]{flex:1;min-width:180px}
ul.posts{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
ul.posts li{background:#fff;border:1px solid #e3e6ec;border-radius:12px;padding:12px 16px;display:flex;gap:16px;align-items:center}
.votebox{display:flex;flex-direction:column;align-items:center;min-width:64px;gap:4px}
.votebox .count{font-size:20px;font-weight:700}
.votebox button{padding:4px 10px;font-size:13px}
.votebox button[aria-pressed=true]{background:#2953d6;border-color:#2953d6;color:#fff}
.ptitle{font-weight:600;font-size:17px;text-decoration:none;color:#1d2230}
.ptitle:hover{text-decoration:underline}
.meta{font-size:13px;color:#667085;display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:4px}
.badge{display:inline-block;font-size:12px;font-weight:600;border-radius:999px;padding:2px 10px;background:#eef0f4;color:#3b4252}
.badge.planned{background:#e7eefe;color:#2448b8}
.badge.in_progress{background:#fff3dc;color:#8a5a00}
.badge.shipped{background:#e3f5e8;color:#1d6b35}
.badge.declined{background:#f4e6e6;color:#8a2b2b}
.badge.hidden{background:#333;color:#fff}
.postgrid{display:grid;grid-template-columns:1fr 200px;gap:20px}
@media(max-width:700px){.postgrid{grid-template-columns:1fr}}
.statusnote{background:#f3f5f9;border-left:3px solid #9aa6bf;padding:8px 12px;border-radius:4px;margin:12px 0}
.body{white-space:pre-wrap}
.comment{border-top:1px solid #eceef2;padding:10px 0}
.comment .who{font-weight:600;font-size:14px}
.teamtag{font-size:11px;background:#2953d6;color:#fff;border-radius:4px;padding:1px 6px;margin-left:6px}
.teamonly{margin-top:28px;border:2px dashed #9aa6bf;border-radius:12px;padding:14px 18px;background:#fbfcfe}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #eceef2;vertical-align:top}
.suggestions{list-style:none;padding:0;margin:8px 0 0}
.suggestions li{padding:6px 10px;border:1px solid #e3e6ec;border-radius:8px;margin-bottom:6px;background:#fff;font-size:14px}
pre.mail{white-space:pre-wrap;margin:0;font:13px/1.5 ui-monospace,Menlo,Consolas,monospace}
.devbar{background:#1d2230;color:#e8ebf2;font-size:13px}
.devbar .in{max-width:1100px;margin:0 auto;padding:8px 20px;display:flex;gap:16px;flex-wrap:wrap;align-items:center}
.devbar form{display:flex;gap:6px;align-items:center;margin:0}
.devbar select,.devbar input,.devbar button{font-size:12px;padding:3px 7px;border-radius:6px}
.devbar a{color:#9db6ff}
.devbar strong{color:#ffd166}
form.inline{display:inline;margin:0 0 0 6px}
button.small{font-size:12px}
.btn.small{font-size:12px;padding:4px 10px}
.hiddenitem{opacity:.6}
.actions{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin:12px 0}
.card.action{padding:12px 14px}
.card.action h3{margin:0 0 4px;font-size:15px}
.card.action select,.card.action textarea{width:100%}
.revenue{font-weight:700}
.adminnav{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 18px}
.adminnav a{padding:5px 12px;border-radius:999px;border:1px solid #c9cfdb;text-decoration:none;font-size:14px;background:#fff}
.adminnav a.on{background:#1d2230;border-color:#1d2230;color:#fff}
.roadmap{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}
@media(max-width:760px){.roadmap{grid-template-columns:1fr}}
.roadmap .col{background:#eef0f4;border-radius:12px;padding:12px}
.roadmap .col h2{margin:0 0 10px;font-size:16px;display:flex;justify-content:space-between}
.roadmap ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.roadmap li{background:#fff;border:1px solid #e3e6ec;border-radius:10px;padding:10px 12px}
.entry{margin-bottom:18px}
.entry h2{margin:0 0 4px;font-size:20px}
.picker{border:1px solid #e3e6ec;border-radius:8px;padding:8px 10px;background:#fff;max-height:260px;overflow:auto}
.picker label{font-weight:400;margin:4px 0;display:flex;gap:8px;align-items:center}
`;

const CLIENT_JS = `
(function(){
  function flash(msg, kind){
    var area = document.getElementById('flash-area');
    if(!area) return;
    area.innerHTML = '';
    var d = document.createElement('div');
    d.className = 'flash ' + (kind || 'error');
    d.setAttribute('data-testid', 'flash');
    d.setAttribute('role', kind === 'ok' ? 'status' : 'alert');
    d.textContent = msg;
    area.appendChild(d);
    area.scrollIntoView({block:'nearest'});
  }
  window.__flash = flash;
  document.addEventListener('submit', function(e){
    var f = e.target;
    if(!f.matches || !f.matches('form[data-vote-form]')) return;
    e.preventDefault();
    var btn = f.querySelector('[data-testid="vote-button"]');
    if(btn) btn.disabled = true;
    fetch(f.getAttribute('action'), {method:'POST', credentials:'same-origin',
      headers:{'Accept':'application/json','Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams(new FormData(f)).toString()})
    .then(function(r){ return r.json().catch(function(){return {};}).then(function(d){ return {r:r,d:d}; }); })
    .then(function(x){
      if(btn) btn.disabled = false;
      if(!x.r.ok){ flash(x.d.error || 'Something went wrong.', 'error'); return; }
      var box = f.closest('[data-post]');
      var n = box.getAttribute('data-post');
      var c = box.querySelector('[data-testid="vote-count"]');
      if(c) c.textContent = x.d.votes;
      f.setAttribute('action', '/ideas/' + n + (x.d.voted ? '/unvote' : '/vote'));
      if(btn){ btn.textContent = x.d.voted ? 'Voted' : 'Vote'; btn.setAttribute('aria-pressed', x.d.voted ? 'true' : 'false'); }
      var area = document.getElementById('flash-area'); if(area) area.innerHTML = '';
    })
    .catch(function(){ if(btn) btn.disabled = false; flash('Network error. Please try again.', 'error'); });
  });
})();
`;

export function statusBadge(status, testid = 'status') {
  return `<span class="badge ${esc(status)}" data-testid="${esc(testid)}">${esc(STATUS_LABELS[status] || status)}</span>`;
}

export function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function flashHtml(flash) {
  if (!flash) return '';
  const kind = flash.type === 'ok' ? 'ok' : 'error';
  return `<div class="flash ${kind}" data-testid="flash" role="${kind === 'ok' ? 'status' : 'alert'}">${esc(flash.message)}</div>`;
}

function devBar(dev) {
  if (!dev) return '';
  const opts = [
    ...dev.team.map((m) => `<option value="${esc(m.email)}">${esc(m.name)} (team ${esc(m.role)})</option>`),
    // Labels show names only, so the dev bar never puts voter emails in the page text.
    ...dev.customers.map((c) => `<option value="${esc(c.email)}">${esc(c.name || 'Customer')} (customer)</option>`),
  ].join('');
  return `<div class="devbar" data-testid="dev-bar"><div class="in">
  <strong>DEV</strong>
  <form method="post" action="/dev/login-as" data-testid="dev-login-as">
    <label for="dev-as" style="margin:0;font-weight:400">Sign in as</label>
    <select id="dev-as" name="email" data-testid="dev-login-select">${opts}</select>
    <button type="submit">Switch</button>
  </form>
  <form method="post" action="/dev/login-as" data-testid="dev-login-email">
    <input type="email" name="email" placeholder="any@email.example" required size="16" data-testid="dev-login-input">
    <button type="submit">Sign in</button>
  </form>
  <form method="post" action="/dev/clock" data-testid="dev-clock">
    <span>Clock: <span data-testid="dev-now">${esc(dev.now.replace('T', ' ').slice(0, 16))} UTC</span>
      (<span data-testid="dev-offset">${dev.offset >= 0 ? '+' : ''}${dev.offset}</span> min)</span>
    <button type="submit" name="minutes" value="16" data-testid="dev-clock-16m">+16 min</button>
    <button type="submit" name="minutes" value="60">+1 h</button>
    <button type="submit" name="minutes" value="1440" data-testid="dev-clock-1d">+1 day</button>
  </form>
  <form method="post" action="/dev/clock">
    <input type="number" name="minutes" placeholder="min" style="width:70px" data-testid="dev-clock-minutes">
    <button type="submit">Move forward</button>
  </form>
  <form method="post" action="/dev/reset" data-testid="dev-reset">
    <button type="submit" data-testid="dev-reset-button">Reset to seed data</button>
  </form>
  <a href="/dev/outbox" data-testid="dev-outbox-link">Outbox</a>
</div></div>`;
}

export function layout({ title, viewer, settings, flash, dev, body }) {
  const who = viewer.type === 'visitor'
    ? `<a href="/signin" data-testid="signin-link-header">Sign in</a>`
    : `<span data-testid="current-user">${esc(viewer.name || viewer.email)}${viewer.type === 'team' ? ` · ${esc(settings.company_name)} team` : ''}</span>
       <form method="post" action="/signout" style="margin:0"><button class="link" type="submit" data-testid="signout">Sign out</button></form>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(settings.board_title)}</title><style>${CSS}</style></head>
<body>
${devBar(dev)}
<header class="top"><div class="in">
  <a class="brand" href="/ideas">${esc(settings.board_title)}</a>
  <nav><a href="/ideas" data-testid="nav-board">Board</a><a href="/roadmap" data-testid="nav-roadmap">Roadmap</a><a href="/changelog" data-testid="nav-changelog">Changelog</a><a href="/ideas/new" data-testid="new-idea-link">New idea</a>${viewer.type === 'team' ? '<a href="/admin">Admin</a>' : ''}</nav>
  <div class="who">${who}</div>
</div></header>
<main>
<div id="flash-area">${flashHtml(flash)}</div>
${body}
</main>
<script>${CLIENT_JS}</script>
</body></html>`;
}

export function voteBox(p, viewer) {
  const n = p.number;
  const count = `<span class="count" data-testid="vote-count">${p.votes}</span>`;
  if (viewer.type === 'team') {
    return `<div class="votebox">${count}<span class="hint">votes</span></div>`;
  }
  const action = p.voted ? `/ideas/${n}/unvote` : `/ideas/${n}/vote`;
  return `<div class="votebox">${count}
  <form method="post" action="${action}" data-vote-form style="margin:0">
    <button type="submit" data-testid="vote-button" aria-pressed="${p.voted ? 'true' : 'false'}">${p.voted ? 'Voted' : 'Vote'}</button>
  </form></div>`;
}

export function boardPage({ posts, filters, viewer }) {
  const statusOpts = ['all', ...STATUSES].map((s) =>
    `<option value="${s}"${filters.status === s ? ' selected' : ''}>${s === 'all' ? 'All statuses' : esc(STATUS_LABELS[s])}</option>`).join('');
  const rows = posts.map((p) => `
  <li data-testid="post-${p.number}" data-post="${p.number}">
    ${voteBox(p, viewer)}
    <div>
      <a class="ptitle" href="/ideas/${p.number}" data-testid="post-title">${esc(p.title)}</a>
      <div class="meta">${statusBadge(p.status)}<span>${p.comments} comment${p.comments === 1 ? '' : 's'}</span><span>#${p.number}</span></div>
    </div>
  </li>`).join('');
  return `
<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
  <h1>Ideas</h1>
  <a class="btn primary" href="/ideas/new" data-testid="new-idea-button">Post a new idea</a>
</div>
<form class="filters" method="get" action="/ideas" data-testid="board-filters">
  <input type="search" name="q" value="${esc(filters.q)}" placeholder="Search ideas" data-testid="search-input">
  <select name="status" data-testid="status-filter">${statusOpts}</select>
  <select name="sort" data-testid="sort-select">
    <option value="votes"${filters.sort !== 'newest' ? ' selected' : ''}>Most votes</option>
    <option value="newest"${filters.sort === 'newest' ? ' selected' : ''}>Newest</option>
  </select>
  <button type="submit">Apply</button>
</form>
${posts.length ? `<ul class="posts" data-testid="post-list">${rows}</ul>`
    : `<p class="card" data-testid="empty-board">No ideas match. <a href="/ideas/new">Post one</a>.</p>`}`;
}

export function postPage({ view, viewer }) {
  const p = view.post;
  const vs = view.viewer_state;
  const note = p.status_note
    ? `<div class="statusnote" data-testid="status-note"><strong>${esc(STATUS_LABELS[p.status])}</strong>${p.status_changed_at ? ` · ${esc(fmtDate(p.status_changed_at))}` : ''}<br>${esc(p.status_note)}</div>`
    : '';
  const followBtn = viewer.type === 'customer'
    ? `<form method="post" action="/ideas/${p.number}/${vs.following ? 'unfollow' : 'follow'}" style="margin:8px 0 0">
         <button type="submit" data-testid="follow-button" aria-pressed="${vs.following}">${vs.following ? 'Following' : 'Follow'}</button></form>`
    : viewer.type === 'visitor'
      ? `<form method="post" action="/ideas/${p.number}/follow" style="margin:8px 0 0"><button type="submit" data-testid="follow-button">Follow</button></form>`
      : '';
  const isAdmin = viewer.type === 'team' && viewer.role === 'admin';
  const comments = view.comments.map((c) => `
    <div class="comment${c.hidden ? ' hiddenitem' : ''}" data-testid="comment" data-comment-id="${esc(c.id)}">
      <div class="who">${esc(c.author_name)}${c.author_is_team ? '<span class="teamtag">Team</span>' : ''} <span class="hint">${esc(fmtDate(c.created_at))}</span>
        ${c.hidden ? '<span class="badge hidden" data-testid="comment-hidden-badge">Hidden</span>' : ''}
        ${isAdmin ? hideCommentButton(c) : ''}</div>
      <div class="body">${esc(c.body)}</div>
    </div>`).join('') || '<p class="hint" data-testid="no-comments">No comments yet.</p>';
  const commentForm = viewer.type === 'visitor'
    ? `<p class="hint"><a href="/signin?next=/ideas/${p.number}">Sign in</a> to vote, follow or comment.</p>`
    : `<form method="post" action="/ideas/${p.number}/comments" data-testid="comment-form">
         <label for="comment-body">Add a comment</label>
         <textarea id="comment-body" name="body" required maxlength="5000" data-testid="comment-input"></textarea>
         <p><button class="primary" type="submit" data-testid="comment-submit">Comment</button></p>
       </form>`;
  const team = view.team ? teamPanel({ view, viewer, isAdmin }) : '';
  return `
<p><a href="/ideas">&larr; All ideas</a>${viewer.type === 'team' ? ' · <a href="/admin">Admin</a>' : ''}</p>
<article class="card" data-post="${p.number}" data-testid="post-${p.number}">
  <div class="postgrid">
    <div>
      <h1 data-testid="post-title">${esc(p.title)}</h1>
      <div class="meta">${statusBadge(p.status, 'post-status')}${p.hidden ? '<span class="badge hidden">Hidden</span>' : ''}<span>Posted ${esc(fmtDate(p.created_at))}</span><span>#${p.number}</span></div>
      ${note}
      <div class="body" data-testid="post-body" style="margin-top:14px">${esc(p.body) || '<span class="hint">No description.</span>'}</div>
    </div>
    <div>
      ${voteBox({ number: p.number, votes: p.votes, voted: vs.voted }, viewer)}
      <div style="text-align:center">${followBtn}</div>
      ${p.closed ? '<p class="hint" style="text-align:center">Closed to new votes.</p>' : ''}
    </div>
  </div>
</article>
<h2>Comments</h2>
<div data-testid="comments">${comments}</div>
${commentForm}
${team}`;
}

export function suggestionsList(list) {
  return list.map((s) => `<li data-testid="suggestion-${s.number}"><a href="/ideas/${s.number}" target="_blank">${esc(s.title)}</a> ${statusBadge(s.status, 'suggestion-status')} <span class="hint">${s.votes} votes</span></li>`).join('');
}

export function newIdeaPage({ values = {}, suggestions = [], viewer, allowance = null }) {
  const signInNote = viewer.type === 'team'
    ? '<p class="hint">You are posting as a team member; team posts start with no votes.</p>' : '';
  // R5: tell customers their daily allowance before they write the idea.
  const limitNote = !allowance ? ''
    : allowance.allowed
      ? `<p class="hint" data-testid="daily-limit-hint">You can post <span data-testid="daily-limit-remaining">${allowance.remaining}</span> more idea${allowance.remaining === 1 ? '' : 's'} today (up to ${allowance.limit} in 24 hours).</p>`
      : `<p class="statusnote" data-testid="daily-limit-reached">${esc(allowance.message)}</p>`;
  return `
<h1>Post a new idea</h1>
${signInNote}
${limitNote}
<form method="post" action="/ideas" class="card" data-testid="new-idea-form">
  <label for="title">Title</label>
  <input type="text" id="title" name="title" value="${esc(values.title || '')}" required minlength="8" maxlength="120" style="width:100%" autocomplete="off" data-testid="title-input">
  <div class="hint">8 to 120 characters.</div>
  <div id="similar-wrap" data-testid="similar" ${suggestions.length ? '' : 'hidden'}>
    <p class="hint" style="margin:10px 0 0"><strong>Similar ideas.</strong> Vote for one of these instead of posting a duplicate:</p>
    <ul class="suggestions" id="similar-list" data-testid="similar-suggestions">${suggestionsList(suggestions)}</ul>
  </div>
  <label for="body">Description</label>
  <textarea id="body" name="body" maxlength="10000" data-testid="body-input">${esc(values.body || '')}</textarea>
  <p><button class="primary" type="submit" data-testid="submit-idea">Post idea</button></p>
</form>
<script>
(function(){
  var input = document.getElementById('title'), wrap = document.getElementById('similar-wrap'), list = document.getElementById('similar-list'), t, seq = 0;
  var labels = ${JSON.stringify(STATUS_LABELS)};
  function esc(s){ var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
  function update(){
    var q = input.value.trim(), my = ++seq;
    if(q.length < 2){ wrap.hidden = true; list.innerHTML = ''; return; }
    fetch('/ideas/similar?q=' + encodeURIComponent(q), {headers:{'Accept':'application/json'}})
      .then(function(r){ return r.json(); })
      .then(function(d){
        if(my !== seq) return;
        var s = d.suggestions || [];
        list.innerHTML = s.map(function(x){
          return '<li data-testid="suggestion-' + x.number + '"><a href="/ideas/' + x.number + '" target="_blank">' + esc(x.title) + '</a> <span class="badge ' + x.status + '" data-testid="suggestion-status">' + labels[x.status] + '</span> <span class="hint">' + x.votes + ' votes</span></li>';
        }).join('');
        wrap.hidden = s.length === 0;
      }).catch(function(){});
  }
  input.addEventListener('input', function(){ clearTimeout(t); t = setTimeout(update, 150); });
})();
</script>`;
}

export function signInPage({ email = '', next = '' }) {
  return `
<h1>Sign in</h1>
<form method="post" action="/signin" class="card" data-testid="signin-form" style="max-width:480px">
  <p style="margin-top:0">We'll email you a one-time sign-in link. No password needed.</p>
  <label for="email">Email</label>
  <input type="email" id="email" name="email" value="${esc(email)}" required style="width:100%" data-testid="signin-email">
  <input type="hidden" name="next" value="${esc(next)}">
  <p><button class="primary" type="submit" data-testid="signin-submit">Email me a sign-in link</button></p>
  <p class="hint">Team members: use your company email to reach the admin area.</p>
</form>`;
}

export function checkEmailPage({ email, dev }) {
  return `
<h1>Check your email</h1>
<div class="card" data-testid="check-email">
  <p>We sent a sign-in link to <strong>${esc(email)}</strong>. It works once and expires in 15 minutes.</p>
  ${dev ? '<p class="hint">Development: no email provider is configured, so the email is in the <a href="/dev/outbox" data-testid="outbox-link">outbox</a>.</p>' : ''}
</div>`;
}

export function messagePage({ heading, text, links = '' }) {
  return `<h1>${esc(heading)}</h1>${text ? `<p>${esc(text)}</p>` : ''}${links}`;
}

function linkify(text) {
  return esc(text).replace(/https?:\/\/[^\s<]+/g, (url) => {
    const testid = url.includes('/signin/verify') ? 'signin-link' : url.includes('/unsubscribe') ? 'unsubscribe-link' : 'mail-link';
    return `<a href="${url}" data-testid="${testid}">${url}</a>`;
  });
}

export function outboxPage({ rows }) {
  const tr = rows.map((n) => `
  <tr data-testid="outbox-row">
    <td data-testid="outbox-to">${esc(n.to_email)}</td>
    <td data-testid="outbox-subject">${esc(n.subject)}<div class="hint">${esc(n.kind)}</div></td>
    <td data-testid="outbox-status">${esc(n.status)}${n.error ? `<div class="hint">${esc(n.error)}</div>` : ''}</td>
    <td><pre class="mail" data-testid="outbox-body">${linkify(n.body)}</pre></td>
  </tr>`).join('');
  return `
<h1>Outbox (development)</h1>
<p class="hint">Newest first. No email provider is configured, so emails are logged here instead of sent.</p>
${rows.length ? `<table data-testid="outbox"><thead><tr><th>To</th><th>Subject</th><th>Status</th><th>Body</th></tr></thead><tbody>${tr}</tbody></table>`
    : '<p class="card" data-testid="outbox-empty">The outbox is empty.</p>'}`;
}


// ---------- Phase 2: team actions ----------

function hideCommentButton(c) {
  const action = c.hidden ? 'unhide' : 'hide';
  return `<form method="post" action="/comments/${esc(c.id)}/${action}" class="inline">
    <button type="submit" class="link small" data-testid="${action}-comment-button">${c.hidden ? 'Unhide' : 'Hide'}</button></form>`;
}

function statusOptions(selected, { placeholder = false } = {}) {
  return (placeholder ? '<option value="">Choose a status</option>' : '') + STATUSES.map((st) =>
    `<option value="${st}"${st === selected ? ' selected' : ''}>${esc(STATUS_LABELS[st])}</option>`).join('');
}

function postOptions(list, { placeholder = 'Choose an idea', selected = null } = {}) {
  return `<option value="">${esc(placeholder)}</option>` + list.map((p) =>
    `<option value="${p.number}"${p.number === selected ? ' selected' : ''}>#${p.number} ${esc(p.title)}</option>`).join('');
}

export function voterRows(voters) {
  return voters.map((v) => `<tr data-testid="voter-row">
    <td data-testid="voter-name">${esc(v.name || '')}</td>
    <td data-testid="voter-email">${esc(v.email)}</td>
    <td data-testid="voter-company">${esc(v.company || '')}</td>
    <td data-testid="voter-mrr">${v.mrr_cents != null ? esc(formatMrr(v.mrr_cents)) : ''}</td>
    <td data-testid="voter-voted-at">${esc(fmtDate(v.voted_at))}</td>
    <td data-testid="voter-added-by">${v.added_by ? `added by ${esc(v.added_by)}` : ''}</td>
    <td data-testid="voter-note">${esc(v.note || '')}</td>
  </tr>`).join('');
}

function teamPanel({ view, viewer, isAdmin }) {
  const p = view.post;
  const t = view.team;
  const internal = t.internal_comments.map((c) => `
      <div class="comment${c.hidden ? ' hiddenitem' : ''}" data-testid="internal-comment" data-comment-id="${esc(c.id)}">
        <div class="who">${esc(c.author_name)} <span class="hint">${esc(fmtDate(c.created_at))}</span>
          ${c.hidden ? '<span class="badge hidden">Hidden</span>' : ''}${isAdmin ? hideCommentButton(c) : ''}</div>
        <div class="body">${esc(c.body)}</div></div>`).join('')
    || '<p class="hint" data-testid="no-internal-comments">No internal comments.</p>';
  const history = t.status_history.map((h) => `<li data-testid="status-history-row">${esc(fmtDate(h.at))}: ${esc(h.from ? STATUS_LABELS[h.from] : 'New')} &rarr; <strong>${esc(STATUS_LABELS[h.to])}</strong> by ${esc(h.by_name)}${h.note ? ` &middot; <em>${esc(h.note)}</em>` : ''}</li>`).join('')
    || '<li class="hint">No status changes yet.</li>';
  const mergedFrom = t.merged_from.length
    ? `<p data-testid="merged-from">Merged into this idea: ${t.merged_from.map((m) => `#${m.number} ${esc(m.title)}`).join(', ')}</p>` : '';
  const hideForm = isAdmin
    ? `<form method="post" action="/ideas/${p.number}/${p.hidden ? 'unhide' : 'hide'}" class="inline">
         <button type="submit" data-testid="${p.hidden ? 'unhide' : 'hide'}-post-button">${p.hidden ? 'Unhide this idea' : 'Hide this idea'}</button></form>
       <span class="hint">${p.hidden ? 'Hidden from the board; only the team can see it.' : 'Hiding removes it from the board (spam or abuse).'}</span>`
    : '';
  const rev = t.revenue;
  const revAccounts = rev.accounts.map((a) => `<li data-testid="revenue-account-row">${esc(a.company)} <span class="hint">(${esc(a.domain)})</span>: <span data-testid="revenue-account-mrr">${esc(formatMrr(a.mrr_cents))}</span>, ${a.voters} voter${a.voters === 1 ? '' : 's'}</li>`).join('');
  return `<section class="teamonly" data-testid="team-panel">
  <h2 style="margin-top:0">Team only</h2>
  <p data-testid="revenue">Revenue behind this idea: <span class="revenue" data-testid="post-revenue" data-cents="${rev.mrr_cents}">${esc(formatMrr(rev.mrr_cents))}</span>
    <span class="hint">(each account counted once, at its current MRR)</span></p>
  ${revAccounts ? `<ul data-testid="revenue-accounts">${revAccounts}</ul>` : '<p class="hint" data-testid="revenue-accounts-empty">No voters at known accounts.</p>'}
  ${mergedFrom}
  <div class="actions">
    <form method="post" action="/ideas/${p.number}/status" class="card action" data-testid="status-form">
      <h3>Change status</h3>
      <label for="status-select">New status</label>
      <select id="status-select" name="status" data-testid="status-select">${statusOptions(p.status)}</select>
      <label for="status-note">Public note <span class="hint">(emailed to voters and followers; required to decline)</span></label>
      <textarea id="status-note" name="note" maxlength="2000" data-testid="status-note-input" style="min-height:70px"></textarea>
      <p><button class="primary" type="submit" data-testid="status-submit">Change status</button></p>
    </form>
    <form method="post" action="/ideas/${p.number}/merge" class="card action" data-testid="merge-form">
      <h3>Merge this idea into another</h3>
      <p class="hint">Use when this idea is a duplicate. Its votes and comments move to the target (each customer counted once), this page redirects there, and its voters are emailed.</p>
      <label for="merge-target">Merge into</label>
      <select id="merge-target" name="target" data-testid="merge-target">${postOptions(t.merge_targets)}</select>
      <p><button type="submit" data-testid="merge-submit">Merge into the selected idea</button></p>
    </form>
    <form method="post" action="/ideas/${p.number}/votes-on-behalf" class="card action" data-testid="behalf-form">
      <h3>Add a vote on a customer's behalf</h3>
      <label for="behalf-email">Customer email</label>
      <input type="email" id="behalf-email" name="email" required style="width:100%" data-testid="behalf-email">
      <label for="behalf-name">Name <span class="hint">(optional, for new customers)</span></label>
      <input type="text" id="behalf-name" name="name" style="width:100%" data-testid="behalf-name">
      <label for="behalf-note">Where the request came from</label>
      <input type="text" id="behalf-note" name="note" required maxlength="2000" style="width:100%" placeholder="Asked on a support call" data-testid="behalf-note">
      <p><button type="submit" data-testid="behalf-submit">Add vote</button></p>
    </form>
  </div>
  ${hideForm ? `<p data-testid="hide-controls">${hideForm}</p>` : ''}
  <h3>Internal comments</h3><div data-testid="internal-comments">${internal}</div>
  <form method="post" action="/ideas/${p.number}/internal-comments" data-testid="internal-comment-form">
    <label for="internal-body">Add an internal comment <span class="hint">(team only, never emailed to customers)</span></label>
    <textarea id="internal-body" name="body" required maxlength="5000" data-testid="internal-comment-input" style="min-height:70px"></textarea>
    <p><button type="submit" data-testid="internal-comment-submit">Add internal comment</button></p>
  </form>
  <h3>Voters (<span data-testid="voter-count">${t.voters.length}</span>)
    <a class="btn small" href="/ideas/${p.number}/voters.csv" download data-testid="export-voters-csv" style="margin-left:8px;font-weight:400">Export voters (CSV)</a></h3>
  <p class="hint">The CSV has each voter's email, company, MRR, when they voted and who added the vote on their behalf.</p>
  <table data-testid="voters"><thead><tr><th>Name</th><th>Email</th><th>Company</th><th>MRR</th><th>Voted</th><th>Added by</th><th>Note</th></tr></thead>
  <tbody>${voterRows(t.voters)}</tbody></table>
  <h3>Status history</h3>
  <ul data-testid="status-history">${history}</ul>
</section>`;
}

const ADMIN_SORT_LABELS = { votes: 'Most votes', revenue: 'Most revenue', newest: 'Newest', status: 'Status', title: 'Title', last_change: 'Last status change' };

export function adminNav(active, viewer) {
  const items = [['ideas', '/admin', 'Ideas'], ['accounts', '/admin/accounts', 'Accounts'], ['changelog', '/admin/changelog', 'Changelog']];
  if (viewer.role === 'admin') items.push(['outbox', '/admin/outbox', 'Outbox']);
  return `<nav class="adminnav" data-testid="admin-nav">${items.map(([k, href, label]) =>
    `<a href="${href}" class="${k === active ? 'on' : ''}" data-testid="admin-nav-${k}">${label}</a>`).join('')}</nav>`;
}

export function adminPage({ viewer, settings, posts, merged, hidden, sort }) {
  const isAdmin = viewer.role === 'admin';
  const sortOpts = Object.entries(ADMIN_SORT_LABELS).map(([k, label]) =>
    `<option value="${k}"${sort === k ? ' selected' : ''}>${esc(label)}</option>`).join('');
  const rows = posts.map((p) => `<tr data-testid="admin-post-row-${p.number}" data-number="${p.number}">
    <td>#${p.number}</td>
    <td><a href="/ideas/${p.number}" data-testid="admin-post-title">${esc(p.title)}</a>${p.hidden ? ' <span class="badge hidden">Hidden</span>' : ''}</td>
    <td>${statusBadge(p.status, 'admin-post-status')}</td>
    <td data-testid="admin-post-votes">${p.votes}</td>
    <td data-testid="admin-post-revenue" data-cents="${p.revenue_cents}">${esc(formatMrr(p.revenue_cents))}</td>
    <td>${p.comments} public, ${p.internal_comments} internal</td>
    <td>${esc(fmtDate(p.created_at))}</td>
    <td>${esc(fmtDate(p.last_status_change))}</td>
  </tr>`).join('');
  const active = posts.map((p) => ({ number: p.number, title: p.title }));
  const mergedRows = merged.map((m) => `<li data-testid="merged-row-${m.number}">#${m.number} ${esc(m.title)} &rarr; <a href="/ideas/${m.into_number}">#${m.into_number} ${esc(m.into_title)}</a></li>`).join('');
  const hiddenPosts = hidden.posts.map((p) => `<tr data-testid="hidden-post-${p.number}">
    <td>Idea</td><td><a href="/ideas/${p.number}">#${p.number} ${esc(p.title)}</a></td><td></td>
    <td>${isAdmin ? `<form method="post" action="/ideas/${p.number}/unhide" class="inline"><input type="hidden" name="from" value="admin"><button type="submit" data-testid="unhide-button">Unhide</button></form>` : ''}</td></tr>`).join('');
  const hiddenComments = hidden.comments.map((c) => `<tr data-testid="hidden-comment-${esc(c.id)}">
    <td>${c.internal ? 'Internal comment' : 'Comment'}</td><td><a href="/ideas/${c.number}">#${c.number} ${esc(c.post_title)}</a></td>
    <td><strong>${esc(c.author_name)}</strong>: ${esc(c.body.length > 160 ? c.body.slice(0, 160) + '…' : c.body)}</td>
    <td>${isAdmin ? `<form method="post" action="/comments/${esc(c.id)}/unhide" class="inline"><input type="hidden" name="from" value="admin"><button type="submit" data-testid="unhide-button">Unhide</button></form>` : ''}</td></tr>`).join('');
  return `
<h1>Admin</h1>
${adminNav('ideas', viewer)}
<p class="hint" data-testid="admin-home">Signed in to the ${esc(settings.company_name)} admin area as <strong>${esc(viewer.name)}</strong> (${esc(viewer.role)}).
${isAdmin ? ' · <a href="/admin/outbox" data-testid="admin-outbox-link">Outbox</a>' : ''}</p>

<h2>Ideas</h2>
<form method="get" action="/admin" class="filters" data-testid="admin-sort-form">
  <label for="admin-sort" style="margin:0">Sort by</label>
  <select id="admin-sort" name="sort" data-testid="admin-sort">${sortOpts}</select>
  <button type="submit">Sort</button>
  <a class="btn" href="/admin/export/posts.csv?sort=${esc(sort)}" download data-testid="export-posts-csv" style="margin-left:auto">Export ideas (CSV)</a>
</form>
<p class="hint" data-testid="export-posts-hint">The CSV has number, title, status, votes, revenue, created and last status change for the ideas below, in the current sort order.</p>
<div class="card" style="padding:6px 10px;overflow-x:auto">
<table data-testid="admin-posts"><thead><tr><th>#</th><th>Title</th><th>Status</th><th>Votes</th><th><a href="/admin?sort=revenue" data-testid="admin-sort-revenue">Revenue</a></th><th>Comments</th><th>Created</th><th>Last status change</th></tr></thead>
<tbody>${rows}</tbody></table></div>
<p class="hint">Revenue = the monthly revenue of every distinct account with at least one vote, each account counted once. Accounts come from the <a href="/admin/accounts">accounts import</a>.</p>

<div class="actions">
  <form method="post" action="/admin/status" class="card action" data-testid="admin-status-form">
    <input type="hidden" name="from" value="admin">
    <h3>Change a status</h3>
    <label for="admin-status-post">Idea</label>
    <select id="admin-status-post" name="post" data-testid="admin-status-post">${postOptions(active)}</select>
    <label for="admin-status-select">New status</label>
    <select id="admin-status-select" name="status" data-testid="status-select">${statusOptions(null, { placeholder: true })}</select>
    <label for="admin-status-note">Public note <span class="hint">(required to decline)</span></label>
    <textarea id="admin-status-note" name="note" maxlength="2000" data-testid="status-note-input" style="min-height:70px"></textarea>
    <p><button class="primary" type="submit" data-testid="status-submit">Change status</button></p>
  </form>
  <form method="post" action="/admin/merge" class="card action" data-testid="admin-merge-form">
    <input type="hidden" name="from" value="admin">
    <h3>Merge a duplicate</h3>
    <label for="merge-source">Duplicate</label>
    <select id="merge-source" name="post" data-testid="merge-source">${postOptions(active, { placeholder: 'Choose the duplicate' })}</select>
    <label for="admin-merge-target">Merge into</label>
    <select id="admin-merge-target" name="target" data-testid="merge-target">${postOptions(active, { placeholder: 'Choose the idea to keep' })}</select>
    <p><button type="submit" data-testid="merge-submit">Merge</button></p>
  </form>
  <form method="post" action="/admin/votes-on-behalf" class="card action" data-testid="admin-behalf-form">
    <input type="hidden" name="from" value="admin">
    <h3>Vote on a customer's behalf</h3>
    <label for="behalf-post">Idea</label>
    <select id="behalf-post" name="post" data-testid="behalf-post">${postOptions(active)}</select>
    <label for="admin-behalf-email">Customer email</label>
    <input type="email" id="admin-behalf-email" name="email" required style="width:100%" data-testid="behalf-email">
    <label for="admin-behalf-name">Name <span class="hint">(optional)</span></label>
    <input type="text" id="admin-behalf-name" name="name" style="width:100%" data-testid="behalf-name">
    <label for="admin-behalf-note">Where the request came from</label>
    <input type="text" id="admin-behalf-note" name="note" required maxlength="2000" style="width:100%" data-testid="behalf-note">
    <p><button type="submit" data-testid="behalf-submit">Add vote</button></p>
  </form>
</div>

<h2>Merged ideas</h2>
${mergedRows ? `<ul data-testid="merged-list">${mergedRows}</ul>` : '<p class="hint" data-testid="merged-empty">No merged ideas.</p>'}

<h2>Hidden items</h2>
${hiddenPosts || hiddenComments
    ? `<table data-testid="hidden-items"><thead><tr><th>Type</th><th>Idea</th><th>Content</th><th></th></tr></thead><tbody>${hiddenPosts}${hiddenComments}</tbody></table>`
    : '<p class="hint" data-testid="hidden-empty">Nothing is hidden.</p>'}
<p class="hint">Team and settings screens are not part of this build yet.</p>`;
}

const KIND_LABELS = { sign_in: 'Sign-in link', status_changed: 'Status changed', merged: 'Merged', comment: 'New comment', changelog: 'Changelog' };

export function adminOutboxPage({ rows, filters }) {
  const kindOpts = ['', ...Object.keys(KIND_LABELS)].map((k) =>
    `<option value="${k}"${filters.kind === k ? ' selected' : ''}>${k ? esc(KIND_LABELS[k]) : 'All kinds'}</option>`).join('');
  const statusOpts = ['', 'queued', 'sent', 'failed', 'logged'].map((st) =>
    `<option value="${st}"${filters.status === st ? ' selected' : ''}>${st || 'All statuses'}</option>`).join('');
  const tr = rows.map((n) => `
  <tr data-testid="admin-outbox-row" data-kind="${esc(n.kind)}">
    <td data-testid="outbox-to">${esc(n.to_email)}</td>
    <td data-testid="outbox-subject">${esc(n.subject)}</td>
    <td data-testid="outbox-kind">${esc(KIND_LABELS[n.kind] || n.kind)}</td>
    <td data-testid="outbox-status">${esc(n.status)}${n.error ? `<div class="hint" data-testid="outbox-error">${esc(n.error)}</div>` : ''}
      ${n.status === 'failed' ? `<form method="post" action="/admin/outbox/${esc(n.id)}/retry" class="inline"><button type="submit" data-testid="outbox-retry">Retry</button></form>` : ''}</td>
    <td><details><summary>Show</summary><pre class="mail" data-testid="outbox-body">${esc(n.body)}</pre></details></td>
  </tr>`).join('');
  return `
<h1>Outbox</h1>
${adminNav('outbox', { role: 'admin' })}
<p class="hint">Every email is written here first, then sent. With no email provider configured, emails are marked "logged" instead of sent. Sign-in links are hidden on this screen.</p>
<form method="get" action="/admin/outbox" class="filters" data-testid="outbox-filters">
  <select name="kind" data-testid="outbox-kind-filter">${kindOpts}</select>
  <select name="status" data-testid="outbox-status-filter">${statusOpts}</select>
  <button type="submit">Filter</button>
  <span class="hint" data-testid="outbox-count">${rows.length} email${rows.length === 1 ? '' : 's'}</span>
</form>
${rows.length ? `<div class="card" style="padding:6px 10px;overflow-x:auto"><table data-testid="admin-outbox"><thead><tr><th>To</th><th>Subject</th><th>Kind</th><th>Status</th><th>Body</th></tr></thead><tbody>${tr}</tbody></table></div>`
    : '<p class="card" data-testid="admin-outbox-empty">No emails match.</p>'}`;
}

// ---------- Phase 3: roadmap, changelog, accounts ----------

const ROADMAP_COLUMNS = [['planned', 'Planned'], ['in_progress', 'In progress'], ['shipped', 'Shipped']];

export function roadmapPage({ roadmap }) {
  const cols = ROADMAP_COLUMNS.map(([key, label]) => {
    const cards = roadmap[key].map((c) => `<li data-testid="roadmap-card-${c.number}" data-post="${c.number}">
        <a class="ptitle" href="/ideas/${c.number}" data-testid="roadmap-card-title">${esc(c.title)}</a>
        <div class="meta"><span data-testid="roadmap-card-votes">${c.votes} vote${c.votes === 1 ? '' : 's'}</span>
          ${key === 'shipped' ? `<span data-testid="roadmap-card-shipped">Shipped ${esc(fmtDate(c.since))}</span>` : ''}</div>
      </li>`).join('');
    return `<section class="col" data-testid="roadmap-column-${key}">
    <h2><span>${label}</span><span class="hint" data-testid="roadmap-column-count">${roadmap[key].length}</span></h2>
    ${cards ? `<ul data-testid="roadmap-cards-${key}">${cards}</ul>` : `<p class="hint" data-testid="roadmap-empty-${key}">Nothing here yet.</p>`}
  </section>`;
  }).join('');
  return `
<h1>Roadmap</h1>
<p class="hint">What we're planning, building and have shipped in the last ${roadmap.shipped_window_days} days. See the <a href="/changelog">changelog</a> for release notes.</p>
<div class="roadmap" data-testid="roadmap">${cols}</div>`;
}

function entryPosts(posts, testid = 'changelog-entry-posts') {
  if (!posts.length) return '';
  return `<p class="meta" data-testid="${testid}">Shipped ideas: ${posts.map((p) =>
    `<a href="/ideas/${p.number}" data-testid="changelog-entry-post-${p.number}">${esc(p.title)}</a>`).join(', ')}</p>`;
}

export function changelogPage({ entries, companyName = 'Quill' }) {
  const list = entries.map((e) => `<article class="card entry" id="entry-${esc(e.id)}" data-testid="changelog-entry" data-entry-id="${esc(e.id)}">
    <h2 data-testid="changelog-entry-title">${esc(e.title)}</h2>
    <div class="hint" data-testid="changelog-entry-date">${esc(fmtDate(e.published_at))}</div>
    ${e.body ? `<div class="body" data-testid="changelog-entry-body" style="margin-top:8px">${esc(e.body)}</div>` : ''}
    ${entryPosts(e.posts)}
  </article>`).join('');
  return `
<h1>Changelog</h1>
<p class="hint">New in ${esc(companyName)}, newest first. See what's coming on the <a href="/roadmap">roadmap</a>.</p>
${list ? `<div data-testid="changelog-entries">${list}</div>` : '<p class="card" data-testid="changelog-empty">Nothing published yet.</p>'}`;
}

export function adminAccountsPage({ viewer, accounts, csv = '' }) {
  const isAdmin = viewer.role === 'admin';
  const rows = accounts.map((a) => `<tr data-testid="account-row-${esc(a.domain)}" data-account-id="${esc(a.id)}">
    <td data-testid="account-company">${esc(a.company)}</td>
    <td data-testid="account-domain">${esc(a.domain)}</td>
    <td><span data-testid="account-mrr" data-cents="${a.mrr_cents}">${esc(formatMrr(a.mrr_cents))}</span>
      ${isAdmin ? `<form method="post" action="/admin/accounts/${esc(a.id)}/mrr" class="inline" data-testid="account-mrr-form">
        <label class="hint" style="display:inline;font-weight:400">$<input type="text" name="mrr" inputmode="decimal" size="9" value="${esc(formatMoney(a.mrr_cents).slice(1))}" aria-label="MRR in dollars for ${esc(a.company)}" data-testid="account-mrr-input"></label>
        <button type="submit" class="small" data-testid="account-mrr-save">Save</button></form>` : ''}</td>
    <td data-testid="account-customers">${a.customers}</td>
    <td data-testid="account-ideas">${a.ideas}</td>
  </tr>`).join('');
  const importForm = isAdmin ? `
<form method="post" action="/admin/accounts/import" class="card" data-testid="accounts-import-form">
  <h2 style="margin-top:0">Import accounts</h2>
  <p class="hint">CSV with the columns <strong>company, domain, mrr</strong> (monthly revenue in dollars, e.g. <code>Pine Labs,pinelabs.example,300</code>). A header row is optional; a <code>mrr_cents</code> column is read as cents. Accounts are matched by domain: existing ones are updated, new ones added, and accounts not in the file are kept. If any row is invalid, nothing is imported.</p>
  <label for="accounts-file">Choose a CSV file</label>
  <input type="file" id="accounts-file" accept=".csv,text/csv,text/plain" data-testid="accounts-import-file">
  <label for="accounts-csv">Or paste the CSV</label>
  <textarea id="accounts-csv" name="csv" data-testid="accounts-import-csv" placeholder="company,domain,mrr&#10;Acme Books,acmebooks.example,2400">${esc(csv)}</textarea>
  <p><button class="primary" type="submit" data-testid="accounts-import-submit">Import</button></p>
</form>
<script>
(function(){
  var f = document.getElementById('accounts-file'), t = document.getElementById('accounts-csv');
  f.addEventListener('change', function(){
    var file = f.files && f.files[0]; if(!file) return;
    var r = new FileReader(); r.onload = function(){ t.value = r.result; }; r.readAsText(file);
  });
})();
</script>` : '<p class="hint" data-testid="accounts-readonly">Only admins can import accounts or change MRR.</p>';
  return `
<h1>Accounts</h1>
${adminNav('accounts', viewer)}
<p class="hint">Customers are matched to an account by their email domain. Revenue behind an idea adds up each account with at least one vote once.</p>
<div class="card" style="padding:6px 10px;overflow-x:auto">
${rows ? `<table data-testid="accounts"><thead><tr><th>Company</th><th>Domain</th><th>MRR</th><th>Customers</th><th>Ideas voted on</th></tr></thead><tbody>${rows}</tbody></table>`
    : '<p class="hint" data-testid="accounts-empty">No accounts yet. Import a CSV below.</p>'}
</div>
${importForm}`;
}

function changelogEditor({ viewer, entry = null, values = null, pickable }) {
  const isAdmin = viewer.role === 'admin';
  const v = values || (entry ? { title: entry.title, body: entry.body, posts: entry.posts.map((p) => p.number) } : { title: '', body: '', posts: [] });
  const chosen = new Set((Array.isArray(v.posts) ? v.posts : String(v.posts || '').split(/[\s,]+/)).map((n) => Number(String(n).replace(/^#/, ''))));
  // Linked posts that are no longer pickable (e.g. moved off Shipped) still show, so they can be unticked.
  const extra = entry ? entry.posts.filter((p) => !pickable.some((q) => q.number === p.number)) : [];
  const options = [...pickable, ...extra].map((p) => `<label data-testid="changelog-post-option-${p.number}">
      <input type="checkbox" name="posts" value="${p.number}"${chosen.has(p.number) ? ' checked' : ''} data-testid="changelog-post-checkbox-${p.number}">
      #${p.number} ${esc(p.title)} ${statusBadge(p.status, 'changelog-post-status')} <span class="hint">${p.votes} votes</span></label>`).join('');
  const action = entry ? `/admin/changelog/${esc(entry.id)}` : '/admin/changelog';
  return `<form method="post" action="${action}" class="card" data-testid="changelog-editor">
  <h2 style="margin-top:0">${entry ? 'Edit draft' : 'New entry'}</h2>
  <label for="changelog-title">Title</label>
  <input type="text" id="changelog-title" name="title" value="${esc(v.title)}" required maxlength="120" style="width:100%" placeholder="Mentions in comments" data-testid="changelog-title">
  <label for="changelog-body">What's new</label>
  <textarea id="changelog-body" name="body" maxlength="20000" data-testid="changelog-body">${esc(v.body)}</textarea>
  <label>Shipped ideas this entry links</label>
  <div class="picker" data-testid="changelog-post-picker">${options || '<span class="hint" data-testid="changelog-picker-empty">No shipped ideas yet. Set an idea to Shipped first.</span>'}</div>
  <p class="hint">Publishing shows the entry on the <a href="/changelog">changelog</a> and emails every voter of the linked ideas once, even if they voted for several.${isAdmin ? '' : ' Only admins can publish; save it as a draft for them.'}</p>
  <p><button type="submit" name="intent" value="save" data-testid="changelog-save">Save draft</button>
  ${isAdmin ? '<button class="primary" type="submit" name="intent" value="publish" data-testid="changelog-publish">Publish and email voters</button>' : ''}</p>
</form>`;
}

export function adminChangelogPage({ viewer, entries, pickable, editing = null, values = null }) {
  const isAdmin = viewer.role === 'admin';
  const drafts = entries.filter((e) => !e.published_at);
  const published = entries.filter((e) => e.published_at);
  const draftRows = drafts.map((e) => `<tr data-testid="changelog-draft-row" data-entry-id="${esc(e.id)}">
    <td data-testid="changelog-draft-title"><a href="/admin/changelog/${esc(e.id)}">${esc(e.title)}</a></td>
    <td>${e.posts.map((p) => `#${p.number} ${esc(p.title)}`).join(', ') || '<span class="hint">None</span>'}</td>
    <td data-testid="changelog-draft-recipients">${e.recipients} voter${e.recipients === 1 ? '' : 's'}</td>
    <td><a href="/admin/changelog/${esc(e.id)}" data-testid="changelog-edit">Edit</a>
      ${isAdmin ? `<form method="post" action="/admin/changelog/${esc(e.id)}/publish" class="inline"><button type="submit" class="primary small" data-testid="changelog-publish-draft">Publish</button></form>` : ''}
      <form method="post" action="/admin/changelog/${esc(e.id)}/delete" class="inline"><button type="submit" class="small" data-testid="changelog-delete-draft">Delete</button></form></td>
  </tr>`).join('');
  const publishedRows = published.map((e) => `<tr data-testid="changelog-published-row" data-entry-id="${esc(e.id)}">
    <td data-testid="changelog-published-title">${esc(e.title)}</td>
    <td>${e.posts.map((p) => `<a href="/ideas/${p.number}">#${p.number} ${esc(p.title)}</a>`).join(', ') || '<span class="hint">None</span>'}</td>
    <td data-testid="changelog-published-at">${esc(fmtDate(e.published_at))}</td>
  </tr>`).join('');
  return `
<h1>Changelog editor</h1>
${adminNav('changelog', viewer)}
${changelogEditor({ viewer, entry: editing, values, pickable })}
${editing ? '<p><a href="/admin/changelog" data-testid="changelog-new-link">Start a new entry instead</a></p>' : ''}
<h2>Drafts</h2>
${draftRows ? `<table data-testid="changelog-drafts"><thead><tr><th>Title</th><th>Linked ideas</th><th>Publishing emails</th><th></th></tr></thead><tbody>${draftRows}</tbody></table>`
    : '<p class="hint" data-testid="changelog-drafts-empty">No drafts.</p>'}
<h2>Published</h2>
${publishedRows ? `<table data-testid="changelog-published"><thead><tr><th>Title</th><th>Linked ideas</th><th>Published</th></tr></thead><tbody>${publishedRows}</tbody></table>`
    : '<p class="hint">Nothing published yet.</p>'}`;
}

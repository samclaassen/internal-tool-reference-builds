'use strict';
// Server-rendered HTML. Every user-provided value goes through esc().
const rules = require('./rules');
const reminders = require('./reminders');
const { fmtDate, fmtShort, fmtDateLong, fmtDateTime, localDate, isPast, addDays } = require('./time');

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const CSS = `
*{box-sizing:border-box}body{font:16px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;color:#1d2330;background:#f6f7f9}
header.top{background:#1f3a5f;color:#fff;padding:.8rem 1.5rem;display:flex;gap:1.5rem;align-items:center;flex-wrap:wrap}
header.top a{color:#fff;text-decoration:none;font-weight:500}header.top a:hover{text-decoration:underline}
header.top .brand{font-weight:700;margin-right:1rem}header.top .who{margin-left:auto;display:flex;gap:.8rem;align-items:center}
main{max-width:980px;margin:2rem auto;padding:0 1.5rem}
h1{font-size:1.7rem;margin:.2rem 0 1rem}h2{font-size:1.25rem;margin:2rem 0 .6rem}h3{font-size:1.05rem;margin:1.2rem 0 .4rem}
section.card{background:#fff;border:1px solid #dde1e7;border-radius:10px;padding:1.2rem 1.5rem;margin:1.2rem 0}
table{border-collapse:collapse;width:100%;background:#fff}th,td{text-align:left;padding:.5rem .6rem;border-bottom:1px solid #e3e6eb;vertical-align:top}
th{font-size:.85rem;text-transform:uppercase;letter-spacing:.03em;color:#5a6474}
label{display:block;font-weight:600;margin:.9rem 0 .3rem}input[type=text],input[type=email],input[type=date],input[type=number],input[type=datetime-local],select,textarea{font:inherit;padding:.45rem .55rem;border:1px solid #b9c0cb;border-radius:6px;width:100%;max-width:640px;background:#fff}
textarea{min-height:7rem}.inline label{display:inline;font-weight:500;margin:0 .4rem 0 0}.inline{display:flex;gap:.6rem;align-items:center;flex-wrap:wrap;margin:.4rem 0}
.inline input,.inline select{width:auto}
button{font:inherit;padding:.45rem .9rem;border-radius:6px;border:1px solid #1f3a5f;background:#1f3a5f;color:#fff;cursor:pointer}
button.secondary{background:#fff;color:#1f3a5f}button.link{background:none;border:none;color:#fff;padding:0;text-decoration:underline}
.alert{background:#fdecea;border:1px solid #f5c2bd;color:#8a1c12;padding:.8rem 1rem;border-radius:8px;margin:1rem 0}
.notice{background:#e8f4ea;border:1px solid #b9dcc0;color:#1d5c2c;padding:.8rem 1rem;border-radius:8px;margin:1rem 0}
.muted{color:#5a6474}.hint{color:#5a6474;font-size:.9rem;margin:.2rem 0}.badge{display:inline-block;padding:.05rem .5rem;border-radius:99px;background:#e7ebf1;font-size:.85rem}
.badge.ok{background:#dff1e3}.badge.warn{background:#fdf0d5}.badge.late{background:#fde0dc}
dl.answers dt{font-weight:600;margin-top:.9rem}dl.answers dd{margin:.2rem 0 0;white-space:pre-wrap}
ol.timeline{padding-left:1.2rem}ol.timeline li{margin:.35rem 0}
footer.dev{max-width:980px;margin:3rem auto 2rem;padding:1rem 1.5rem;border:2px dashed #c99a2e;border-radius:10px;background:#fffaf0}
footer.dev h2{margin-top:0}footer.dev form{margin:.5rem 0}
.actions{display:flex;gap:.6rem;margin-top:1.2rem;flex-wrap:wrap}
`;

function statusLabel(s) {
  return { not_started: 'Not started', draft: 'Draft', submitted: 'Submitted' }[s] || s;
}

function alertBox(messages) {
  const list = (Array.isArray(messages) ? messages : [messages]).filter(Boolean);
  if (!list.length) return '';
  if (list.length === 1) return `<div role="alert" class="alert">${esc(list[0])}</div>`;
  return `<div role="alert" class="alert"><ul>${list.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></div>`;
}
const noticeBox = (m) => (m ? `<div role="status" class="notice">${esc(m)}</div>` : '');

function devPanel(ctx) {
  if (!ctx.isDev) return '';
  const people = ctx.allPeople || [];
  const now = ctx.now;
  const nowLocal = localDate(now);
  return `<footer class="dev" aria-label="Development tools">
<h2>Development tools</h2>
<p class="hint">Visible only when NODE_ENV is not "production". Clock now: <strong data-testid="clock-now">${esc(fmtDateTime(now.toISOString()))}</strong> (company time zone America/Chicago).</p>
<form method="post" action="/dev/login" class="inline">
  <label for="dev-login-email">Sign in as</label>
  <select id="dev-login-email" name="email">${people.map((p) => `<option value="${esc(p.email)}"${ctx.user && ctx.user.id === p.id ? ' selected' : ''}>${esc(p.name)}${p.role === 'admin' ? ' (admin)' : ''}${p.active ? '' : ' (inactive)'}</option>`).join('')}</select>
  <button type="submit">Switch user</button>
</form>
<form method="post" action="/dev/clock" class="inline">
  <label for="dev-clock-to">Set clock to</label>
  <input id="dev-clock-to" type="datetime-local" name="to" value="${esc(nowLocal)}T09:00">
  <button type="submit">Set clock</button>
</form>
<form method="post" action="/dev/clock" class="inline">
  <label for="dev-clock-days">Move the clock forward (days)</label>
  <input id="dev-clock-days" type="number" name="days" value="1" min="-365" max="365" step="1">
  <button type="submit">Move clock forward</button>
</form>
${ctx.hasReminderButton ? '' : `<form method="post" action="/dev/reminders" class="inline">
  <button type="submit">Run reminder job now</button>
  <span class="hint">Runs the daily reminder job (R9) at the dev clock's current time.</span>
</form>`}
<form method="post" action="/dev/reset" class="inline">
  <button type="submit" class="secondary">Reset to seed data</button>
  <span class="hint">Restores section 14 seed data and sets the clock to Thu Oct 15, 2026, 10:00.</span>
</form>
</footer>`;
}

function layout(ctx, { title, body }) {
  const u = ctx.user;
  const nav = u ? `<a href="/">My reviews</a><a href="/peers">Peers</a><a href="/history">History</a>${u.role === 'admin' ? '<a href="/people">People</a><a href="/templates">Templates</a><a href="/cycles">Cycles</a><a href="/outbox">Outbox</a>' : ''}
  <span class="who"><span>Signed in as <strong data-testid="signed-in-as">${esc(u.name)}</strong></span>
  <form method="post" action="/logout" style="margin:0"><button type="submit" class="link">Sign out</button></form></span>` : '<span class="who"><a href="/login">Sign in</a></span>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Pinecrest Studio Performance Reviews</title><style>${CSS}</style></head>
<body><header class="top"><span class="brand">Pinecrest Studio · Performance Reviews</span>${nav}</header>
<main id="main">${body}</main>${devPanel(ctx)}</body></html>`;
}

function errorPage(ctx, status, message, links = []) {
  const title = status === 403 ? 'Access refused' : status === 404 ? 'Not found' : 'Something went wrong';
  const extra = (links || []).map((l) => `<p><a href="${esc(l.href)}">${esc(l.text)}</a></p>`).join('');
  return layout(ctx, { title, body: `<h1>${esc(title)}</h1>${alertBox(message)}${extra}<p><a href="/">Back to My reviews</a></p>` });
}

// ---------- sign in ----------
function loginPage(ctx, { error, googleEnabled }) {
  const people = ctx.allPeople || [];
  const dev = ctx.isDev ? `<section class="card"><h2>Development sign-in</h2>
<p class="hint">Only shown in development. Pick a person from the seed data.</p>
<ul class="signin-list">${people.map((p) => `<li><form method="post" action="/dev/login" class="inline"><input type="hidden" name="email" value="${esc(p.email)}"><button type="submit">Sign in as ${esc(p.name)}</button><span class="hint">${esc(p.title)}${p.role === 'admin' ? ' · admin' : ''}${p.active ? '' : ' · inactive'}</span></form></li>`).join('')}</ul>
<form method="post" action="/dev/login">
<label for="login-email">Email</label><input id="login-email" type="email" name="email" autocomplete="email">
<div class="actions"><button type="submit">Sign in with email</button></div></form></section>` : '';
  const google = googleEnabled
    ? `<p><a href="/auth/google" style="display:inline-block;padding:.45rem .9rem;border-radius:6px;background:#1f3a5f;color:#fff;text-decoration:none">Sign in with Google</a></p><p class="hint">Use your @${esc(ctx.companyDomain)} Google account.</p>`
    : `<p class="hint">Google sign-in is not configured (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).</p>`;
  return layout(ctx, { title: 'Sign in', body: `<h1>Sign in</h1>${alertBox(error)}<section class="card">${google}</section>${dev}` });
}

// ---------- my reviews ----------
function selfStepStatus(review, cycle, now, forEmployee) {
  if (review.self_status === 'submitted') return `<span class="badge ok">Submitted ${esc(fmtDate(localDate(new Date(review.self_submitted_at))))}</span>`;
  const late = isPast(cycle.self_due, now) ? ' <span class="badge late">Overdue</span>' : '';
  if (forEmployee) return `<span class="badge warn">${esc(statusLabel(review.self_status))}</span>${late}`;
  return `<span class="badge warn">Not submitted</span>${late}`;
}

function myPeerSummary(reqs) {
  if (!reqs.length) return '<span class="muted">None proposed</span>';
  const waiting = reqs.filter((p) => p.status === 'proposed').length;
  const declined = reqs.filter((p) => p.status === 'declined').length;
  const approved = reqs.length - waiting - declined;
  const parts = [];
  if (approved) parts.push(`${approved} approved`);
  if (waiting) parts.push(`${waiting} waiting for your manager`);
  if (declined) parts.push(`${declined} declined`);
  return esc(parts.join(', '));
}
function reportPeerSummary(reqs) {
  if (!reqs.length) return '<span class="muted">None proposed</span>';
  const waiting = reqs.filter((p) => p.status === 'proposed').length;
  const submitted = reqs.filter((p) => p.status === 'submitted').length;
  const approved = reqs.filter((p) => ['approved', 'submitted'].includes(p.status)).length;
  return `${esc(`${approved} approved, ${submitted} submitted`)}${waiting ? ` · <a href="/peers">${waiting} to approve</a>` : ''}`;
}

function myReviewsPage(ctx, d) {
  const { cycle, myReview, myPeers, waiting, reports, now } = d;
  let body = `<h1>My reviews</h1>${noticeBox(d.notice)}`;
  if (!cycle) {
    body += '<section class="card"><p>No review cycle is open right now.</p></section>';
  } else {
    body += `<section class="card" aria-labelledby="my-review-h"><h2 id="my-review-h">My review · ${esc(cycle.name)}</h2>`;
    if (!myReview) {
      body += '<p>You are not in this review cycle.</p>';
    } else {
      body += `<table><thead><tr><th>Step</th><th>Due</th><th>Status</th></tr></thead><tbody>
<tr><td>Self review</td><td>${esc(fmtDate(cycle.self_due))}</td><td>${selfStepStatus(myReview, cycle, now, true)}</td></tr>
<tr><td>Peer feedback</td><td>${esc(fmtDate(cycle.peer_due))}</td><td>${myPeerSummary(myPeers)} <a href="/peers">Peers</a></td></tr>
<tr><td>Manager review</td><td>${esc(fmtDate(cycle.manager_due))}</td><td>${myReview.released_at ? '<span class="badge ok">Shared</span>' : '<span class="muted">Shared at release</span>'}</td></tr>
<tr><td>Release</td><td>${esc(fmtDate(cycle.release_on))}</td><td>${myReview.released_at ? `<span class="badge ok">Released ${esc(fmtDate(localDate(new Date(myReview.released_at))))}</span>` : '<span class="muted">Not released</span>'}</td></tr>
<tr><td>Acknowledgement</td><td>After release</td><td>${myReview.acknowledged_at ? `<span class="badge ok">Acknowledged ${esc(fmtDate(localDate(new Date(myReview.acknowledged_at))))}</span>` : myReview.released_at ? `<span class="badge warn">Waiting for you</span> <a href="/reviews/${esc(myReview.id)}#acknowledgement">Acknowledge</a>` : '<span class="muted">After release</span>'}</td></tr>
</tbody></table><div class="actions"><a href="/reviews/${esc(myReview.id)}">Open my review</a></div>`;
    }
    body += '</section>';
    body += `<section class="card" aria-labelledby="peer-h"><h2 id="peer-h">Peer requests waiting for me</h2>`;
    const open = waiting.filter((w) => w.status === 'approved');
    const done = waiting.filter((w) => w.status !== 'approved');
    body += open.length
      ? `<ul>${open.map((w) => `<li>${esc(w.employee_name)} asked for your feedback (due ${esc(fmtDate(w.peer_due))})${isPast(w.peer_due, now) ? ' <span class="badge late">Closed</span>' : ''} · <a href="/reviews/${esc(w.review_id)}/peer">Peer feedback for ${esc(w.employee_name)}</a></li>`).join('')}</ul>`
      : '<p class="muted">Nothing waiting for you.</p>';
    if (done.length) {
      body += `<h3>Done</h3><ul>${done.map((w) => `<li>${esc(w.employee_name)}: ${w.status === 'submitted' ? 'you submitted your feedback' : 'you declined'} · <a href="/reviews/${esc(w.review_id)}/peer">Peer feedback for ${esc(w.employee_name)}</a></li>`).join('')}</ul>`;
    }
    body += '</section>';
    if (reports.length) {
      body += `<section class="card" aria-labelledby="reports-h"><h2 id="reports-h">My reports' reviews</h2>
<table><thead><tr><th>Employee</th><th>Self review</th><th>Peers</th><th>Manager review</th><th></th></tr></thead><tbody>
${reports.map((r) => `<tr><td>${esc(r.employee_name)}</td><td>${selfStepStatus(r, cycle, now, false)}</td><td>${reportPeerSummary((d.reportPeers || {})[r.id] || [])}</td><td>${esc(statusLabel(r.manager_status))}${r.released_at ? ' · Released' : ''}${r.acknowledged_at ? ' · Acknowledged' : ''}</td><td><a href="/reviews/${esc(r.id)}">Open ${esc(r.employee_name)}'s review</a></td></tr>`).join('')}
</tbody></table></section>`;
    }
  }
  if (d.pastReviews && d.pastReviews.length) {
    body += `<section class="card"><h2>Earlier reviews</h2><ul>${d.pastReviews.map((r) => `<li><a href="/reviews/${esc(r.id)}">${esc(r.cycle_name)}</a></li>`).join('')}</ul></section>`;
  }
  return layout(ctx, { title: 'My reviews', body });
}

// ---------- review page ----------
function answerMap(rows) {
  const m = {};
  for (const a of rows) m[a.question_id] = a;
  return m;
}

function readOnlyAnswers(questions, amap, employeeName) {
  return `<dl class="answers">${questions.map((q) => {
    const a = amap[q.id];
    const txt = q.kind === 'rating' ? (a && a.rating ? rules.ratingText(q, a.rating) : '') : (a && a.text) || '';
    return `<dt>${esc(rules.peerQuestionText(q.text, employeeName))}</dt><dd>${txt ? esc(txt) : '<span class="muted">No answer</span>'}</dd>`;
  }).join('')}</dl>`;
}

// A labelled answer form (self or peer section). Field names are q_<question id>.
function answerForm({ action, questions, values, errorsByQ, submitLabel, employeeName }) {
  const field = (q) => {
    const name = `q_${q.id}`;
    const v = values[q.id] || {};
    const err = errorsByQ[q.id] ? `<p class="hint" style="color:#8a1c12" id="${name}-err">${esc(errorsByQ[q.id])}</p>` : '';
    const req = q.required ? ' <span class="muted">(required)</span>' : '';
    if (q.kind === 'rating') {
      const labels = rules.ratingLabels(q);
      return `<label for="${name}">${esc(rules.peerQuestionText(q.text, employeeName))}${req}</label>
<select id="${name}" name="${name}"${err ? ` aria-describedby="${name}-err" aria-invalid="true"` : ''}><option value="">Choose a rating</option>${[1, 2, 3, 4, 5].map((n) => `<option value="${n}"${Number(v.rating) === n ? ' selected' : ''}>${n}, ${esc(labels[n])}</option>`).join('')}</select>${err}`;
    }
    return `<label for="${name}">${esc(rules.peerQuestionText(q.text, employeeName))}${req}</label>
<textarea id="${name}" name="${name}" maxlength="4000"${err ? ` aria-describedby="${name}-err" aria-invalid="true"` : ''}>${esc(v.text || '')}</textarea>
<p class="hint">20 to 4,000 characters.</p>${err}`;
  };
  return `<form method="post" action="${esc(action)}" novalidate>
${questions.map(field).join('\n')}
<div class="actions"><button type="submit" name="action" value="save" class="secondary">Save draft</button>
<button type="submit" name="action" value="submit">${esc(submitLabel)}</button></div></form>`;
}

function selfForm(review, questions, values, errorsByQ) {
  return answerForm({ action: `/reviews/${review.id}/self`, questions, values, errorsByQ, submitLabel: 'Submit self review', employeeName: '' });
}

// How a peer request's status reads to the manager and admins.
function peerStatusText(p) {
  switch (p.status) {
    case 'proposed': return 'Proposed, waiting for the manager';
    case 'approved': return 'Approved, feedback not submitted yet';
    case 'submitted': return `Feedback submitted ${fmtDate(localDate(new Date(p.submitted_at)))}`;
    case 'declined': return 'Declined by the manager';
    case 'peer_declined': return 'The peer declined to give feedback';
    default: return p.status;
  }
}
// How it reads to the employee: who submitted or declined stays hidden (feedback is anonymous at release).
function peerStatusForEmployee(p) {
  if (p.status === 'proposed') return 'Waiting for your manager';
  if (p.status === 'declined') return 'Declined by your manager';
  return 'Approved';
}

function reviewPage(ctx, d) {
  const { review, cycle, employee, manager, template, vis, now, selfAnswers, managerAnswers, peerRequests, peerAnswers } = d;
  const viewer = ctx.user;
  const isEmployee = vis.role === 'employee';
  const selfQs = rules.questionsFor(template.questions, 'self');
  const mgrQs = rules.questionsFor(template.questions, 'manager');
  const peerQs = rules.questionsFor(template.questions, 'peer');
  let body = `<h1>${esc(employee.name)} · ${esc(cycle.name)} review</h1>`;
  body += noticeBox(d.notice);
  body += alertBox(d.errors && d.errors.length ? [d.errorTitle, ...d.errors.map((e) => e.message)] : d.error);
  body += `<p class="muted">${esc(employee.title)}${employee.team ? ' · ' + esc(employee.team) : ''} · Manager: ${esc(manager ? manager.name : '')} · Cycle status: ${esc(cycle.status)}</p>`;
  if (review.released_at) body += `<p data-testid="released"><span class="badge ok">Released</span> ${esc(fmtDateTime(review.released_at))}. This review is read-only.</p>`;

  // Timeline of steps
  const t = [];
  t.push(`<li>Launched ${esc(cycle.launched_at ? fmtDateLong(localDate(new Date(cycle.launched_at))) : '')}</li>`);
  t.push(`<li>Self review, due ${esc(fmtDate(cycle.self_due))}: ${selfStepStatus(review, cycle, now, isEmployee || viewer.role === 'admin')}</li>`);
  if (vis.peerRequestList) {
    const approved = peerRequests.filter((p) => ['approved', 'submitted'].includes(p.status)).length;
    const submitted = peerRequests.filter((p) => p.status === 'submitted').length;
    t.push(`<li>Peer feedback, due ${esc(fmtDate(cycle.peer_due))}: ${approved} approved, ${submitted} submitted</li>`);
  } else {
    t.push(`<li>Peer feedback, due ${esc(fmtDate(cycle.peer_due))}</li>`);
  }
  if (isEmployee) t.push(`<li>Manager review, due ${esc(fmtDate(cycle.manager_due))}: ${review.released_at ? 'shared' : 'shared with you at release'}</li>`);
  else t.push(`<li>Manager review, due ${esc(fmtDate(cycle.manager_due))}: ${review.manager_status === 'submitted' ? `Submitted ${esc(fmtDate(localDate(new Date(review.manager_submitted_at))))}` : esc(statusLabel(review.manager_status))}</li>`);
  t.push(`<li>Release on ${esc(fmtDate(cycle.release_on))}: ${review.released_at ? `Released ${esc(fmtDate(localDate(new Date(review.released_at))))}` : 'Not released'}</li>`);
  t.push(`<li>Acknowledgement: ${review.acknowledged_at ? `Acknowledged ${esc(fmtDate(localDate(new Date(review.acknowledged_at))))}` : (review.released_at ? 'Waiting' : 'After release')}</li>`);
  body += `<section class="card" aria-labelledby="timeline-h"><h2 id="timeline-h">Timeline</h2><ol class="timeline">${t.join('')}</ol></section>`;

  // Self review
  body += `<section class="card" aria-labelledby="self-h" id="self-review"><h2 id="self-h">Self review</h2>`;
  if (isEmployee) {
    if (d.selfEditable) {
      const values = d.formValues || Object.fromEntries(Object.entries(answerMap(selfAnswers)).map(([k, a]) => [k, { text: a.text, rating: a.rating }]));
      const errorsByQ = {};
      for (const e of d.errors || []) if (e.questionId) errorsByQ[e.questionId] = e.message;
      body += `<p class="hint">Status: ${esc(statusLabel(review.self_status))}. Due ${esc(fmtDate(cycle.self_due))}. Save a draft any time; once submitted it becomes read-only and your manager can read it.</p>`;
      body += selfForm(review, selfQs, values, errorsByQ);
    } else {
      body += `<p class="hint">${review.self_status === 'submitted' ? `Submitted ${esc(fmtDateTime(review.self_submitted_at))}. Read-only.` : esc(d.selfLockedReason || 'Read-only.')}</p>`;
      body += readOnlyAnswers(selfQs, answerMap(selfAnswers), employee.name);
    }
  } else if (vis.selfSection) {
    body += `<p class="hint">Submitted ${esc(fmtDateTime(review.self_submitted_at))}.</p>${readOnlyAnswers(selfQs, answerMap(selfAnswers), employee.name)}`;
    if (d.reopen && d.reopen.self) body += reopenForm(review, 'self', employee, d);
  } else {
    body += `<p data-testid="self-not-submitted">${esc(rules.selfNotSubmittedMessage(employee))}</p>`;
  }
  body += '</section>';

  // Peers (who was asked)
  if (vis.peerRequestList) {
    const pending = peerRequests.filter((p) => p.status === 'proposed').length;
    const decideLink = vis.role === 'manager' && pending ? `<p><a href="/peers">Approve or decline peers (${pending} waiting)</a></p>` : '';
    body += `<section class="card" aria-labelledby="peers-h"><h2 id="peers-h">Peers</h2>${peerRequests.length
      ? `<table><thead><tr><th>Peer</th><th>Status</th><th>Reason</th></tr></thead><tbody>${peerRequests.map((p) => `<tr><td>${esc(p.peer_name)}</td><td>${esc(peerStatusText(p))}</td><td>${esc(p.reason || '')}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">No peers proposed yet.</p>'}${decideLink}</section>`;
  } else if (isEmployee) {
    body += `<section class="card" aria-labelledby="peers-h"><h2 id="peers-h">Peers you proposed</h2>${peerRequests.length
      ? `<ul>${peerRequests.map((p) => `<li>${esc(p.peer_name)}: ${esc(peerStatusForEmployee(p))}${p.status === 'declined' && p.reason ? ` (reason: ${esc(p.reason)})` : ''}</li>`).join('')}</ul>`
      : '<p class="muted">No peers proposed yet.</p>'}${cycle.status === 'active' && !review.released_at ? '<p><a href="/peers">Propose peers</a></p>' : ''}</section>`;
  }

  // Peer feedback
  if (vis.peerAllNamed) {
    const byPeer = {};
    for (const a of peerAnswers) (byPeer[a.author_id] = byPeer[a.author_id] || []).push(a);
    const submittedReqs = peerRequests.filter((p) => p.status === 'submitted');
    body += `<section class="card" aria-labelledby="peerfb-h"><h2 id="peerfb-h">Peer feedback</h2>${submittedReqs.length
      ? submittedReqs.map((p) => `<div class="peer-feedback" data-testid="peer-feedback-${esc(p.peer_id)}"><h3>${esc(p.peer_name)}</h3><p class="hint">Submitted ${esc(fmtDateTime(p.submitted_at))}</p>${readOnlyAnswers(peerQs, answerMap(byPeer[p.peer_id] || []), employee.name)}</div>`).join('')
      : '<p class="muted">No peer feedback submitted yet.</p>'}</section>`;
  } else if (vis.peerSharedAnonymous) {
    body += `<section class="card" aria-labelledby="peerfb-h" data-testid="peer-feedback-shared"><h2 id="peerfb-h">Peer feedback</h2><p class="hint">Shared without names, in random order.</p>${d.anonymousPeerBlocks.map((block, i) => `<h3>Peer ${i + 1}</h3>${readOnlyAnswers(peerQs, answerMap(block), employee.name)}`).join('')}</section>`;
  }

  // Manager review
  const amap = answerMap(managerAnswers);
  const nonOverall = mgrQs.filter((q) => !rules.isOverallQuestion(q));
  if (d.managerEditable) {
    // The manager's form (R3 + R4). Field names q_<question id>, including q_overall.
    const values = d.managerValues || Object.fromEntries(Object.entries(amap).map(([k, a]) => [k, { text: a.text, rating: a.rating }]));
    const errorsByQ = {};
    for (const e of d.errors || []) if (e.questionId) errorsByQ[e.questionId] = e.message;
    const first = rules.firstName(employee.name);
    body += `<section class="card" aria-labelledby="mgr-h" id="manager-review" data-testid="manager-section"><h2 id="mgr-h">Manager review</h2>
<p class="hint">Status: ${esc(statusLabel(review.manager_status))}. Due ${esc(fmtDate(cycle.manager_due))}. Save a draft any time; once submitted it becomes read-only. ${esc(first)} sees it, with the final rating, only after release.</p>
${d.managerOrder && !d.managerOrder.ok ? `<p class="hint" data-testid="r4-hint">You can save a draft now. You can submit after ${esc(fmtShort(cycle.self_due))}, or as soon as ${esc(first)} submits ${esc(rules.possessive(employee.pronouns))} self review.</p>` : ''}
${answerForm({ action: `/reviews/${review.id}/manager`, questions: mgrQs, values, errorsByQ, submitLabel: 'Submit manager review', employeeName: employee.name })}</section>`;
  } else if (vis.managerSection) {
    body += `<section class="card" aria-labelledby="mgr-h" id="manager-review" data-testid="manager-section"><h2 id="mgr-h">Manager review</h2>`;
    if (!managerAnswers.length && review.manager_status === 'not_started') body += '<p class="muted">Not started.</p>';
    else {
      const when = review.manager_status === 'submitted' && review.manager_submitted_at ? ` ${esc(fmtDateTime(review.manager_submitted_at))}` : '';
      body += `<p class="hint">Status: ${esc(statusLabel(review.manager_status))}${when}.${review.manager_status === 'submitted' ? ' Read-only.' : ''}</p>${isEmployee ? '' : `<p class="muted">Written by ${esc(manager ? manager.name : '')}.</p>`}${readOnlyAnswers(nonOverall, amap, employee.name)}`;
      if (!isEmployee) {
        const overall = review.overall_rating || (amap.overall && amap.overall.rating);
        if (overall) body += `<p data-testid="overall-rating"><strong>Overall rating:</strong> ${esc(rules.ratingText({ id: 'overall' }, overall))}</p>`;
      }
    }
    if (d.reopen && d.reopen.manager) body += reopenForm(review, 'manager', employee, d);
    body += '</section>';
  } else if (isEmployee && !review.released_at) {
    body += `<section class="card" aria-labelledby="mgr-h"><h2 id="mgr-h">Manager review</h2><p class="muted">Your manager's review is shared with you when the review is released (release on ${esc(fmtDate(cycle.release_on))}).</p></section>`;
  } else if (!isEmployee) {
    body += `<section class="card" aria-labelledby="mgr-h"><h2 id="mgr-h">Manager review</h2><p class="muted">${esc(statusLabel(review.manager_status))}. ${esc(manager ? manager.name : 'The manager')}'s review is shown here once it is submitted.</p></section>`;
  }

  // Calibration (never for the employee)
  if (vis.calibration && review.calibrated_rating != null) {
    body += `<section class="card" aria-labelledby="cal-h" data-testid="calibration"><h2 id="cal-h">Calibration</h2><p>Rating before calibration: ${esc(rules.ratingText({ id: 'overall' }, review.overall_rating))}</p><p>Calibrated rating: ${esc(rules.ratingText({ id: 'overall' }, review.calibrated_rating))}</p><p data-testid="calibration-reason">Reason: ${esc(review.calibration_reason)}</p><p class="hint">${esc(employee.name)} sees only the final rating, never this reason or the rating before calibration.</p></section>`;
  }

  // Final rating
  const fr = rules.finalRating(review);
  if (vis.finalRating && fr != null) {
    body += `<section class="card" aria-labelledby="final-h"><h2 id="final-h">Final rating</h2><p data-testid="final-rating"><strong>${esc(rules.ratingText({ id: 'overall' }, fr))}</strong></p></section>`;
  }

  // Acknowledgement (R8): the employee's form after release; the record is visible to the employee, manager and admins.
  if (review.acknowledged_at) {
    body += `<section class="card" aria-labelledby="ack-h" id="acknowledgement"><h2 id="ack-h">Acknowledgement</h2><p data-testid="acknowledged"><span class="badge ok">Acknowledged</span> ${esc(fmtDateTime(review.acknowledged_at))}. Nothing in this review can change now.</p>${review.acknowledgement_comment ? `<p data-testid="acknowledgement-comment">Comment: ${esc(review.acknowledgement_comment)}</p>` : ''}</section>`;
  } else if (d.canAcknowledge) {
    body += `<section class="card" aria-labelledby="ack-h" id="acknowledgement"><h2 id="ack-h">Acknowledgement</h2>
<p class="hint">Acknowledging records that you have read your review; it doesn't mean you agree with it. You can add a comment for your manager and people operations. After you acknowledge, nothing in the review can change.</p>
<form method="post" action="/reviews/${esc(review.id)}/acknowledge" novalidate>
<label for="ack-comment">Comment (optional)</label>
<textarea id="ack-comment" name="comment" maxlength="${rules.ACK_COMMENT_MAX}">${esc(d.ackValue || '')}</textarea>
<p class="hint">Up to 1,000 characters.</p>
<div class="actions"><button type="submit">Acknowledge review</button></div></form></section>`;
  } else if (review.released_at) {
    body += `<section class="card" aria-labelledby="ack-h" id="acknowledgement"><h2 id="ack-h">Acknowledgement</h2><p class="muted">Waiting for ${esc(employee.name)} to acknowledge.</p></section>`;
  }
  return layout(ctx, { title: `${employee.name} · ${cycle.name}`, body });
}

// Admin: reopen a submitted section (before release) with a reason. The author is emailed.
function reopenForm(review, section, employee, d) {
  const id = `reopen-${section}-reason`;
  const author = section === 'self' ? employee.name : 'the manager';
  const value = (d.reopenValues || {})[`reopen_${section}`] || '';
  return `<form method="post" action="/reviews/${esc(review.id)}/reopen" novalidate class="reopen" style="margin-top:1rem">
<input type="hidden" name="section" value="${section}">
<label for="${id}">Reason for reopening the ${section} review</label>
<textarea id="${id}" name="reason" maxlength="${rules.REASON_MAX}" style="min-height:3.5rem">${esc(value)}</textarea>
<p class="hint">People operations only, before release. The section goes back to draft and ${esc(author)} is emailed the reason.${section === 'manager' ? ' Its overall rating counts again when it is resubmitted, and any calibration is cleared.' : ''}</p>
<div class="actions" style="margin-top:.4rem"><button type="submit" class="secondary">Reopen ${section} review</button></div></form>`;
}

// ---------- people ----------
function peoplePage(ctx, { people, notice }) {
  const byId = Object.fromEntries(people.map((p) => [p.id, p]));
  const body = `<h1>People</h1>${noticeBox(notice)}<p><a href="/people/new">Add a person</a></p>
<table><thead><tr><th>Name</th><th>Email</th><th>Title</th><th>Team</th><th>Manager</th><th>Role</th><th>Start date</th><th>Active</th><th></th></tr></thead><tbody>
${people.map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.email)}</td><td>${esc(p.title)}</td><td>${esc(p.team)}</td><td>${esc(p.manager_id && byId[p.manager_id] ? byId[p.manager_id].name : '')}</td><td>${esc(p.role)}</td><td>${esc(p.start_date)}</td><td>${p.active ? 'Yes' : 'No'}</td><td><a href="/people/${esc(p.id)}/edit">Edit ${esc(p.name)}</a> · <a href="/people/${esc(p.id)}/history">History of ${esc(p.name)}</a></td></tr>`).join('')}
</tbody></table>`;
  return layout(ctx, { title: 'People', body });
}

function personForm(ctx, { person, people, errors, isNew }) {
  const p = person || { role: 'member', active: 1, pronouns: 'they', start_date: '' };
  const action = isNew ? '/people' : `/people/${esc(p.id)}`;
  const managers = people.filter((x) => !p.id || x.id !== p.id);
  const body = `<h1>${isNew ? 'Add a person' : `Edit ${esc(p.name)}`}</h1>${alertBox(errors)}
<form method="post" action="${action}">
<label for="name">Name</label><input id="name" type="text" name="name" value="${esc(p.name)}" required>
<label for="email">Email</label><input id="email" type="email" name="email" value="${esc(p.email)}" required>
<label for="title">Title</label><input id="title" type="text" name="title" value="${esc(p.title)}">
<label for="team">Team</label><input id="team" type="text" name="team" value="${esc(p.team)}">
<label for="manager_id">Manager</label><select id="manager_id" name="manager_id"><option value="">No manager (top of the company)</option>${managers.map((m) => `<option value="${esc(m.id)}"${p.manager_id === m.id ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
<label for="role">Role</label><select id="role" name="role"><option value="member"${p.role === 'member' ? ' selected' : ''}>Member</option><option value="admin"${p.role === 'admin' ? ' selected' : ''}>Admin (people operations)</option></select>
<label for="start_date">Start date</label><input id="start_date" type="date" name="start_date" value="${esc(p.start_date)}" required>
<label for="pronouns">Pronouns (used in messages such as "hasn't submitted his self review")</label><select id="pronouns" name="pronouns">${[['he', 'he / his'], ['she', 'she / her'], ['they', 'they / their']].map(([v, l]) => `<option value="${v}"${p.pronouns === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
<div class="inline" style="margin-top:1rem"><input id="active" type="checkbox" name="active" value="1"${p.active ? ' checked' : ''}><label for="active">Active</label></div>
<div class="actions"><button type="submit">${isNew ? 'Add person' : 'Save person'}</button><a href="/people">Cancel</a></div>
</form>`;
  return layout(ctx, { title: isNew ? 'Add a person' : `Edit ${p.name}`, body });
}

// ---------- templates ----------
function templatesPage(ctx, { templates, inUse, notice }) {
  const body = `<h1>Templates</h1>${noticeBox(notice)}<p><a href="/templates/new">New template</a></p>
<table><thead><tr><th>Name</th><th>Questions</th><th>Status</th><th></th></tr></thead><tbody>
${templates.map((t) => `<tr><td>${esc(t.name)}</td><td>${t.questions.length}</td><td>${inUse[t.id] ? 'In use by a launched cycle (read-only)' : 'Editable'}</td><td><a href="/templates/${esc(t.id)}">Open ${esc(t.name)}</a></td></tr>`).join('')}
</tbody></table>`;
  return layout(ctx, { title: 'Templates', body });
}

const KIND_OPTS = [['text', 'Text'], ['rating', 'Rating 1 to 5']];
const AUD_OPTS = [['both', 'Self and manager'], ['self', 'Self only'], ['manager', 'Manager only'], ['peer', 'Peer']];

function templateForm(ctx, { template, errors, isNew, readOnly, notice }) {
  const t = template || { name: '', questions: [] };
  let body = `<h1>${isNew ? 'New template' : esc(t.name)}</h1>${noticeBox(notice)}${alertBox(errors)}`;
  const audLabel = Object.fromEntries(AUD_OPTS);
  if (readOnly) {
    body += `<p class="hint">This template is used by a launched cycle, so its questions are fixed.</p>
<table><thead><tr><th>Question</th><th>Kind</th><th>Audience</th><th>Required</th></tr></thead><tbody>
${t.questions.map((q) => `<tr><td>${esc(q.text)}</td><td>${esc(q.kind)}</td><td>${esc(audLabel[q.audience])}</td><td>${q.required ? 'Yes' : 'No'}</td></tr>`).join('')}</tbody></table>
<form method="post" action="/templates/${esc(t.id)}/duplicate"><div class="actions"><button type="submit">Duplicate template</button></div></form>`;
    return layout(ctx, { title: t.name, body });
  }
  const rows = t.questions.filter((q) => !rules.isOverallQuestion(q));
  const blanks = 3;
  const row = (q, i) => {
    q = q || { id: '', text: '', kind: 'text', audience: 'both', required: true };
    return `<fieldset style="border:1px solid #dde1e7;border-radius:8px;margin:.8rem 0;padding:.6rem 1rem"><legend>Question ${i + 1}${q.id ? '' : ' (new)'}</legend>
<input type="hidden" name="q${i}_id" value="${esc(q.id)}">
<label for="q${i}_text">Question text</label><input id="q${i}_text" type="text" name="q${i}_text" value="${esc(q.text)}">
<div class="inline"><label for="q${i}_kind">Kind</label><select id="q${i}_kind" name="q${i}_kind">${KIND_OPTS.map(([v, l]) => `<option value="${v}"${q.kind === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
<label for="q${i}_audience">Audience</label><select id="q${i}_audience" name="q${i}_audience">${AUD_OPTS.map(([v, l]) => `<option value="${v}"${q.audience === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
<input id="q${i}_required" type="checkbox" name="q${i}_required" value="1"${q.required ? ' checked' : ''}><label for="q${i}_required">Required</label>
${q.id ? `<input id="q${i}_remove" type="checkbox" name="q${i}_remove" value="1"><label for="q${i}_remove">Remove</label>` : ''}</div></fieldset>`;
  };
  const all = [...rows, ...Array(blanks).fill(null)];
  body += `<form method="post" action="${isNew ? '/templates' : `/templates/${esc(t.id)}`}">
<label for="tpl-name">Template name</label><input id="tpl-name" type="text" name="name" value="${esc(t.name)}">
<p class="hint">Peer questions may use {name} for the employee's first name. Leave a new question's text empty to skip it. Every template also has a required manager question "Overall rating" (1 to 5).</p>
<input type="hidden" name="question_count" value="${all.length}">
${all.map(row).join('')}
<div class="actions"><button type="submit">${isNew ? 'Create template' : 'Save template'}</button><a href="/templates">Cancel</a></div></form>`;
  return layout(ctx, { title: isNew ? 'New template' : t.name, body });
}

// ---------- cycles ----------
function cyclesPage(ctx, { cycles, templatesById, counts, notice }) {
  const body = `<h1>Cycles</h1>${noticeBox(notice)}<p><a href="/cycles/new">New cycle</a></p>
<table><thead><tr><th>Name</th><th>Status</th><th>Template</th><th>Self due</th><th>Release on</th><th>Reviews</th><th></th></tr></thead><tbody>
${cycles.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.status)}</td><td>${esc(templatesById[c.template_id] ? templatesById[c.template_id].name : '')}</td><td>${esc(fmtDateLong(c.self_due))}</td><td>${esc(fmtDateLong(c.release_on))}</td><td>${counts[c.id] || 0}</td><td><a href="/cycles/${esc(c.id)}">Open ${esc(c.name)}</a></td></tr>`).join('')}
</tbody></table>`;
  return layout(ctx, { title: 'Cycles', body });
}

function cycleFormFields(c, templates) {
  return `<label for="cycle-name">Name</label><input id="cycle-name" type="text" name="name" value="${esc(c.name)}" placeholder="H1 2027">
<label for="template_id">Template</label><select id="template_id" name="template_id">${templates.map((t) => `<option value="${esc(t.id)}"${c.template_id === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
<label for="start_date_cutoff">Start date cutoff</label><input id="start_date_cutoff" type="date" name="start_date_cutoff" value="${esc(c.start_date_cutoff)}"><p class="hint">People who started after this date are not included.</p>
<label for="self_due">Self review due</label><input id="self_due" type="date" name="self_due" value="${esc(c.self_due)}">
<label for="peer_due">Peer feedback due</label><input id="peer_due" type="date" name="peer_due" value="${esc(c.peer_due)}">
<label for="manager_due">Manager review due</label><input id="manager_due" type="date" name="manager_due" value="${esc(c.manager_due)}">
<label for="release_on">Release on</label><input id="release_on" type="date" name="release_on" value="${esc(c.release_on)}">
<div class="inline" style="margin-top:1rem"><input id="share_peer_feedback" type="checkbox" name="share_peer_feedback" value="1"${c.share_peer_feedback ? ' checked' : ''}><label for="share_peer_feedback">Share peer feedback with the employee at release</label></div>
<label for="peer_min_for_sharing">Minimum peers who must submit before feedback is shared</label><input id="peer_min_for_sharing" type="number" name="peer_min_for_sharing" min="1" max="10" value="${esc(c.peer_min_for_sharing == null ? 2 : c.peer_min_for_sharing)}">`;
}

function cycleNewPage(ctx, { cycle, templates, errors }) {
  const c = cycle || { share_peer_feedback: 1, peer_min_for_sharing: 2 };
  const body = `<h1>New cycle</h1>${alertBox(errors)}<form method="post" action="/cycles">${cycleFormFields(c, templates)}
<div class="actions"><button type="submit">Create cycle</button><a href="/cycles">Cancel</a></div></form>`;
  return layout(ctx, { title: 'New cycle', body });
}

function cycleDetailPage(ctx, d) {
  const { cycle, template, templates, reviews, errors, notice, now, formValues } = d;
  let body = `<h1>${esc(cycle.name)}</h1>${noticeBox(notice)}${alertBox(errors)}
<p class="muted">Status: <strong data-testid="cycle-status">${esc(cycle.status)}</strong> · Template: ${esc(template ? template.name : '')}${cycle.launched_at ? ` · Launched ${esc(fmtDateTime(cycle.launched_at))}` : ''}${cycle.closed_at ? ` · Closed ${esc(fmtDateTime(cycle.closed_at))}` : ''}</p>`;
  if (cycle.status === 'draft') {
    body += `<section class="card"><h2>Edit draft</h2><form method="post" action="/cycles/${esc(cycle.id)}">${cycleFormFields(formValues || cycle, templates)}
<div class="actions"><button type="submit" class="secondary">Save cycle</button></div></form></section>
<section class="card"><h2>Launch</h2><p>Launching creates one review for every active person with a manager whose start date is on or before ${esc(fmtDateLong(cycle.start_date_cutoff))}, fixes each review's manager, and emails each employee.</p>
<form method="post" action="/cycles/${esc(cycle.id)}/launch"><button type="submit">Launch cycle</button></form></section>`;
  } else {
    body += `<section class="card"><h2>Schedule</h2><ul>
<li>Start date cutoff: ${esc(fmtDateLong(cycle.start_date_cutoff))}</li><li>Self review due: ${esc(fmtDateLong(cycle.self_due))}</li>
<li>Peer feedback due: ${esc(fmtDateLong(cycle.peer_due))}</li><li>Manager review due: ${esc(fmtDateLong(cycle.manager_due))}</li>
<li>Release on: ${esc(fmtDateLong(cycle.release_on))}</li><li>Peer feedback shared: ${cycle.share_peer_feedback ? `yes, when at least ${esc(cycle.peer_min_for_sharing)} peers submit` : 'no'}</li></ul></section>`;
  }
  if (cycle.status !== 'draft') {
    const day = (iso) => esc(fmtDate(localDate(new Date(iso))));
    const peers = (r) => (r.peers ? `${r.peers.approved} approved, ${r.peers.submitted} submitted${r.peers.proposed ? `, ${r.peers.proposed} to approve` : ''}` : '');
    body += `<p class="actions"><a href="/cycles/${esc(cycle.id)}/export.csv" download data-testid="export-csv">Export CSV</a></p>`;
    body += `<section class="card" aria-labelledby="reviews-h"><h2 id="reviews-h">Reviews (<span data-testid="review-count">${reviews.length}</span>)</h2>
<table><thead><tr><th>Employee</th><th>Team</th><th>Manager</th><th>Self review</th><th>Peers</th><th>Manager review</th><th>Released</th><th>Acknowledged</th><th></th></tr></thead><tbody>
${reviews.map((r) => `<tr data-testid="review-row-${esc(r.id)}"><td>${esc(r.employee_name)}</td><td>${esc(r.employee_team)}</td><td>${esc(r.manager_name)}</td><td>${esc(statusLabel(r.self_status))}${r.self_status === 'submitted' && r.self_submitted_at ? ` ${day(r.self_submitted_at)}` : ''}${r.self_status !== 'submitted' && isPast(cycle.self_due, now) ? ' <span class="badge late">Overdue</span>' : ''}</td><td>${esc(peers(r))}</td><td>${esc(statusLabel(r.manager_status))}${r.manager_status === 'submitted' && r.manager_submitted_at ? ` ${day(r.manager_submitted_at)}` : ''}</td><td>${r.released_at ? day(r.released_at) : 'No'}</td><td>${r.acknowledged_at ? day(r.acknowledged_at) : 'No'}</td><td><a href="/reviews/${esc(r.id)}">Open ${esc(r.employee_name)}'s review</a></td></tr>`).join('')}
</tbody></table></section>`;
    if (cycle.status === 'active') {
      ctx.hasReminderButton = true; // the dev panel then leaves out its own copy of the button
      body += overdueSection(cycle, d.overdue || []);
      body += remindersSection(cycle, d.lastReminderRun);
    }
    body += calibrationSection(ctx, cycle, reviews, d);
    if (cycle.status === 'active') body += releaseSection(ctx, cycle, reviews, now);
  }
  return layout(ctx, { title: cycle.name, body });
}

const overallText = (n) => (n == null ? '' : rules.ratingText({ id: rules.OVERALL_QUESTION_ID }, n));

// Section 9 screen 4: calibration, overall ratings by team with Calibrate on each (R6).
function calibrationSection(ctx, cycle, reviews, d) {
  const viewerId = ctx.user && ctx.user.id;
  const teams = {};
  for (const r of reviews) (teams[r.employee_team || 'No team'] = teams[r.employee_team || 'No team'] || []).push(r);
  const vals = d.calibrationValues || {};
  let html = `<section class="card" id="calibration" aria-labelledby="cal-h"><h2 id="cal-h">Calibration</h2>
<p class="hint">Overall ratings by team. Calibrating sets the final rating, needs a reason (${rules.CALIBRATION_REASON_MIN} to ${rules.CALIBRATION_REASON_MAX} characters) and emails the manager. The employee never sees the reason or the rating before calibration. Calibration is possible once the manager review is submitted, until release.</p>`;
  for (const team of Object.keys(teams).sort()) {
    const rows = teams[team];
    const tid = `team-${team.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const finals = rows.filter((r) => r.employee_id !== viewerId).map((r) => rules.finalRating(r)).filter((x) => x != null);
    const dist = [5, 4, 3, 2, 1].map((n) => [n, finals.filter((x) => x === n).length]).filter(([, c]) => c).map(([n, c]) => `${c} × ${n}`).join(', ');
    html += `<h3 id="${tid}">${esc(team)}</h3><p class="hint" data-testid="${tid}-distribution">Final ratings: ${finals.length ? esc(dist) : 'none yet'} (${finals.length} of ${rows.length} rated)</p>
<table aria-labelledby="${tid}"><thead><tr><th>Employee</th><th>Manager</th><th>Manager review</th><th>Overall rating</th><th>Calibrated rating</th><th>Final rating</th><th>Calibrate</th></tr></thead><tbody>`;
    for (const r of rows) {
      if (r.employee_id === viewerId) {
        html += `<tr data-testid="calibration-row-${esc(r.id)}"><td>${esc(r.employee_name)}</td><td>${esc(r.manager_name)}</td><td colspan="5" class="muted">Your own review: its ratings are hidden from you, and you can't calibrate it.</td></tr>`;
        continue;
      }
      const submitted = r.manager_status === 'submitted';
      let action;
      if (cycle.status !== 'active') action = '<span class="muted">Cycle closed</span>';
      else if (r.released_at) action = '<span class="muted">Released</span>';
      else if (!submitted) action = '<span class="muted">Waiting for the manager review</span>';
      else {
        const v = vals[r.id] || {};
        action = `<form method="post" action="/reviews/${esc(r.id)}/calibrate" novalidate>
<label for="cal-rating-${esc(r.id)}">Calibrated rating for ${esc(r.employee_name)}</label>
<select id="cal-rating-${esc(r.id)}" name="calibrated_rating"><option value="">Choose a rating</option>${[1, 2, 3, 4, 5].map((n) => `<option value="${n}"${String(v.calibrated_rating) === String(n) ? ' selected' : ''}>${esc(overallText(n))}</option>`).join('')}</select>
<label for="cal-reason-${esc(r.id)}">Reason for calibrating ${esc(r.employee_name)}</label>
<textarea id="cal-reason-${esc(r.id)}" name="reason" maxlength="${rules.CALIBRATION_REASON_MAX}" style="min-height:3.5rem">${esc(v.reason || '')}</textarea>
<div class="actions" style="margin-top:.4rem"><button type="submit">Calibrate ${esc(r.employee_name)}</button></div></form>`;
      }
      html += `<tr data-testid="calibration-row-${esc(r.id)}"><td><a href="/reviews/${esc(r.id)}">${esc(r.employee_name)}</a></td><td>${esc(r.manager_name)}</td><td>${esc(statusLabel(r.manager_status))}</td><td>${submitted ? esc(overallText(r.overall_rating)) : ''}</td><td>${r.calibrated_rating != null ? `${esc(overallText(r.calibrated_rating))}<br><span class="hint">Reason: ${esc(r.calibration_reason)}</span>` : ''}</td><td data-testid="final-rating-${esc(r.id)}">${submitted ? esc(overallText(rules.finalRating(r))) : ''}</td><td>${action}</td></tr>`;
    }
    html += '</tbody></table>';
  }
  return html + '</section>';
}

// Section 9 screen 4: release (R7), one by one or all at once, on or after release_on.
function releaseSection(ctx, cycle, reviews, now) {
  const viewerId = ctx.user && ctx.user.id;
  const ready = reviews.filter((r) => r.manager_status === 'submitted' && !r.released_at);
  const released = reviews.filter((r) => r.released_at).length;
  const waiting = reviews.length - ready.length - released;
  const open = localDate(now) >= cycle.release_on;
  let html = `<section class="card" id="release" aria-labelledby="release-h"><h2 id="release-h">Release</h2>
<p>Release on ${esc(fmtDateLong(cycle.release_on))}. Releasing shows the employee their manager review and final rating, makes the review read-only and emails them. Only reviews whose manager review is submitted can be released.</p>
${open ? '' : `<p class="hint" data-testid="release-not-yet">Reviews can be released on or after ${esc(fmtDate(cycle.release_on))}. Releasing earlier is refused.</p>`}
<p><span data-testid="release-ready-count">${ready.length}</span> ready to release · <span data-testid="released-count">${released}</span> released · ${waiting} waiting for the manager review.</p>`;
  if (ready.length) {
    html += `<table aria-label="Reviews ready to release"><thead><tr><th>Employee</th><th>Manager</th><th>Final rating</th><th></th></tr></thead><tbody>
${ready.map((r) => `<tr data-testid="release-row-${esc(r.id)}"><td>${esc(r.employee_name)}</td><td>${esc(r.manager_name)}</td><td>${r.employee_id === viewerId ? '<span class="muted">Hidden (your own review)</span>' : esc(overallText(rules.finalRating(r)))}</td><td><form method="post" action="/reviews/${esc(r.id)}/release" style="margin:0"><button type="submit">Release ${esc(r.employee_name)}'s review</button></form></td></tr>`).join('')}
</tbody></table>
<form method="post" action="/cycles/${esc(cycle.id)}/release"><div class="actions"><button type="submit">Release all ready reviews</button></div></form>`;
  } else {
    html += '<p class="muted">No reviews are ready to release.</p>';
  }
  return html + '</section>';
}

// ---------- peers (section 9, screen 3) ----------
function errorList(d) {
  return d.errors && d.errors.length ? alertBox([d.errorTitle, ...d.errors.map((e) => e.message)].filter(Boolean)) : alertBox(d.error);
}

function peersPage(ctx, d) {
  const { cycle, mine, reports, now } = d;
  let body = `<h1>Peers</h1>${noticeBox(d.notice)}${errorList(d)}`;
  if (!cycle) {
    body += '<section class="card"><p>No review cycle is open right now.</p></section>';
    return layout(ctx, { title: 'Peers', body });
  }
  body += `<p class="muted">${esc(cycle.name)} · Peer feedback due ${esc(fmtDate(cycle.peer_due))}. Propose 1 to ${rules.PEER_MAX} colleagues (not yourself or your manager); your manager approves or declines each one.</p>`;

  // Employee: my peers and the propose form
  body += `<section class="card" aria-labelledby="my-peers-h"><h2 id="my-peers-h">My peers</h2>`;
  if (!mine) {
    body += '<p>You are not in this review cycle.</p>';
  } else {
    const { requests, candidates, slotsLeft, window: win } = mine;
    body += requests.length
      ? `<table><thead><tr><th>Peer</th><th>Status</th><th>Reason</th></tr></thead><tbody>${requests.map((p) => `<tr><td>${esc(p.peer_name)}</td><td>${esc(peerStatusForEmployee(p))}</td><td>${p.status === 'declined' ? esc(p.reason || '') : ''}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">You haven\'t proposed any peers yet.</p>';
    if (!win.ok) {
      body += `<p class="hint" data-testid="propose-closed">${esc(win.closed ? `You can't propose peers any more. ${win.reason}` : win.reason)}</p>`;
    } else if (slotsLeft === 0) {
      body += `<p class="hint">You have ${rules.PEER_MAX} peers, the most you can have.</p>`;
    } else if (!candidates.length) {
      body += '<p class="hint">Nobody else can be proposed.</p>';
    } else {
      const chosen = d.proposeValues || [];
      const slot = (i) => `<label for="peer_${i}">Peer ${i}</label><select id="peer_${i}" name="peer_${i}"><option value="">Choose a person</option>${candidates.map((c) => `<option value="${esc(c.id)}"${chosen[i - 1] === c.id ? ' selected' : ''}>${esc(c.name)}${c.title ? ` (${esc(c.title)})` : ''}</option>`).join('')}</select>`;
      body += `<h3>Propose peers</h3><p class="hint">You can propose ${slotsLeft} more. Leave a box empty to skip it.</p>
<form method="post" action="/reviews/${esc(mine.review.id)}/peers">${Array.from({ length: slotsLeft }, (_, i) => slot(i + 1)).join('\n')}
<div class="actions"><button type="submit">Propose peers</button></div></form>`;
    }
  }
  body += '</section>';

  // Manager: my reports' peers
  if (reports.length) {
    body += `<section class="card" aria-labelledby="report-peers-h"><h2 id="report-peers-h">My reports' peers</h2>`;
    for (const { review, requests } of reports) {
      const win = rules.peerWindowState(review, cycle, now);
      body += `<h3 id="peers-of-${esc(review.id)}">${esc(review.employee_name)}'s peers</h3>`;
      if (!requests.length) { body += '<p class="muted">No peers proposed yet.</p>'; continue; }
      body += `<table aria-labelledby="peers-of-${esc(review.id)}"><thead><tr><th>Peer</th><th>Status</th><th>Reason</th><th>Decision</th></tr></thead><tbody>`;
      for (const p of requests) {
        let action = '';
        if (p.status === 'proposed') {
          const reasonVal = (d.declineValues || {})[p.id] || '';
          const err = (d.errors || []).find((e) => e.requestId === p.id);
          action = `${win.ok ? `<form method="post" action="/peer-requests/${esc(p.id)}/approve" style="margin:0 0 .6rem"><button type="submit">Approve ${esc(p.peer_name)}</button></form>` : `<p class="hint">${esc(win.reason)}</p>`}
<form method="post" action="/peer-requests/${esc(p.id)}/decline" novalidate>
<label for="reason-${esc(p.id)}">Reason for declining ${esc(p.peer_name)}</label>
<textarea id="reason-${esc(p.id)}" name="reason" maxlength="${rules.REASON_MAX}" style="min-height:3.5rem"${err ? ' aria-invalid="true"' : ''}>${esc(reasonVal)}</textarea>
<div class="actions" style="margin-top:.4rem"><button type="submit" class="secondary">Decline ${esc(p.peer_name)}</button></div></form>`;
        }
        body += `<tr><td>${esc(p.peer_name)}</td><td>${esc(p.status === 'proposed' ? 'Waiting for you' : peerStatusText(p))}</td><td>${esc(p.reason || '')}</td><td>${action}</td></tr>`;
      }
      body += '</tbody></table>';
    }
    body += '</section>';
  }
  return layout(ctx, { title: 'Peers', body });
}

// ---------- peer feedback form (R5; the peer sees only their own answers) ----------
function peerFeedbackPage(ctx, d) {
  const { review, cycle, employee, request, answers, state, questions } = d;
  const first = rules.firstName(employee.name);
  let body = `<h1>Peer feedback for ${esc(employee.name)} · ${esc(cycle.name)}</h1>${noticeBox(d.notice)}${errorList(d)}`;
  body += `<p class="muted">${esc(employee.name)} asked for your feedback. Due ${esc(fmtDate(cycle.peer_due))} (ends 23:59 America/Chicago). You see only your own answers here. ${esc(first)}'s manager reads them with your name${cycle.share_peer_feedback ? `; ${esc(first)} sees peer feedback only after release, without names, and only if at least ${esc(cycle.peer_min_for_sharing)} peers submit` : ''}.</p>`;
  const amap = answerMap(answers);
  body += `<section class="card" aria-labelledby="peer-form-h" id="peer-feedback"><h2 id="peer-form-h">Your feedback</h2>`;
  if (state.ok) {
    const values = d.formValues || Object.fromEntries(Object.entries(amap).map(([k, a]) => [k, { text: a.text, rating: a.rating }]));
    const errorsByQ = {};
    for (const e of d.errors || []) if (e.questionId) errorsByQ[e.questionId] = e.message;
    body += `<p class="hint">Status: ${answers.length ? 'Draft' : 'Not started'}. Save a draft any time before the end of ${esc(fmtDate(cycle.peer_due))}; once submitted it becomes read-only.</p>`;
    body += answerForm({ action: `/reviews/${review.id}/peer`, questions, values, errorsByQ, submitLabel: 'Submit peer feedback', employeeName: employee.name });
  } else if (request.status === 'submitted') {
    body += `<p class="hint" data-testid="peer-status">Submitted ${esc(fmtDateTime(request.submitted_at))}. Read-only.</p>${readOnlyAnswers(questions, amap, employee.name)}`;
  } else if (request.status === 'peer_declined') {
    body += `<p class="hint" data-testid="peer-status">You declined to give feedback. Reason: ${esc(request.reason || '')}</p>`;
  } else {
    body += `<p data-testid="peer-status" class="alert-inline"><strong>${esc(state.reason)}</strong> This form is closed.</p>`;
    if (answers.length) body += `<h3>Your unsubmitted draft</h3>${readOnlyAnswers(questions, amap, employee.name)}`;
  }
  body += '</section>';
  if (state.ok) {
    body += `<section class="card" aria-labelledby="peer-decline-h"><h2 id="peer-decline-h">Decline to give feedback</h2>
<p class="hint">If you can't give useful feedback on ${esc(first)}'s work, decline with a reason. The reason is shown to ${esc(first)}'s manager.</p>
<form method="post" action="/reviews/${esc(review.id)}/peer/decline" novalidate>
<label for="peer-decline-reason">Reason for declining</label>
<textarea id="peer-decline-reason" name="reason" maxlength="${rules.REASON_MAX}" style="min-height:3.5rem">${esc(d.declineValue || '')}</textarea>
<div class="actions"><button type="submit" class="secondary">Decline to give feedback</button></div></form></section>`;
  }
  return layout(ctx, { title: `Peer feedback for ${employee.name}`, body });
}

// ---------- outbox (admin) ----------
function outboxPage(ctx, { rows, kinds, filter, notice }) {
  const f = filter || {};
  ctx.hasReminderButton = true;
  const body = `<h1>Outbox</h1>${noticeBox(notice)}
<form method="post" action="/reminders/run" class="inline"><button type="submit">Run reminder job now</button><span class="hint">Sends today's reminder emails (R9). Running it twice sends nothing more.</span></form>
<p class="muted">Every email is written here first, then sent. No email provider is configured, so emails are marked <strong>logged</strong> instead of sent.</p>
<form method="get" action="/outbox" class="inline">
<label for="outbox-to">Recipient contains</label><input id="outbox-to" type="text" name="to" value="${esc(f.to || '')}">
<label for="outbox-kind">Kind</label><select id="outbox-kind" name="kind"><option value="">All kinds</option>${kinds.map((k) => `<option value="${esc(k)}"${f.kind === k ? ' selected' : ''}>${esc(k)}</option>`).join('')}</select>
<button type="submit">Filter</button>${f.to || f.kind ? ' <a href="/outbox">Clear</a>' : ''}
</form>
<p><span data-testid="outbox-count">${rows.length}</span> email${rows.length === 1 ? '' : 's'}, newest first.</p>
<table aria-label="Outbox"><thead><tr><th>#</th><th>Kind</th><th>To</th><th>Subject</th><th>Status</th><th>Body</th><th>Error</th></tr></thead><tbody>
${rows.map((n) => `<tr data-testid="outbox-row"><td>${esc(n.seq)}</td><td>${esc(n.kind)}</td><td>${esc(n.to_email)}</td><td>${esc(n.subject)}</td><td><span class="badge${n.status === 'failed' ? ' late' : n.status === 'sent' || n.status === 'logged' ? ' ok' : ''}">${esc(n.status)}</span></td><td><details><summary>Show body</summary><pre style="white-space:pre-wrap;font:inherit;margin:.4rem 0 0">${esc(n.body)}</pre></details></td><td>${esc(n.error || '')}</td></tr>`).join('')}
</tbody></table>`;
  return layout(ctx, { title: 'Outbox', body });
}

// ---------- Phase 4: overdue list and reminders (R9), on the Cycle dashboard ----------
function overdueWhat(it) {
  if (it.kind === 'self_review') return `${it.employee_name}'s self review`;
  if (it.kind === 'manager_review') return `${it.employee_name}'s manager review`;
  if (it.kind === 'peer_feedback') return `Peer feedback for ${it.employee_name}`;
  return `Approve or decline ${it.peer_name} as a peer for ${it.employee_name}`;
}
function overdueStatus(it) {
  if (it.kind === 'peer_feedback') return 'Approved, not submitted';
  if (it.kind === 'peer_approval') return 'Waiting for a decision';
  return statusLabel(it.status);
}
function overdueSection(cycle, items) {
  let html = `<section class="card" id="overdue" aria-labelledby="overdue-h"><h2 id="overdue-h">Overdue (<span data-testid="overdue-count">${items.length}</span>)</h2>
<p class="hint">Each step still pending after its due date (from the day after: self review ${esc(fmtDate(cycle.self_due))}, peer feedback ${esc(fmtDate(cycle.peer_due))}, manager review ${esc(fmtDate(cycle.manager_due))}; due dates end 23:59 America/Chicago). Released reviews are never overdue.</p>`;
  if (!items.length) return `${html}<p class="muted" data-testid="overdue-empty">Nothing is overdue.</p></section>`;
  html += `<table aria-label="Overdue list" data-testid="overdue-list"><thead><tr><th>Step</th><th>Who</th><th>What</th><th>Status</th><th>Due</th><th>Days overdue</th><th></th></tr></thead><tbody>`;
  for (const it of items) {
    const who = `${esc(it.owner_name)}${it.owner_active && it.employee_active ? '' : ' <span class="badge">inactive, no reminders</span>'}`;
    const link = `<a href="/reviews/${esc(it.review_id)}">Open ${esc(it.employee_name)}'s review</a>`;
    html += `<tr data-testid="overdue-row" data-step="${esc(it.step)}" data-kind="${esc(it.kind)}" data-key="${esc(it.key)}"><td>${esc(it.label)}</td><td data-testid="overdue-who">${who}</td><td>${esc(overdueWhat(it))}</td><td>${esc(overdueStatus(it))}</td><td>${esc(fmtDate(it.due))}</td><td>${it.days_overdue}</td><td>${link}</td></tr>`;
  }
  return `${html}</tbody></table></section>`;
}
function remindersSection(cycle, lastRun) {
  const rows = reminders.STEPS.map((s) => {
    const due = cycle[s.dueField];
    return `<tr><td>${esc(s.label)}</td><td>${esc(fmtDate(due))}</td><td>${esc(fmtDate(addDays(due, -3)))} and ${esc(fmtDate(due))}</td></tr>`;
  }).join('');
  const last = lastRun
    ? `Last run ${esc(fmtDateTime(lastRun.at))}${lastRun.source ? ` (${esc(lastRun.source)})` : ''}: ${esc(lastRun.sent)} reminder email${lastRun.sent === 1 ? '' : 's'} sent${lastRun.already_sent ? `, ${esc(lastRun.already_sent)} already sent earlier` : ''}.`
    : "The reminder job hasn't run yet.";
  return `<section class="card" id="reminders" aria-labelledby="reminders-h"><h2 id="reminders-h">Reminders</h2>
<p>A daily job at 09:00 America/Chicago emails everyone with a pending item three days before each due date and on the day: one email per person per step, listing all their items. Running it again the same day sends nothing more. Deactivated people are left out.</p>
<table aria-label="Reminder schedule"><thead><tr><th>Step</th><th>Due</th><th>Reminder emails on</th></tr></thead><tbody>${rows}</tbody></table>
<p data-testid="reminder-last-run">${last}</p>
<form method="post" action="/reminders/run"><div class="actions"><button type="submit">Run reminder job now</button></div></form></section>`;
}
function overduePage(ctx, { cycle, overdue }) {
  return layout(ctx, { title: `${cycle.name} · Overdue`, body: `<h1>${esc(cycle.name)} · Overdue</h1><p><a href="/cycles/${esc(cycle.id)}">Back to the ${esc(cycle.name)} dashboard</a></p>${cycle.status === 'active' ? overdueSection(cycle, overdue) : '<p class="muted">This cycle is not open, so nothing is overdue.</p>'}` });
}

// ---------- Phase 4: History (section 9, screen 5) ----------
function historyPage(ctx, d) {
  const { mode, person } = d;
  const day = (iso) => (iso ? fmtDateLong(localDate(new Date(iso))) : '');
  let body;
  if (mode === 'own') {
    body = `<h1>My review history</h1>${noticeBox(d.notice)}<p class="hint">Your reviews appear here once they are released.</p>`;
    body += `<section class="card" aria-labelledby="hist-h"><h2 id="hist-h">Released reviews</h2>`;
    body += d.reviews.length
      ? `<table aria-label="My released reviews"><thead><tr><th>Cycle</th><th>Released</th><th>Final rating</th><th>Acknowledged</th><th></th></tr></thead><tbody>${d.reviews.map((r) => `<tr data-testid="history-row-${esc(r.id)}"><td>${esc(r.cycle_name)}</td><td>${esc(day(r.released_at))}</td><td data-testid="history-final-${esc(r.id)}">${esc(overallText(r.final_rating))}</td><td data-testid="history-ack-${esc(r.id)}">${r.acknowledged_at ? `Acknowledged ${esc(day(r.acknowledged_at))}` : `Not yet · <a href="/reviews/${esc(r.id)}#acknowledgement">Acknowledge</a>`}</td><td><a href="/reviews/${esc(r.id)}">Open my ${esc(r.cycle_name)} review</a></td></tr>`).join('')}</tbody></table>`
      : '<p class="muted" data-testid="history-empty">No released reviews yet.</p>';
    body += '</section>';
    if (d.inProgress.length) {
      body += `<section class="card" aria-labelledby="hist-prog-h"><h2 id="hist-prog-h">In progress</h2>${d.inProgress.map((r) => `<p data-testid="history-in-progress-${esc(r.id)}">${esc(r.cycle_name)}: your self review is ${r.self_status === 'submitted' ? `submitted (${esc(day(r.self_submitted_at))})` : `${esc(statusLabel(r.self_status).toLowerCase())}, due ${esc(fmtDate(r.self_due))}`}. Your manager's review and final rating are shared with you at release (${esc(fmtDate(r.release_on))}). <a href="/reviews/${esc(r.id)}">Open my ${esc(r.cycle_name)} review</a></p>`).join('')}</section>`;
    }
    return layout(ctx, { title: 'My review history', body });
  }
  const statusText = (r) => (r.released_at ? (r.acknowledged_at ? 'Released, acknowledged' : 'Released') : r.cycle_status === 'active' ? 'In progress' : 'Not released (cycle closed)');
  body = `<h1>${esc(person.name)} · Review history</h1>${noticeBox(d.notice)}
<p class="muted">${esc(person.title)}${person.team ? ` · ${esc(person.team)}` : ''}${person.active ? '' : ' · Inactive'}${mode === 'manager' ? ' · Only the reviews on which you are the manager are shown.' : ''}</p>`;
  if (!d.reviews.length) {
    body += '<section class="card"><p class="muted" data-testid="history-empty">No reviews yet.</p></section>';
    return layout(ctx, { title: `${person.name} · History`, body });
  }
  body += `<section class="card" aria-labelledby="hist-h"><h2 id="hist-h">Reviews by cycle</h2>
<table aria-label="Reviews of ${esc(person.name)}"><thead><tr><th>Cycle</th><th>Status</th><th>Manager</th><th>Self review</th><th>Peers</th><th>Manager review</th><th>Overall rating</th><th>Calibrated rating</th><th>Final rating</th><th>Released</th><th>Acknowledged</th><th></th></tr></thead><tbody>
${d.reviews.map((r) => {
    const submitted = r.manager_status === 'submitted';
    return `<tr data-testid="history-row-${esc(r.id)}"><td>${esc(r.cycle_name)}</td><td data-testid="history-status-${esc(r.id)}">${esc(statusText(r))}</td><td>${esc(r.manager_name)}</td><td>${esc(statusLabel(r.self_status))}${r.self_submitted_at ? ` ${esc(day(r.self_submitted_at))}` : ''}</td><td>${esc(`${r.peers.approved} approved, ${r.peers.submitted} submitted`)}</td><td>${esc(statusLabel(r.manager_status))}${submitted && r.manager_submitted_at ? ` ${esc(day(r.manager_submitted_at))}` : ''}</td><td>${submitted ? esc(overallText(r.overall_rating)) : ''}</td><td>${submitted && r.calibrated_rating != null ? esc(overallText(r.calibrated_rating)) : ''}</td><td data-testid="history-final-${esc(r.id)}">${submitted ? esc(overallText(rules.finalRating(r))) : ''}</td><td>${esc(day(r.released_at))}</td><td data-testid="history-ack-${esc(r.id)}">${r.acknowledged_at ? `Acknowledged ${esc(day(r.acknowledged_at))}${r.acknowledgement_comment ? `<br><span class="hint">Comment: ${esc(r.acknowledgement_comment)}</span>` : ''}` : ''}</td><td><a href="/reviews/${esc(r.id)}">Open ${esc(r.cycle_name)} review</a></td></tr>`;
  }).join('')}
</tbody></table></section>`;
  return layout(ctx, { title: `${person.name} · History`, body });
}

module.exports = {
  overdueSection, remindersSection, overduePage, historyPage,
  esc, layout, errorPage, loginPage, myReviewsPage, reviewPage, peoplePage, personForm,
  templatesPage, templateForm, cyclesPage, cycleNewPage, cycleDetailPage, alertBox,
  peersPage, peerFeedbackPage, outboxPage,
};

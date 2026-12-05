'use strict';
// Phase 2 screens and endpoints: Today (screen 1), the check-in form
// (screen 2), the standup feed (screen 4) and the Blockers page (screen 5),
// with Submit, Edit and Resolve as plain POSTs (form or JSON).
// Every GET here only reads (R18).

const { layout, html, raw, errorBox } = require('./html');
const { AppError } = require('./access');
const checkins = require('./checkins');
const blockers = require('./blockers');
const { feedData } = require('./feed');
const { fmtDate } = require('./format');
const { fromIso, timeInZone, dateInZone } = require('./tz');

function registerPhase2({ app, route, act, errorPage, withStandup, safeBack }) {
  const { db, clock } = app;
  const yearFor = (ctx) => Number(dateInZone(clock.now(), ctx.user.time_zone).slice(0, 4));

  // ---------- Today (screen 1) ----------
  function renderToday(ctx) {
    const data = checkins.todayData(db, ctx.user, clock.now());
    if (ctx.json) return ctx.sendJson(200, data);
    const cards = data.cards.map((c) => {
      const n = c.standup_name;
      let inner;
      if (c.kind === 'open') {
        inner = html`<p data-testid="today-heading-${n}"><strong>${c.heading}</strong></p>
          ${c.past_due ? html`<p class="note" data-testid="today-past-due-${n}">Past due: your update will be marked late.</p>` : ''}
          <p><a class="button" href="/checkins/${c.check_in_id}" data-testid="today-post-${n}">Post update</a></p>`;
      } else if (c.kind === 'posted') {
        inner = html`<p data-testid="today-heading-${n}"><strong>${c.heading}</strong></p>
          <p><span data-testid="today-posted-${n}">Posted ${c.posted_time} · ${c.status_label}</span> · <a href="/checkins/${c.check_in_id}" data-testid="today-edit-${n}">Edit</a></p>`;
      } else if (c.kind === 'paused') {
        inner = html`<p data-testid="today-paused-${n}">${c.line}</p>`;
      } else {
        inner = html`<p data-testid="today-next-${n}">${c.line}</p>
          ${c.away_until ? html`<p class="note" data-testid="today-away-until-${n}">Away until ${fmtDate(c.away_until, yearFor(ctx))}</p>` : ''}`;
      }
      return html`<section class="card" data-testid="today-card-${n}" data-id="${c.standup_id}">${inner}
        <p class="note"><a href="/standups/${c.standup_id}/feed" data-testid="today-feed-${n}">Open the ${n} feed</a></p></section>`;
    });
    layout(ctx, {
      title: 'Today',
      body: html`<h1 data-testid="page-heading">Today</h1>
      ${data.out_of_office_line ? html`<p class="flash" data-testid="today-ooo">${data.out_of_office_line}</p>` : ''}
      ${data.empty ? html`<p data-testid="today-empty">You're not in any standup yet.</p>` : cards}`,
    });
  }
  route('GET', '/', renderToday);
  route('GET', '/today', renderToday);
  route('GET', '/api/today', (ctx) => { ctx.json = true; return renderToday(ctx); });

  // ---------- Check-in form (screen 2) ----------
  const refFromParams = (p) => (p.cid ? { id: p.cid } : { standup: p.id, person: p.person, date: p.date });

  function renderCheckIn(ctx, ref, { error = null, status = 200, values = null } = {}) {
    let found;
    try { found = checkins.requireVisibleCheckIn(db, ctx.user, ref); } catch (err) { return errorPage(ctx, err); }
    const { checkIn, standup, person } = found;
    if (person.id !== ctx.user.id) return errorPage(ctx, new AppError(403, checkins.MSG.onlyPerson(person.name)));
    const now = clock.now();
    const data = checkins.formData(db, ctx.user, checkIn, standup, person, now);
    if (ctx.json) return ctx.sendJson(status, error ? { ...data, error } : data);
    const year = yearFor(ctx);
    const zone = checkIn.schedule_zone;
    const v = values || {};
    const editing = data.state === 'edit';
    const action = `/checkins/${checkIn.id}/${editing ? 'edit' : 'submit'}`;
    const heading = `${standup.name} · ${fmtDate(checkIn.report_date, year)}`;
    const dueLine = `Due ${timeInZone(fromIso(checkIn.due_at), zone)} (${zone})`;

    const fieldValue = (q, n) => {
      for (const k of [`q_${q.id}`, `q${n}`]) if (v[k] !== undefined) return [].concat(v[k]).pop();
      if (q.answer) return q.kind === 'choice' ? (q.answer.choice || '') : (q.answer.text || '');
      return '';
    };

    const questionBlocks = data.questions.map((q, i) => {
      const n = i + 1;
      const last = q.last_time && data.last_time_date
        ? html`<p class="note" data-testid="checkin-last-time-${n}">Last time (${fmtDate(data.last_time_date, year)}): ${q.last_time}</p>` : '';
      let input;
      if (q.kind === 'text') {
        input = html`<textarea id="cq-${n}" name="q_${q.id}" maxlength="2000" data-testid="checkin-answer-${n}">${fieldValue(q, n)}</textarea>`;
      } else if (q.kind === 'choice') {
        const cur = fieldValue(q, n);
        input = html`<div class="choices" role="radiogroup" aria-labelledby="cql-${n}">
          ${q.options.map((o) => html`<label class="choice"><input type="radio" name="q_${q.id}" value="${o}"${cur === o ? raw(' checked') : ''} data-testid="checkin-choice-${n}-${o}"><span>${o}</span></label>`)}
          ${q.required ? '' : html`<label class="choice"><input type="radio" name="q_${q.id}" value=""${cur === '' ? raw(' checked') : ''} data-testid="checkin-choice-${n}-none"><span>No answer</span></label>`}
        </div>`;
      } else if (editing) {
        input = html`<p class="readonly" data-testid="checkin-blocker-readonly">${q.answer ? q.answer.display : 'Not answered'}</p>
          <p class="note">The blocker answer can't be edited. To clear a blocker, resolve it on the <a href="/blockers">Blockers</a> page.</p>`;
      } else {
        const curAction = v.blocker_action !== undefined ? [].concat(v.blocker_action).pop() : '';
        const curText = v.blocker_text !== undefined ? [].concat(v.blocker_text).pop() : '';
        const ob = data.open_blocker;
        input = html`${ob ? html`<p data-testid="checkin-open-blocker">Still blocked: ${ob.text} (since ${fmtDate(ob.opened_on, year)})</p>
            <input type="hidden" name="blocker_id" value="${ob.id}">` : html`<input type="hidden" name="blocker_id" value="">`}
          <div class="choices" role="radiogroup" aria-labelledby="cql-${n}">
          ${data.blocker_actions.map((a) => html`<label class="choice"><input type="radio" name="blocker_action" value="${a}"${curAction === a ? raw(' checked') : ''} data-testid="checkin-blocker-${a}"><span>${checkins.ACTION_LABELS[a]}</span></label>`)}
          </div>
          <label for="cq-blocker-text">Describe the blocker (for "${ob ? 'Blocked by something else' : "I'm blocked"}", 1 to 500 characters)</label>
          <textarea id="cq-blocker-text" name="blocker_text" maxlength="500" data-testid="checkin-blocker-text">${curText}</textarea>`;
      }
      return html`<div class="card" data-testid="checkin-question-${n}" data-id="${q.id}">
        <label id="cql-${n}" for="cq-${n}" data-testid="checkin-question-text-${n}">${q.text}${q.required ? '' : html` <span class="muted">(optional)</span>`}</label>
        ${input}${last}</div>`;
    });

    let body;
    if (data.state === 'submit' || data.state === 'edit') {
      body = html`<p class="note" data-testid="checkin-due">${dueLine}${data.state === 'edit' ? html` · <span data-testid="checkin-status">${checkIn.status === 'late' ? 'Late' : 'On time'}</span>` : ''}</p>
        ${data.state === 'submit' && now > fromIso(checkIn.due_at) ? html`<p class="note" data-testid="checkin-past-due">Past due: your update will be marked late.</p>` : ''}
        ${errorBox(error)}
        <form method="post" action="${action}" data-testid="checkin-form">
          ${questionBlocks}
          <p>${editing ? html`<button type="submit" data-testid="checkin-save">Save changes</button>` : html`<button type="submit" data-testid="checkin-submit">Submit</button>`}</p>
        </form>`;
    } else {
      body = html`${errorBox(error)}<p class="card" data-testid="checkin-message">${data.message}</p>`;
    }
    layout(ctx, {
      title: heading, status,
      body: html`<p><a href="/">← Today</a> · <a href="/standups/${standup.id}/feed?date=${checkIn.report_date}" data-testid="checkin-feed-link">Feed</a></p>
        <h1 data-testid="page-heading">${heading}</h1>${body}`,
    });
  }

  route('GET', '/checkins/:cid', (ctx) => renderCheckIn(ctx, refFromParams(ctx.params)));
  route('GET', '/api/checkins/:cid', (ctx) => { ctx.json = true; return renderCheckIn(ctx, refFromParams(ctx.params)); });
  route('GET', '/standups/:id/checkins/:person/:date', (ctx) => renderCheckIn(ctx, refFromParams(ctx.params)));

  const feedUrl = (r) => `/standups/${r.standup_id}/feed?date=${r.report_date}`;
  function submitHandler(ctx) {
    const ref = refFromParams(ctx.params);
    return act(ctx, () => checkins.submitCheckIn(db, clock, ctx.user, ref, ctx.body), {
      redirect: feedUrl, flash: 'Update posted.',
      rerender: (err) => (err.status === 403 ? errorPage(ctx, err) : renderCheckIn(ctx, ref, { error: err.message, status: err.status, values: ctx.body })),
    });
  }
  function editHandler(ctx) {
    const ref = refFromParams(ctx.params);
    return act(ctx, () => checkins.editCheckIn(db, clock, ctx.user, ref, ctx.body), {
      redirect: feedUrl, flash: 'Update saved.',
      rerender: (err) => (err.status === 403 ? errorPage(ctx, err) : renderCheckIn(ctx, ref, { error: err.message, status: err.status, values: ctx.body })),
    });
  }
  route('POST', '/checkins/:cid/submit', submitHandler);
  route('POST', '/checkins/:cid/edit', editHandler);
  route('POST', '/standups/:id/checkins/:person/:date/submit', submitHandler);
  route('POST', '/standups/:id/checkins/:person/:date/edit', editHandler);

  // ---------- blocker rows (Blockers page and feed) ----------
  function blockerRow(ctx, b, back) {
    const key = `${b.person_name}-${b.standup_name}`;
    return html`<li class="card" data-testid="blocker-row-${key}" data-id="${b.id}">
      <span data-testid="blocker-line-${key}">${b.line}</span>
      ${b.can_resolve ? html`<form method="post" action="/blockers/${b.id}/resolve" class="resolve-form" data-testid="blocker-resolve-form-${key}">
        <input type="hidden" name="back" value="${back}">
        <label for="note-${b.id}">Note (optional, up to 300 characters)</label>
        <input type="text" id="note-${b.id}" name="note" maxlength="300" data-testid="blocker-note-${key}">
        <button type="submit" class="secondary" data-testid="blocker-resolve-${key}">Resolve</button>
      </form>` : ''}
    </li>`;
  }

  // ---------- Standup feed (screen 4) ----------
  function renderFeed(ctx, standup, { error = null, status = 200, date = undefined } = {}) {
    let data;
    try { data = feedData(db, ctx.user, standup, date !== undefined ? date : ctx.url.searchParams.get('date'), clock.now()); } catch (err) { return errorPage(ctx, err); }
    if (ctx.json) return ctx.sendJson(status, data);
    const base = `/standups/${standup.id}/feed`;
    const back = `${base}?date=${data.date}`;
    const reports = data.reports.map((r) => html`<article class="card" data-testid="report-${r.name}" data-id="${r.check_in_id}">
      <p><strong data-testid="report-name-${r.name}">${r.name}</strong>
        <span class="muted" data-testid="report-time-${r.name}">${r.time}</span>
        ${r.late ? html`<span class="badge late" data-testid="report-late-${r.name}">Late</span>` : ''}
        ${r.edited ? html`<span class="badge" data-testid="report-edited-${r.name}">edited</span>` : ''}</p>
      <dl>${r.answers.map((a) => html`<div data-testid="report-answer-${r.name}-${a.position}" data-question-id="${a.question_id}">
        <dt data-testid="report-question-${r.name}-${a.position}">${a.question}</dt><dd class="pre" data-testid="report-answer-text-${r.name}-${a.position}">${a.answer}</dd></div>`)}</dl>
    </article>`);
    const nameList = (key, label, list) => html`<section data-testid="feed-${key}"><h2>${label} <span class="badge" data-testid="feed-${key}-count">${list.length}</span></h2>
      ${list.length ? html`<ul>${list.map((e) => html`<li data-testid="feed-${key}-${e.name}">${e.name}${key === 'waiting' ? nudgeControls(e) : ''}</li>`)}</ul>` : html`<p class="muted">Nobody</p>`}</section>`;
    // R14: Nudge next to each waiting person with an open check-in (managers and admins).
    const nudgeControls = (e) => html`${e.nudged_at ? html` <span class="note" data-testid="feed-nudged-${e.name}">Nudged ${e.nudged_time}${e.nudged_by ? ` by ${e.nudged_by}` : ''}</span>` : ''}
      ${e.can_nudge ? html`<form method="post" action="/standups/${standup.id}/nudge" class="inline-form" data-testid="feed-nudge-form-${e.name}">
        <input type="hidden" name="person" value="${e.email}"><input type="hidden" name="date" value="${data.date}"><input type="hidden" name="back" value="${back}">
        <button type="submit" class="secondary" data-testid="feed-nudge-${e.name}">Nudge</button></form>` : ''}`;
    layout(ctx, {
      title: `${standup.name} feed`, status,
      body: html`<p><a href="/standups">← Standups</a> · <a href="/standups/${standup.id}/settings" data-testid="feed-settings-link">Settings</a>${data.can_manage ? html` · <a href="/standups/${standup.id}/insights" data-testid="feed-insights-link">Insights</a>` : ''}</p>
      <h1 data-testid="page-heading">${standup.name}</h1>
      ${errorBox(error)}
      <div class="row" style="align-items:center">
        ${data.prev ? html`<a class="button secondary" href="${base}?date=${data.prev}" data-testid="feed-prev">← Previous</a>` : ''}
        <strong data-testid="feed-date" data-date="${data.date}">${data.date_label}</strong>
        ${data.next ? html`<a class="button secondary" href="${base}?date=${data.next}" data-testid="feed-next">Next →</a>` : ''}
      </div>
      <p class="big" data-testid="feed-header">${data.header}</p>
      <section data-testid="feed-reported"><h2>Reported <span class="badge" data-testid="feed-reported-count">${data.reports.length}</span></h2>
        ${data.reports.length ? reports : html`<p class="muted">Nobody yet</p>`}</section>
      ${nameList('waiting', 'Waiting', data.waiting)}
      ${nameList('missed', 'Missed', data.missed)}
      ${nameList('away', 'Away', data.away)}
      <section data-testid="feed-blockers"><h2>Open blockers <span class="badge" data-testid="feed-blockers-count">${data.open_blockers.length}</span></h2>
        ${data.open_blockers.length ? html`<ul class="plain">${data.open_blockers.map((b) => blockerRow(ctx, b, back))}</ul>` : html`<p class="muted">No open blockers</p>`}</section>`,
    });
  }
  route('GET', '/standups/:id/feed', withStandup((ctx, s) => renderFeed(ctx, s)));
  route('GET', '/api/standups/:id/feed', withStandup((ctx, s) => { ctx.json = true; return renderFeed(ctx, s); }));

  // ---------- Blockers (screen 5) ----------
  function renderBlockers(ctx, { error = null, status = 200 } = {}) {
    const now = clock.now();
    const tab = ctx.url.searchParams.get('tab') === 'resolved' ? 'resolved' : 'open';
    const open = blockers.listOpen(db, ctx.user, now);
    const countLine = blockers.countLine(open.length);
    if (ctx.json) {
      return ctx.sendJson(status, {
        open_count: open.length, count_line: countLine, open,
        resolved: blockers.listResolved(db, ctx.user, now),
      });
    }
    let list;
    if (tab === 'open') {
      list = open.length
        ? html`<ul class="plain" data-testid="blockers-open-list">${open.map((b) => blockerRow(ctx, b, '/blockers'))}</ul>`
        : html`<p data-testid="blockers-open-empty">No open blockers.</p>`;
    } else {
      const resolved = blockers.listResolved(db, ctx.user, now);
      list = resolved.length
        ? html`<ul class="plain" data-testid="blockers-resolved-list">${resolved.map((b) => {
          const key = `${b.person_name}-${b.standup_name}-${b.opened_on}`;
          return html`<li class="card" data-testid="resolved-blocker-${key}" data-id="${b.id}">
            <span data-testid="resolved-blocker-line-${key}">${b.person_name} · ${b.standup_name} · ${b.text} · since ${fmtDate(b.opened_on, yearFor(ctx))}</span><br>
            <span data-testid="resolved-line-${key}">${b.resolved_line}</span></li>`;
        })}</ul>`
        : html`<p data-testid="blockers-resolved-empty">No blockers resolved in the last 30 days.</p>`;
    }
    layout(ctx, {
      title: 'Blockers', status,
      body: html`<h1 data-testid="page-heading">Blockers</h1>
      <p class="big" data-testid="blockers-count">${countLine}</p>
      ${errorBox(error)}
      <nav class="tabs">
        <a href="/blockers" data-testid="blockers-tab-open"${tab === 'open' ? raw(' aria-current="page"') : ''}>Open</a>
        <a href="/blockers?tab=resolved" data-testid="blockers-tab-resolved"${tab === 'resolved' ? raw(' aria-current="page"') : ''}>Resolved</a>
      </nav>
      ${list}`,
    });
  }
  route('GET', '/blockers', (ctx) => renderBlockers(ctx));
  route('GET', '/api/blockers', (ctx) => { ctx.json = true; return renderBlockers(ctx); });
  route('POST', '/blockers/:bid/resolve', (ctx) => act(ctx, () => blockers.resolveBlocker(db, clock, ctx.user, ctx.params.bid, ctx.body), {
    redirect: () => safeBack(ctx.body.back) || '/blockers', flash: 'Blocker resolved.',
    rerender: (err) => renderBlockers(ctx, { error: err.message, status: err.status }),
  }));

  return { renderFeed };
}

module.exports = { registerPhase2 };

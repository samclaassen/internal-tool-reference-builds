// Screens 2 to 5 of section 10: Card (with History, Compare and Activity), Collections, Card editor and My cards.
// Every action goes through src/card-ops.js, which enforces the rules on the server (R1).
import { html, raw, alertBox, okBox } from './html.js';
import { formatDate, localDate, localTime } from './time.js';
import { renderMarkdown } from './markdown.js';
import { diffLines } from './diff.js';
import { verificationScore, scoreSummary } from './trust.js';
import { UserError, getCollection, getPerson } from './admin-ops.js';
import * as cards from './card-ops.js';

const { kb } = cards;

const NOTICES = {
  created: 'Draft saved.',
  saved: 'Draft saved.',
  published: 'Published.',
  verified: 'Verified.',
  flagged: 'Thanks. The card is flagged until its owner checks it.',
  withdrawn: 'Your flag is withdrawn.',
  owner: 'Owner changed.',
  archived: 'Archived.',
  restored: 'Restored.',
  deleted: 'Draft deleted.',
  followed: 'You follow this card.',
  unfollowed: 'You no longer follow this card.',
};

const INTERVAL_LABELS = [['30', 'Every 30 days'], ['90', 'Every 90 days'], ['180', 'Every 180 days'], ['365', 'Every 365 days'], ['never', "Doesn't expire"]];

export function createCardScreens({ db, clock, reply, redirect, notFound, send, afterCommit = () => {} }) {
  const tz = () => clock.timeZone();
  const today = () => clock.today();
  const day = (iso) => formatDate(localDate(Date.parse(iso), tz()), today());
  const dayTime = (iso) => `${day(iso)} ${localTime(Date.parse(iso), tz())}`;
  const trustOf = (card, collection) => cards.trustOf(db, card, { today: today(), timeZone: tz(), collection });
  const personName = (id) => cards.nameOf(db, id);

  function notice(ctx) {
    return okBox(NOTICES[ctx.url.searchParams.get('done')] || '');
  }

  function trustBlock(t) {
    if (!t.trust) return '';
    const badge = t.trust === 'verified'
      ? html`<span class="badge verified">Verified</span>`
      : html`<span class="badge unverified">Unverified</span>`;
    const soon = t.dueSoon ? html` <span class="badge soon">Due soon</span>` : '';
    return html`${badge}${soon} <span class="trust-text">${t.text}</span>`;
  }

  function currentVersion(card) {
    if (!card.version) return null;
    return db.prepare(`SELECT v.*, p.name AS author_name FROM card_version v JOIN person p ON p.id = v.author_id
      WHERE v.card_id = ? AND v.number = ?`).get(card.id, card.version);
  }

  /** Section 7: "Updated Tue 13 Oct by Ben Cho: …" for version 2 and later, "Published Mon 6 Jul by Ben Cho" for version 1. */
  function updateLine(card) {
    const v = currentVersion(card);
    if (!v) return '';
    if (v.number === 1) return `Published ${day(v.published_at)} by ${v.author_name}`;
    return `Updated ${day(v.published_at)} by ${v.author_name}: ${v.change_note}`;
  }

  /** Run an action; on success redirect, on a UserError show the message (JSON callers get {error}). */
  function act(ctx, fn, { ok, onError }) {
    let result;
    try {
      result = fn();
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      if (err.status === 404) return notFound(ctx);
      if (ctx.wantsJson) return send(ctx.res, err.status, 'application/json', JSON.stringify({ error: err.message }));
      return onError(err.message, err.status);
    }
    afterCommit(); // R17: send the notifications the action queued, now that it has committed
    if (ctx.wantsJson) return send(ctx.res, 200, 'application/json', JSON.stringify({ ok: true }));
    return redirect(ctx.res, typeof ok === 'function' ? ok(result) : ok);
  }

  // ---------- Collections (screen 3) ----------

  function collectionScore(collectionId) {
    const published = db.prepare("SELECT * FROM card WHERE collection_id = ? AND status = 'published'").all(collectionId);
    const coll = getCollection(db, collectionId);
    const verified = published.filter((c) => trustOf(c, coll).trust === 'verified').length;
    return verificationScore(verified, published.length);
  }

  function collectionsPage(ctx) {
    const cols = cards.visibleCollections(db, ctx.person);
    const body = html`<h1>Collections</h1>
${cols.length ? html`<ul class="cards" id="collections">
${cols.map((c) => html`<li data-collection="${c.name}"><a href="/collections/${c.id}"><strong>${c.name}</strong></a> · ${scoreSummary(collectionScore(c.id))}${c.description ? html`<br><span class="muted">${c.description}</span>` : ''}</li>`)}
</ul>` : html`<p class="muted">There are no collections you can see yet.</p>`}`;
    return reply(ctx, 200, {
      title: 'Collections', active: 'collections', body,
      json: { collections: cols.map((c) => ({ id: c.id, name: c.name, ...collectionScore(c.id) })) },
    });
  }

  function collectionPage(ctx, collection) {
    const editor = cards.isEditor(db, ctx.person, collection.id);
    const want = ctx.url.searchParams.get('tab');
    const tab = editor && (want === 'drafts' || want === 'archived') ? want : 'published';
    const status = tab === 'drafts' ? 'draft' : tab;
    const list = db.prepare('SELECT * FROM card WHERE collection_id = ? AND status = ?').all(collection.id, status)
      .sort((a, b) => a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }) || a.number - b.number);
    const tabs = editor
      ? html`<nav class="sub" aria-label="Card status">${[['published', 'Published'], ['drafts', 'Drafts'], ['archived', 'Archived']].map(([k, label]) =>
        html`<a href="/collections/${collection.id}${k === 'published' ? '' : `?tab=${k}`}"${k === tab ? raw(' class="on" aria-current="page"') : ''}>${label}</a>`)}</nav>`
      : '';
    const rows = list.map((c) => {
      let extra;
      if (tab === 'published') extra = trustBlock(trustOf(c, collection));
      else if (tab === 'drafts') extra = html`<span class="badge draft">Draft</span> <span class="muted">Created ${day(c.created_at)} by ${personName(c.created_by)}${c.owner_id ? ` · owner ${personName(c.owner_id)}` : ' · no owner yet'}</span>`;
      else extra = html`<span class="badge archived">Archived</span> <span class="muted">Archived on ${day(c.archived_at)} by ${personName(c.archived_by)}.</span>`;
      return html`<li data-card="${kb(c.number)}"><a href="/cards/${c.number}">${kb(c.number)} ${c.title}</a><br>${extra}</li>`;
    });
    const empty = { published: 'No published cards yet.', drafts: 'No drafts.', archived: 'No archived cards.' }[tab];
    const body = html`<p class="muted"><a href="/collections">Collections</a></p>
<h1>${collection.name}</h1>
${collection.description ? html`<p>${collection.description}</p>` : ''}
<p id="collection-score">${scoreSummary(collectionScore(collection.id))}</p>
${notice(ctx)}
${editor ? html`<p><a class="button" href="/collections/${collection.id}/new">New card</a></p>` : ''}
${tabs}
${list.length ? html`<ul class="cards" id="card-list">${rows}</ul>` : html`<p class="muted">${empty}</p>`}`;
    return reply(ctx, 200, {
      title: collection.name, active: 'collections', body,
      json: { id: collection.id, name: collection.name, tab, cards: list.map((c) => ({ number: c.number, title: c.title, ...trustOf(c, collection) })) },
    });
  }

  // ---------- Card (screen 2) ----------

  function eventText(e) {
    const d = JSON.parse(e.data || '{}');
    const flags = (n) => (n ? ` and resolved ${n} ${n === 1 ? 'flag' : 'flags'}` : '');
    switch (e.type) {
      case 'created': return 'Created the draft';
      case 'published': return `Published version ${d.version}${d.verified ? ' and verified it' : ''}${flags(d.flags_resolved)}`;
      case 'updated': return `Published version ${d.version}${d.verified ? ' and verified it' : ''}${flags(d.flags_resolved)}`;
      case 'verified': return `Verified it${flags(d.flags_resolved)}`;
      case 'flagged': {
        const f = d.flag_id ? db.prepare('SELECT reason FROM flag WHERE id = ?').get(d.flag_id) : null;
        return f ? `Flagged it: ${f.reason}` : 'Flagged it';
      }
      case 'flag_withdrawn': return 'Withdrew their flag';
      case 'owner_changed': return `Changed the owner from ${personName(d.old_owner_id) || 'nobody'} to ${personName(d.new_owner_id) || 'nobody'}`;
      case 'archived': return `Archived it${flags(d.flags_resolved)}`;
      case 'restored': return 'Restored it';
      default: return e.type;
    }
  }

  function cardPage(ctx, card, collection, { error = '', status = 200, reason = '' } = {}) {
    const me = ctx.person;
    const editor = cards.isEditor(db, me, collection.id);
    const isOwner = card.owner_id === me.id;
    const t = trustOf(card, collection);
    const { questions, tags } = cards.cardLists(card);
    const flags = card.status === 'published' ? cards.openFlags(db, card.id) : [];
    const myFlag = flags.find((f) => f.person_id === me.id);
    const following = cards.isFollowing(db, card.id, me.id);
    const versions = cards.cardVersions(db, card.id);
    const events = cards.cardEvents(db, card.id);
    const owner = card.owner_id ? getPerson(db, card.owner_id) : null;
    const canChangeOwner = card.status !== 'archived' && (me.is_admin || isOwner);
    const canDelete = card.status === 'draft' && (me.is_admin || card.created_by === me.id);
    const update = updateLine(card);

    let statusLine;
    if (card.status === 'published') statusLine = html`<p class="trust" id="trust">${trustBlock(t)}</p>`;
    else if (card.status === 'draft') statusLine = html`<p class="trust" id="trust"><span class="badge draft">Draft</span> <span class="muted">Not published yet. Created ${day(card.created_at)} by ${personName(card.created_by)}.</span></p>`;
    else statusLine = html`<p class="trust" id="trust"><span class="badge archived">Archived</span> <span class="trust-text">Archived on ${day(card.archived_at)} by ${personName(card.archived_by)}.</span></p>`;

    const buttons = [];
    const post = (path, label, cls = '') => html`<form class="inline" method="post" action="/cards/${card.number}/${path}"><button type="submit"${cls ? raw(` class="${cls}"`) : ''}>${label}</button></form>`;
    if (card.status === 'published') buttons.push(post(following ? 'unfollow' : 'follow', following ? 'Unfollow' : 'Follow', 'secondary'));
    if (isOwner && card.status === 'published') buttons.push(post('verify', 'Verify'));
    if (editor && card.status !== 'archived') buttons.push(html`<a class="button secondary" href="/cards/${card.number}/edit">Edit</a>`);
    if ((editor || isOwner) && card.status === 'published') buttons.push(post('archive', 'Archive', 'danger'));
    if (editor && card.status === 'archived') buttons.push(post('restore', 'Restore', 'secondary'));
    if (canDelete) buttons.push(post('delete', 'Delete draft', 'danger'));

    const candidates = canChangeOwner ? cards.ownerCandidates(db, collection.id).filter((p) => p.id !== card.owner_id) : [];

    const body = html`<p class="muted">${kb(card.number)} · <a href="/collections/${collection.id}">${collection.name}</a></p>
<h1>${card.title}</h1>
${notice(ctx)}
${alertBox(error)}
${statusLine}
${update ? html`<p class="update" id="update-line">${update}</p>` : ''}
<p>Owner: ${owner ? html`${owner.name}${owner.active ? '' : raw(' <span class="inactive">(inactive)</span>')}` : html`<span class="muted">none yet</span>`}${card.status === 'published' && t.trust === 'verified' && card.review_interval_days ? html` · <span class="muted">reviewed every ${card.review_interval_days} days</span>` : ''}</p>
<div class="panel md" id="card-body">${raw(renderMarkdown(card.body))}</div>
${questions.length ? html`<h2>Also asked as</h2><ul id="questions">${questions.map((q) => html`<li>${q}</li>`)}</ul>` : ''}
${tags.length ? html`<p id="tags">Tags: ${tags.map((tg) => html`<span class="tag">${tg}</span> `)}</p>` : ''}
${flags.length ? html`<h2>Open flags</h2><ul id="flags">${flags.map((f) => html`<li data-flag="${f.id}"><strong>${f.person_name}</strong> · ${day(f.created_at)}: ${f.reason}${f.person_id === me.id ? html` <form class="inline" method="post" action="/cards/${card.number}/withdraw"><button type="submit" class="secondary">Withdraw</button></form>` : ''}</li>`)}</ul>` : ''}
${buttons.length ? html`<div class="row" id="card-actions">${buttons}</div>` : ''}
${card.status === 'published' && !isOwner && !myFlag ? html`<form class="panel" method="post" action="/cards/${card.number}/flag" id="flag-form">
  <label for="flag-reason">Flag this card as wrong or out of date</label>
  <textarea id="flag-reason" name="reason" rows="2" minlength="5" maxlength="500" required placeholder="What's wrong?">${reason}</textarea>
  <div class="row"><button type="submit" class="secondary">Flag</button></div>
</form>` : ''}
${canChangeOwner ? html`<form class="row" method="post" action="/cards/${card.number}/owner" id="owner-form">
  <label for="new-owner" style="margin:0">Change owner</label>
  <select id="new-owner" name="owner_id" required style="width:auto">
    <option value="">Pick an editor</option>
    ${candidates.map((p) => html`<option value="${p.id}">${p.name}</option>`)}
  </select>
  <button type="submit" class="secondary">Change owner</button>
</form>` : ''}

<h2>History</h2>
${versions.length ? html`<table class="list" id="history">
<thead><tr><th>Version</th><th>Date</th><th>Author</th><th>Change note</th><th></th></tr></thead>
<tbody>${versions.map((v) => html`<tr data-version="${v.number}">
  <td data-label="Version">Version ${v.number}</td>
  <td data-label="Date">${day(v.published_at)}</td>
  <td data-label="Author">${v.author_name}</td>
  <td data-label="Change note">${v.number === 1 ? html`<span class="muted">First version</span>` : v.change_note}</td>
  <td>${v.number > 1 ? html`<a href="/cards/${card.number}/compare/${v.number}">Compare</a>` : html`<a href="/cards/${card.number}/compare/1">View</a>`}</td>
</tr>`)}</tbody>
</table>` : html`<p class="muted">Not published yet.</p>`}

<h2>Activity</h2>
<ul class="activity" id="activity">${events.map((e) => html`<li data-event="${e.type}"><span class="muted">${dayTime(e.created_at)}</span> · ${e.actor_name || 'System'} · ${eventText(e)}</li>`)}</ul>`;

    return reply(ctx, status, {
      title: `${kb(card.number)} ${card.title}`, active: 'collections', body,
      json: status === 200 ? {
        number: card.number, title: card.title, status: card.status, collection: collection.name, version: card.version,
        owner: owner ? owner.name : null, trust: t.trust, trust_text: t.text, due_soon: t.dueSoon, update_line: update,
        open_flags: flags.map((f) => ({ id: f.id, person: f.person_name, reason: f.reason, created_at: f.created_at })),
      } : { error },
    });
  }

  function comparePage(ctx, card, collection, number) {
    const versions = cards.cardVersions(db, card.id);
    const v = versions.find((x) => x.number === number);
    if (!v) return notFound(ctx);
    const prev = versions.find((x) => x.number === number - 1);
    const lines = diffLines(prev ? prev.body : '', v.body);
    const head = prev
      ? html`<h1>Compare version ${v.number} with version ${prev.number}</h1>`
      : html`<h1>Version 1</h1><p class="muted">This is the first version, so every line is new.</p>`;
    const body = html`<p class="muted"><a href="/cards/${card.number}">${kb(card.number)} ${card.title}</a> · ${collection.name}</p>
${head}
<p>Version ${v.number} · ${day(v.published_at)} · ${v.author_name}${v.change_note ? ` · ${v.change_note}` : ''}</p>
${prev && prev.title !== v.title ? html`<p class="muted">Title was: ${prev.title}</p>` : ''}
<div class="diff" id="diff">${lines.map((l) => html`<div class="${l.op === '-' ? 'del' : l.op === '+' ? 'add' : 'same'}"><span class="op">${l.op === ' ' ? raw('&nbsp;') : l.op}</span> ${l.line || raw('&nbsp;')}</div>`)}</div>
<p><a href="/cards/${card.number}">Back to the card</a></p>`;
    return reply(ctx, 200, {
      title: `${kb(card.number)} · Compare version ${v.number}`, active: 'collections', body,
      json: { number: card.number, version: v.number, against: prev ? prev.number : null, lines },
    });
  }

  // ---------- Card editor (screen 4) ----------

  function editorPage(ctx, { card = null, collection, values = null, error = '', status = 200 }) {
    const me = ctx.person;
    const isNew = !card;
    const isDraft = isNew || card.status === 'draft';
    const lists = card ? cards.cardLists(card) : { questions: [], tags: [] };
    const v = values || {
      title: card ? card.title : '',
      body: card ? card.body : '',
      questions: lists.questions.join('\n'),
      tags: lists.tags.join(', '),
      owner_id: card ? card.owner_id || '' : me.id,
      review_interval_days: card ? (card.review_interval_days == null ? 'never' : String(card.review_interval_days)) : '90',
      change_note: '',
      notify_followers: '1',
      verify_now: '1',
    };
    const asText = (x) => (Array.isArray(x) ? x.join('\n') : x ?? '');
    const ownerId = isDraft ? (v.owner_id ?? '') : card.owner_id;
    // The owner picker: for a new card or a draft without an owner, or when the current owner or an admin edits a draft.
    const ownerPickable = isDraft && (isNew || !card.owner_id || card.owner_id === me.id || me.is_admin);
    const candidates = cards.ownerCandidates(db, collection.id);
    const verifyOffered = isDraft ? ownerId === me.id : card.owner_id === me.id;
    const checked = (x) => (values ? (x && x !== '0' ? raw(' checked') : '') : raw(' checked'));
    const action = isNew ? `/collections/${collection.id}/cards` : `/cards/${card.number}/edit`;
    const intervalValue = String(v.review_interval_days ?? '');

    const body = html`<p class="muted"><a href="/collections/${collection.id}">${collection.name}</a>${card ? html` · <a href="/cards/${card.number}">${kb(card.number)}</a>` : ''}</p>
<h1>${isNew ? 'New card' : isDraft ? `Edit draft ${kb(card.number)}` : `Edit ${kb(card.number)}`}</h1>
${alertBox(error)}
<form class="panel" method="post" action="${action}" id="card-editor">
  <input type="hidden" name="version" value="${values && values.version !== undefined ? values.version : card ? card.version : 0}">
  <label for="ce-title">Title <span class="muted">(the question people ask, 5 to 120 characters)</span></label>
  <input id="ce-title" type="text" name="title" value="${v.title ?? ''}" maxlength="120" required>
  <label for="ce-body">Answer <span class="muted">(Markdown: **bold**, *italics*, - lists, \`code\`, links)</span></label>
  <textarea id="ce-body" name="body" rows="10" maxlength="5000">${v.body ?? ''}</textarea>
  <label for="ce-questions">Alternate questions <span class="muted">(one per line, up to 5)</span></label>
  <textarea id="ce-questions" name="questions" rows="3">${asText(v.questions)}</textarea>
  <label for="ce-tags">Tags <span class="muted">(up to 8, separated by commas: lowercase letters, digits and hyphens)</span></label>
  <input id="ce-tags" type="text" name="tags" value="${asText(v.tags)}">
  <label for="ce-owner">Owner</label>
  ${ownerPickable
    ? html`<select id="ce-owner" name="owner_id"><option value="">Pick an owner</option>${candidates.map((p) => html`<option value="${p.id}"${p.id === ownerId ? raw(' selected') : ''}>${p.name}</option>`)}</select>`
    : html`<p id="ce-owner">${personName(card.owner_id) || 'none yet'} <span class="muted">(${isDraft ? 'only the owner or an admin can change it' : 'use Change owner on the card page'})</span></p>`}
  <label for="ce-interval">Review</label>
  <select id="ce-interval" name="review_interval_days"><option value="">Pick how often</option>${INTERVAL_LABELS.map(([val, label]) => html`<option value="${val}"${val === intervalValue ? raw(' selected') : ''}>${label}</option>`)}</select>
  ${!isDraft ? html`<label for="ce-note">Change note <span class="muted">(what changed, 3 to 200 characters)</span></label>
  <input id="ce-note" type="text" name="change_note" value="${v.change_note ?? ''}" maxlength="200" required>
  <input type="hidden" name="notify_followers_shown" value="1">
  <label class="check"><input type="checkbox" name="notify_followers" value="1"${checked(v.notify_followers)}> Notify followers</label>` : ''}
  ${verifyOffered ? html`<label class="check"><input type="checkbox" name="verify_now" value="1"${checked(v.verify_now)}> Verify now <span class="muted">(you're the owner)</span></label>` : ''}
  <div class="row">
    ${isDraft ? html`<button type="submit" name="action" value="save_draft" class="secondary">Save draft</button>` : ''}
    <button type="submit" name="action" value="publish">Publish</button>
    <a href="${card ? `/cards/${card.number}` : `/collections/${collection.id}`}">Cancel</a>
  </div>
</form>
${card && card.status === 'draft' && (me.is_admin || card.created_by === me.id) ? html`<form method="post" action="/cards/${card.number}/delete"><button type="submit" class="danger">Delete draft</button></form>` : ''}`;
    return reply(ctx, status, { title: isNew ? 'New card' : `Edit ${kb(card.number)}`, active: 'collections', body, json: { error } });
  }

  // ---------- My cards (screen 5) ----------

  function myCardsPage(ctx) {
    const me = ctx.person;
    const byTitle = (a, b) => a.card.title.localeCompare(b.card.title, 'en', { sensitivity: 'base' }) || a.card.number - b.card.number;
    const owned = db.prepare("SELECT * FROM card WHERE owner_id = ? AND status = 'published'").all(me.id)
      .map((card) => ({ card, collection: getCollection(db, card.collection_id) }))
      .filter(({ card, collection }) => cards.canSeeCard(db, me, card, collection))
      .map((x) => ({ ...x, t: trustOf(x.card, x.collection) }));
    const unverified = owned.filter((x) => x.t.trust === 'unverified').sort(byTitle);
    const dueSoon = owned.filter((x) => x.t.trust === 'verified' && x.t.dueSoon).sort(byTitle);
    const verified = owned.filter((x) => x.t.trust === 'verified' && !x.t.dueSoon).sort(byTitle);
    const drafts = db.prepare("SELECT * FROM card WHERE created_by = ? AND status = 'draft'").all(me.id)
      .map((card) => ({ card, collection: getCollection(db, card.collection_id) }))
      .filter(({ card, collection }) => cards.canSeeCard(db, me, card, collection))
      .sort(byTitle);

    const item = ({ card, collection, t }) => html`<li data-card="${kb(card.number)}"><a href="/cards/${card.number}">${kb(card.number)} ${card.title}</a> <span class="muted">· ${collection.name}</span><br>${t ? trustBlock(t) : html`<span class="badge draft">Draft</span> <span class="muted">Created ${day(card.created_at)}</span>`}</li>`;
    const section = (id, title, list, empty) => html`<h2>${title} <span class="muted">(${list.length})</span></h2>
${list.length ? html`<ul class="cards" id="${id}">${list.map(item)}</ul>` : html`<p class="muted">${empty}</p>`}`;
    const body = html`<h1>My cards</h1>
${section('my-unverified', 'Unverified', unverified, 'None of your cards are unverified.')}
${section('my-due-soon', 'Due soon', dueSoon, 'None of your cards are due for review soon.')}
${section('my-verified', 'Verified', verified, 'No verified cards.')}
${section('my-drafts', 'Drafts', drafts, 'You have no drafts.')}`;
    const j = (list) => list.map(({ card, t }) => ({ number: card.number, title: card.title, trust: t ? t.trust : null, trust_text: t ? t.text : '' }));
    return reply(ctx, 200, {
      title: 'My cards', active: 'my', body,
      json: { unverified: j(unverified), due_soon: j(dueSoon), verified: j(verified), drafts: j(drafts) },
    });
  }

  // ---------- routes ----------

  /** Returns true when the request was handled. */
  function route(ctx) {
    const { path, method, form, person } = ctx;
    let m;

    if (method === 'GET' && path === '/collections') { collectionsPage(ctx); return true; }
    if (method === 'GET' && path === '/my-cards') { myCardsPage(ctx); return true; }

    if ((m = /^\/collections\/([^/]+)(\/new|\/cards)?$/.exec(path))) {
      const collection = getCollection(db, m[1]);
      if (!collection || !cards.canSeeCollectionId(db, person, collection)) { notFound(ctx); return true; }
      if (method === 'GET' && !m[2]) { collectionPage(ctx, collection); return true; }
      if (method === 'GET' && m[2] === '/new') {
        if (!cards.isEditor(db, person, collection.id)) {
          reply(ctx, 403, { title: collection.name, active: 'collections', body: html`<h1>${collection.name}</h1>${alertBox(`Only editors of ${collection.name} can do this.`)}`, json: { error: `Only editors of ${collection.name} can do this.` } });
          return true;
        }
        editorPage(ctx, { collection });
        return true;
      }
      if (method === 'POST' && m[2] === '/cards') {
        const publish = form.action === 'publish';
        act(ctx, () => cards.createCard(db, clock, person, collection.id, form, { publish }), {
          ok: (n) => `/cards/${n}?done=${publish ? 'published' : 'created'}`,
          onError: (error, status) => editorPage(ctx, { collection, values: form, error, status }),
        });
        return true;
      }
      return false;
    }

    if ((m = /^\/cards\/([^/]+)(?:\/(.+))?$/.exec(path))) {
      const sub = m[2] || '';
      let found;
      try {
        found = cards.requireVisibleCard(db, person, m[1]);
      } catch (err) {
        if (err instanceof UserError) { notFound(ctx); return true; }
        throw err;
      }
      const { card, collection } = found;
      const again = (error, status, extra = {}) => cardPage(ctx, cards.getCardByNumber(db, card.number), collection, { error, status, ...extra });

      if (method === 'GET') {
        if (sub === '') { cardPage(ctx, card, collection); return true; }
        if (sub === 'edit') {
          if (!cards.isEditor(db, person, collection.id)) { again(`Only editors of ${collection.name} can do this.`, 403); return true; }
          if (card.status === 'archived') { again(`${kb(card.number)} is archived.`, 409); return true; }
          editorPage(ctx, { card, collection });
          return true;
        }
        const cm = /^compare\/(\d+)$/.exec(sub);
        if (cm) { comparePage(ctx, card, collection, Number(cm[1])); return true; }
        return false;
      }
      if (method !== 'POST') return false;

      const n = card.number;
      const simple = {
        verify: [() => cards.verifyCard(db, clock, person, n), 'verified'],
        withdraw: [() => cards.withdrawFlag(db, clock, person, n, form.flag_id || null), 'withdrawn'],
        owner: [() => cards.changeOwner(db, clock, person, n, form), 'owner'],
        archive: [() => cards.archiveCard(db, clock, person, n), 'archived'],
        restore: [() => cards.restoreCard(db, clock, person, n), 'restored'],
        follow: [() => cards.followCard(db, clock, person, n), 'followed'],
        unfollow: [() => cards.unfollowCard(db, clock, person, n), 'unfollowed'],
      };
      if (simple[sub]) {
        const [fn, done] = simple[sub];
        act(ctx, fn, { ok: `/cards/${n}?done=${done}`, onError: (error, status) => again(error, status) });
        return true;
      }
      if (sub === 'flag') {
        act(ctx, () => cards.flagCard(db, clock, person, n, form), {
          ok: `/cards/${n}?done=flagged`,
          onError: (error, status) => again(error, status, { reason: form.reason || '' }),
        });
        return true;
      }
      if (sub === 'delete') {
        act(ctx, () => cards.deleteDraft(db, clock, person, n), {
          ok: (collectionId) => `/collections/${collectionId}?tab=drafts&done=deleted`,
          onError: (error, status) => again(error, status),
        });
        return true;
      }
      if (sub === 'edit') {
        const publish = form.action !== 'save_draft';
        act(ctx, () => (publish ? cards.publishCard(db, clock, person, n, form) : cards.saveDraft(db, clock, person, n, form)), {
          ok: `/cards/${n}?done=${publish ? 'published' : 'saved'}`,
          onError: (error, status) => {
            if (status === 403 && !cards.isEditor(db, person, collection.id)) return again(error, status);
            return editorPage(ctx, { card, collection, values: form, error, status });
          },
        });
        return true;
      }
      return false;
    }
    return false;
  }

  return { route };
}

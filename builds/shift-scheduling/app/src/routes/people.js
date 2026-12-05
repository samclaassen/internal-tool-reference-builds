// People and positions (manager only). Wages are only ever rendered or
// returned from these manager-only routes.

import { html, raw } from '../html.js';
import { newId, newToken, logEvent, tx } from '../db.js';
import { nowIso } from '../clock.js';
import {
  deactivationMessage, fmtHours, fmtMoney, futureShifts, isEmail, normalizeEmail,
  parseHoursToMinutes, parseMoneyToCents, positionRemovalMessage,
} from '../rules.js';

function allPositions(db) {
  return db.prepare('SELECT * FROM position ORDER BY name').all();
}

function positionsByPerson(db) {
  const map = new Map();
  for (const r of db.prepare('SELECT pp.person_id, p.id, p.name FROM person_position pp JOIN position p ON p.id = pp.position_id ORDER BY p.name').all()) {
    if (!map.has(r.person_id)) map.set(r.person_id, []);
    map.get(r.person_id).push({ id: r.id, name: r.name });
  }
  return map;
}

function personJson(p, positions) {
  return {
    id: p.id,
    name: p.name,
    email: p.email,
    phone: p.phone,
    is_manager: !!p.is_manager,
    active: !!p.active,
    wage_cents: p.wage_cents,
    max_weekly_minutes: p.max_weekly_minutes,
    positions: (positions || []).map((x) => x.name),
  };
}

function personForm(ctx, { person = null, values, errors = [] }) {
  const positions = allPositions(ctx.db);
  const isNew = !person;
  const action = isNew ? '/people' : `/people/${encodeURIComponent(person.id)}`;
  const held = new Set(values.positions);
  ctx.page(isNew ? 'Add person' : `Edit ${person.name}`, html`
<p><a href="/people">&larr; People</a></p>
<h1>${isNew ? 'Add person' : `Edit ${person.name}`}</h1>
${errors.length ? html`<div class="errors" role="alert"><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
<form method="post" action="${action}" class="card">
  <label for="name">Name</label>
  <input id="name" type="text" name="name" value="${values.name}" required maxlength="80">
  <label for="email">Email</label>
  <input id="email" type="email" name="email" value="${values.email}" required maxlength="120">
  <p class="hint">They sign in with this email.</p>
  <label for="phone">Phone (optional)</label>
  <input id="phone" type="tel" name="phone" value="${values.phone}" maxlength="40">
  <div class="row">
    <div><label for="wage">Wage per hour ($)</label>
    <input id="wage" type="text" inputmode="decimal" name="wage" value="${values.wage}" required></div>
    <div><label for="max_hours">Maximum hours per week</label>
    <input id="max_hours" type="text" inputmode="decimal" name="max_hours" value="${values.max_hours}" required></div>
  </div>
  <fieldset><legend>Positions</legend>
    ${positions.length ? positions.map((p) => html`<label class="inline"><input type="checkbox" name="positions" value="${p.id}"${held.has(p.id) ? raw(' checked') : ''}> ${p.name}</label>`) : html`<p class="muted">No positions yet.</p>`}
  </fieldset>
  <label class="inline"><input type="checkbox" name="is_manager" value="1"${values.is_manager ? raw(' checked') : ''}> Manager</label>
  <label class="inline"><input type="checkbox" name="active" value="1"${values.active ? raw(' checked') : ''}> Active</label>
  <div class="actions"><button type="submit">${isNew ? 'Add person' : 'Save'}</button><a href="/people">Cancel</a></div>
</form>
${!isNew ? html`<form method="post" action="/people/${person.id}/${person.active ? 'deactivate' : 'reactivate'}" class="card">
  <p style="margin-top:0" class="muted">${person.active ? 'Deactivated people cannot sign in or be scheduled. People with future shifts cannot be deactivated until those shifts are reassigned or opened.' : `${person.name} is inactive and cannot sign in.`}</p>
  <button type="submit" class="${person.active ? 'danger' : 'secondary'}">${person.active ? `Deactivate ${person.name}` : `Reactivate ${person.name}`}</button>
</form>
<form method="post" action="/people/${person.id}/calendar-link" class="card" onsubmit="return confirm('Make a new calendar link? The old link stops working straight away.')">
  <p style="margin-top:0"><b>Calendar feed.</b> <span class="muted">If ${person.name}'s calendar link was shared or a phone was lost, make a new link: the old one stops working straight away. ${person.name} finds the new link on their own Calendar feed page.</span></p>
  <button type="submit" class="secondary">Make a new calendar link</button>
</form>` : ''}`, errors.length ? 422 : 200);
}

// Checks shared by the edit form and the deactivate button.
function activationErrors(db, p, nextActive, nextManager, tz) {
  const errors = [];
  if (p.active && !nextActive) {
    // R8: deactivating a person with future shifts is refused.
    const msg = deactivationMessage(p, futureShifts(db, p.id, nowIso()), tz);
    if (msg) errors.push(msg);
  }
  if (p.active && p.is_manager && !(nextActive && nextManager)) {
    const others = db.prepare('SELECT COUNT(*) n FROM person WHERE is_manager = 1 AND active = 1 AND id != ?').get(p.id).n;
    if (!others) errors.push('There must be at least one active manager.');
  }
  return errors;
}

function readForm(form) {
  return {
    name: String(form.get('name') ?? '').trim(),
    email: normalizeEmail(form.get('email')),
    phone: String(form.get('phone') ?? '').trim(),
    wage: String(form.get('wage') ?? '').trim(),
    max_hours: String(form.get('max_hours') ?? '').trim(),
    positions: [...new Set(form.getAll('positions'))],
    is_manager: form.get('is_manager') === '1',
    active: form.get('active') === '1',
  };
}

function validate(db, values, personId) {
  const errors = [];
  if (!values.name) errors.push('Enter a name.');
  if (values.name.length > 80) errors.push('Name is too long.');
  if (!isEmail(values.email)) errors.push('Enter a valid email address.');
  else {
    const other = db.prepare('SELECT id FROM person WHERE email = ? AND id != ?').get(values.email, personId || '');
    if (other) errors.push('Another person already uses that email.');
  }
  if (values.phone.length > 40) errors.push('Phone is too long.');
  const wage_cents = parseMoneyToCents(values.wage);
  if (wage_cents === null) errors.push('Enter the wage as dollars per hour, for example 17.50.');
  const max_weekly_minutes = parseHoursToMinutes(values.max_hours);
  if (max_weekly_minutes === null) errors.push('Enter maximum hours per week in 15-minute steps, for example 40 or 37.5.');
  const known = new Set(db.prepare('SELECT id FROM position').all().map((r) => r.id));
  if (values.positions.some((p) => !known.has(p))) errors.push('Unknown position.');
  return { errors, wage_cents, max_weekly_minutes };
}

export function register({ route }) {
  route('GET', '/people', 'manager', (ctx) => {
    const { db } = ctx;
    const people = db.prepare('SELECT * FROM person ORDER BY active DESC, name').all();
    const held = positionsByPerson(db);
    const positions = db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM person_position pp JOIN person x ON x.id = pp.person_id WHERE pp.position_id = p.id AND x.active = 1) holders
      FROM position p ORDER BY name`).all();
    ctx.page('People', html`
<h1>People and positions</h1>
<div class="actions" style="margin:0 0 1rem"><a class="button" href="/people/new">Add person</a></div>
<table class="list">
<thead><tr><th>Name</th><th>Email</th><th>Positions</th><th>Wage</th><th>Max hours</th><th>Status</th></tr></thead>
<tbody>
${people.map((p) => html`<tr class="${p.active ? '' : 'inactive'}">
  <td data-label="Name"><a href="/people/${p.id}">${p.name}</a>${p.is_manager ? html` <span class="badge info">Manager</span>` : ''}</td>
  <td data-label="Email">${p.email}${p.phone ? html`<br><span class="small muted">${p.phone}</span>` : ''}</td>
  <td data-label="Positions">${(held.get(p.id) || []).map((x) => x.name).join(', ') || html`<span class="muted">None</span>`}</td>
  <td data-label="Wage" class="num">${fmtMoney(p.wage_cents)}/h</td>
  <td data-label="Max hours" class="num">${fmtHours(p.max_weekly_minutes)} h</td>
  <td data-label="Status">${p.active ? html`<span class="badge ok">Active</span>` : html`<span class="badge">Inactive</span>`}</td>
</tr>`)}
</tbody></table>

<h2>Positions</h2>
<table class="list">
<thead><tr><th>Position</th><th>Active people</th><th>Rename</th><th></th></tr></thead>
<tbody>
${positions.map((p) => html`<tr>
  <td data-label="Position"><b>${p.name}</b></td>
  <td data-label="Active people">${p.holders}</td>
  <td data-label="Rename"><form method="post" action="/positions/${p.id}" class="row"><div><input type="text" name="name" value="${p.name}" aria-label="New name for ${p.name}" required maxlength="40"></div><div class="narrow"><button class="small secondary" type="submit">Rename</button></div></form></td>
  <td><form method="post" action="/positions/${p.id}/delete" class="inline" onsubmit="return confirm('Delete this position?')"><button class="small danger" type="submit">Delete</button></form></td>
</tr>`)}
</tbody></table>
<form method="post" action="/positions" class="card row" style="margin-top:1rem">
  <div><label for="new-position">New position</label><input id="new-position" type="text" name="name" required maxlength="40" placeholder="e.g. Cashier"></div>
  <div class="narrow"><button type="submit">Add position</button></div>
</form>`);
  });

  route('GET', '/people/new', 'manager', (ctx) => {
    personForm(ctx, { values: { name: '', email: '', phone: '', wage: '', max_hours: '40', positions: [], is_manager: false, active: true } });
  });

  route('POST', '/people', 'manager', (ctx) => {
    const { db } = ctx;
    const values = readForm(ctx.form);
    const { errors, wage_cents, max_weekly_minutes } = validate(db, values, null);
    if (errors.length) return personForm(ctx, { values, errors });
    const id = newId('per');
    tx(db, () => {
      db.prepare(`INSERT INTO person (id, name, email, phone, is_manager, active, wage_cents, max_weekly_minutes, calendar_token)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, values.name, values.email, values.phone || null, values.is_manager ? 1 : 0, values.active ? 1 : 0, wage_cents, max_weekly_minutes, newToken());
      const ins = db.prepare('INSERT INTO person_position (person_id, position_id) VALUES (?, ?)');
      for (const p of values.positions) ins.run(id, p);
      logEvent(db, { actor_id: ctx.person.id, type: 'person.created', data: { person_id: id, name: values.name, email: values.email, is_manager: values.is_manager, active: values.active, wage_cents, max_weekly_minutes, positions: values.positions } });
    });
    ctx.redirect('/people', { type: 'ok', msg: `${values.name} added.` });
  });

  const loadPerson = (ctx) => {
    const p = ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(ctx.params.id);
    if (!p) ctx.fail(404, 'No such person.');
    return p;
  };

  route('GET', '/people/:id', 'manager', (ctx) => {
    const p = loadPerson(ctx);
    if (!p) return;
    const held = (positionsByPerson(ctx.db).get(p.id) || []).map((x) => x.id);
    personForm(ctx, {
      person: p,
      values: { name: p.name, email: p.email, phone: p.phone || '', wage: (p.wage_cents / 100).toFixed(2), max_hours: fmtHours(p.max_weekly_minutes), positions: held, is_manager: !!p.is_manager, active: !!p.active },
    });
  });

  route('POST', '/people/:id', 'manager', (ctx) => {
    const { db, tz } = ctx;
    const p = loadPerson(ctx);
    if (!p) return;
    const values = readForm(ctx.form);
    const { errors, wage_cents, max_weekly_minutes } = validate(db, values, p.id);
    const before = (positionsByPerson(db).get(p.id) || []).map((x) => x.id);
    const now = nowIso();

    if (!errors.length) {
      // R8 and "keep one active manager".
      errors.push(...activationErrors(db, p, values.active, values.is_manager, tz));
      // Removing a position the person still has future shifts in is refused too.
      for (const posId of before.filter((x) => !values.positions.includes(x))) {
        const pos = db.prepare('SELECT name FROM position WHERE id = ?').get(posId);
        const msg = positionRemovalMessage(p, pos.name, futureShifts(db, p.id, now, posId), tz);
        if (msg) errors.push(msg);
      }
    }
    if (errors.length) return personForm(ctx, { person: p, values, errors });

    const changes = {};
    const next = { name: values.name, email: values.email, phone: values.phone || null, is_manager: values.is_manager ? 1 : 0, active: values.active ? 1 : 0, wage_cents, max_weekly_minutes };
    for (const [k, v] of Object.entries(next)) if (p[k] !== v) changes[k] = { from: p[k], to: v };
    const added = values.positions.filter((x) => !before.includes(x));
    const removed = before.filter((x) => !values.positions.includes(x));
    if (added.length || removed.length) changes.positions = { added, removed };

    tx(db, () => {
      db.prepare(`UPDATE person SET name = ?, email = ?, phone = ?, is_manager = ?, active = ?, wage_cents = ?, max_weekly_minutes = ? WHERE id = ?`)
        .run(next.name, next.email, next.phone, next.is_manager, next.active, next.wage_cents, next.max_weekly_minutes, p.id);
      db.prepare('DELETE FROM person_position WHERE person_id = ?').run(p.id);
      const ins = db.prepare('INSERT INTO person_position (person_id, position_id) VALUES (?, ?)');
      for (const pos of values.positions) ins.run(p.id, pos);
      if (Object.keys(changes).length) {
        let type = 'person.updated';
        if (changes.active) type = next.active ? 'person.reactivated' : 'person.deactivated';
        logEvent(db, { actor_id: ctx.person.id, type, data: { person_id: p.id, changes } });
      }
    });
    if (!next.active) db.prepare('DELETE FROM session WHERE person_id = ?').run(p.id);
    ctx.redirect('/people', { type: 'ok', msg: `${values.name} saved.` });
  });

  const setActive = (active) => (ctx) => {
    const { db, tz } = ctx;
    const p = loadPerson(ctx);
    if (!p) return;
    const back = `/people/${p.id}`;
    if (!!p.active === active) return ctx.redirect(back);
    const errors = activationErrors(db, p, active, !!p.is_manager, tz);
    if (errors.length) return ctx.redirect(back, { type: 'error', msg: errors.join(' ') });
    tx(db, () => {
      db.prepare('UPDATE person SET active = ? WHERE id = ?').run(active ? 1 : 0, p.id);
      logEvent(db, { actor_id: ctx.person.id, type: active ? 'person.reactivated' : 'person.deactivated', data: { person_id: p.id, changes: { active: { from: p.active, to: active ? 1 : 0 } } } });
    });
    if (!active) db.prepare('DELETE FROM session WHERE person_id = ?').run(p.id);
    ctx.redirect('/people', { type: 'ok', msg: `${p.name} ${active ? 'reactivated' : 'deactivated'}.` });
  };
  route('POST', '/people/:id/deactivate', 'manager', setActive(false));
  route('POST', '/people/:id/reactivate', 'manager', setActive(true));

  // Positions
  route('POST', '/positions', 'manager', (ctx) => {
    const { db } = ctx;
    const name = String(ctx.form.get('name') ?? '').trim();
    if (!name || name.length > 40) return ctx.redirect('/people', { type: 'error', msg: 'Enter a position name (up to 40 characters).' });
    if (db.prepare('SELECT 1 FROM position WHERE name = ?').get(name)) return ctx.redirect('/people', { type: 'error', msg: `There is already a position called ${name}.` });
    const id = newId('pos');
    tx(db, () => {
      db.prepare('INSERT INTO position (id, name) VALUES (?, ?)').run(id, name);
      logEvent(db, { actor_id: ctx.person.id, type: 'position.created', data: { position_id: id, name } });
    });
    ctx.redirect('/people', { type: 'ok', msg: `Position ${name} added.` });
  });

  route('POST', '/positions/:id', 'manager', (ctx) => {
    const { db } = ctx;
    const pos = db.prepare('SELECT * FROM position WHERE id = ?').get(ctx.params.id);
    if (!pos) return ctx.fail(404, 'No such position.');
    const name = String(ctx.form.get('name') ?? '').trim();
    if (!name || name.length > 40) return ctx.redirect('/people', { type: 'error', msg: 'Enter a position name (up to 40 characters).' });
    if (db.prepare('SELECT 1 FROM position WHERE name = ? AND id != ?').get(name, pos.id)) return ctx.redirect('/people', { type: 'error', msg: `There is already a position called ${name}.` });
    if (name === pos.name) return ctx.redirect('/people');
    tx(db, () => {
      db.prepare('UPDATE position SET name = ? WHERE id = ?').run(name, pos.id);
      logEvent(db, { actor_id: ctx.person.id, type: 'position.renamed', data: { position_id: pos.id, from: pos.name, to: name } });
    });
    ctx.redirect('/people', { type: 'ok', msg: `${pos.name} renamed to ${name}.` });
  });

  route('POST', '/positions/:id/delete', 'manager', (ctx) => {
    const { db } = ctx;
    const pos = db.prepare('SELECT * FROM position WHERE id = ?').get(ctx.params.id);
    if (!pos) return ctx.fail(404, 'No such position.');
    const people = db.prepare('SELECT COUNT(*) n FROM person_position WHERE position_id = ?').get(pos.id).n;
    const templates = db.prepare('SELECT COUNT(*) n FROM template WHERE position_id = ?').get(pos.id).n;
    const shifts = db.prepare('SELECT COUNT(*) n FROM shift WHERE position_id = ?').get(pos.id).n;
    if (people || templates || shifts) {
      const uses = [];
      if (people) uses.push(`${people} ${people === 1 ? 'person' : 'people'}`);
      if (templates) uses.push(`${templates} ${templates === 1 ? 'template' : 'templates'}`);
      if (shifts) uses.push(`${shifts} ${shifts === 1 ? 'shift' : 'shifts'}`);
      return ctx.redirect('/people', { type: 'error', msg: `${pos.name} can't be deleted: it is used by ${uses.join(', ')}.` });
    }
    tx(db, () => {
      db.prepare('DELETE FROM position WHERE id = ?').run(pos.id);
      logEvent(db, { actor_id: ctx.person.id, type: 'position.deleted', data: { position_id: pos.id, name: pos.name } });
    });
    ctx.redirect('/people', { type: 'ok', msg: `${pos.name} deleted.` });
  });

  // JSON API for managers (staff are refused: wages never leave manager routes).
  route('GET', '/api/people', 'manager', (ctx) => {
    const held = positionsByPerson(ctx.db);
    const people = ctx.db.prepare('SELECT * FROM person ORDER BY name').all();
    ctx.json({ people: people.map((p) => personJson(p, held.get(p.id))) });
  });

  route('GET', '/api/people/:id', 'manager', (ctx) => {
    const p = ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(ctx.params.id);
    if (!p) return ctx.json({ error: 'Not found.' }, 404);
    ctx.json({ person: personJson(p, positionsByPerson(ctx.db).get(p.id)) });
  });
}

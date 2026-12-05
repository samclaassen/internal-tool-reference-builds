// Server-rendered HTML. Every value is escaped by the html`` tag.
import { qrSvg } from './qr.js';
import { html, raw, formatMoney, formatDateTime, formatShortDateTime, appTimeZone, formatDate, qtyUnit, plural, centsToInput } from './format.js';

// ------------------------------------------------------------------ layout
export function layout(ctx, { title, body }) {
  const v = ctx.viewer;
  const admin = v && v.role === 'admin';
  const nav = v ? html`
    <nav aria-label="Main">
      <ul>
        <li><a href="/" ${ctx.section === 'items' ? raw('aria-current="page"') : ''}>Items</a></li>
        <li><a href="/scan" ${ctx.section === 'scan' ? raw('aria-current="page"') : ''}>Scan</a></li>
        <li><a href="/purchase-orders" ${ctx.section === 'pos' ? raw('aria-current="page"') : ''}>Purchase orders</a></li>
        ${admin ? html`<li><a href="/reorder" ${ctx.section === 'reorder' ? raw('aria-current="page"') : ''}>Reorder</a></li>` : ''}
        <li><a href="/counts" ${ctx.section === 'counts' ? raw('aria-current="page"') : ''}>Counts</a></li>
        ${admin ? html`<li><a href="/reports" ${ctx.section === 'reports' ? raw('aria-current="page"') : ''}>Reports</a></li>` : ''}
        ${admin ? html`
          <li><a href="/labels" ${ctx.section === 'labels' ? raw('aria-current="page"') : ''}>Labels</a></li>
          <li><a href="/locations" ${ctx.section === 'locations' ? raw('aria-current="page"') : ''}>Locations</a></li>
          <li><a href="/suppliers" ${ctx.section === 'suppliers' ? raw('aria-current="page"') : ''}>Suppliers</a></li>
          <li><a href="/people" ${ctx.section === 'people' ? raw('aria-current="page"') : ''}>People</a></li>
          <li><a href="/outbox" ${ctx.section === 'outbox' ? raw('aria-current="page"') : ''}>Outbox</a></li>` : ''}
      </ul>
    </nav>
    <div class="who">
      <span>${v.name} <span class="role">(${v.role === 'admin' ? 'Admin' : 'Staff'})</span></span>
      <form method="post" action="/signout"><button type="submit" class="link-button">Sign out</button></form>
    </div>` : '';
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${ctx.companyName} Inventory</title>
<link rel="stylesheet" href="/static/app.css">
<script src="/static/app.js" defer></script>
</head>
<body${ctx.bodyClass ? raw(` class="${ctx.bodyClass}"`) : ''}>
${ctx.dev ? devbar(ctx) : ''}
<header class="site">
  <a class="brand" href="/">${ctx.companyName} <span>Inventory</span></a>
  ${nav}
</header>
<main id="main">
${body}
</main>
</body>
</html>`;
}

function devbar(ctx) {
  const d = ctx.dev;
  const offsetDays = d.offsetMs / 86400000;
  const offsetText = d.offsetMs === 0 ? 'real time'
    : `${Number.isInteger(offsetDays) ? offsetDays : offsetDays.toFixed(2)} days ahead of real time`;
  return html`
<div data-devbar class="devbar" role="region" aria-label="Development controls">
  <p class="devbar-title"><strong>Development mode</strong> — these controls are hidden in production.</p>
  <div class="devbar-row">
    <form method="post" action="/dev/sign-in-as" class="inline">
      <input type="hidden" name="back" value="${ctx.path}">
      <label for="dev-person">Sign in as</label>
      <select id="dev-person" name="person_id">
        ${d.people.map((p) => html`<option value="${p.id}" ${ctx.viewer && ctx.viewer.id === p.id ? raw('selected') : ''}>${p.name} (${p.role === 'admin' ? 'Admin' : 'Staff'}${p.active ? '' : ', inactive'})</option>`)}
      </select>
      <button type="submit">Sign in</button>
    </form>
    <form method="post" action="/dev/sign-in-as" class="inline">
      <input type="hidden" name="back" value="${ctx.path}">
      <label for="dev-email">or as any email</label>
      <input id="dev-email" name="email" type="email" placeholder="someone@example.com" size="22">
      <button type="submit">Sign in with email</button>
    </form>
  </div>
  <div class="devbar-row">
    <p class="inline">App clock: <strong data-app-clock="${d.nowIso}">${formatDateTime(d.nowIso)}</strong> (${offsetText})</p>
    <form method="post" action="/dev/clock" class="inline">
      <input type="hidden" name="back" value="${ctx.path}">
      <label for="dev-days">Days</label>
      <input id="dev-days" name="days" type="number" min="0" max="3650" step="1" value="1" class="narrow">
      <label for="dev-hours">Hours</label>
      <input id="dev-hours" name="hours" type="number" min="0" max="23" step="1" value="0" class="narrow">
      <button type="submit">Move the clock forward</button>
    </form>
    <form method="post" action="/dev/run-daily-job" class="inline">
      <input type="hidden" name="back" value="${ctx.path}">
      <button type="submit">Run daily job now</button>
    </form>
    <form method="post" action="/dev/reset" class="inline">
      <input type="hidden" name="back" value="${ctx.path}">
      <button type="submit" class="danger">Reset to seed data</button>
    </form>
  </div>
  ${d.message ? html`<p class="devbar-message" role="status">${d.message}</p>` : ''}
</div>`;
}

// ------------------------------------------------------------------ helpers
function notice(text) { return text ? html`<p class="notice" role="status">${text}</p>` : ''; }
function errorBox(text) { return text ? html`<p class="error" role="alert">${text}</p>` : ''; }

function formErrorSummary(errors) {
  if (!errors || !Object.keys(errors).length) return '';
  return html`<div class="error" role="alert">
    <p><strong>Please fix the problems below.</strong></p>
    <ul>${Object.entries(errors).map(([k, msg]) => html`<li><a href="#f-${k}">${msg}</a></li>`)}</ul>
  </div>`;
}

function field({ name, label, value = '', errors = {}, type = 'text', required = false, hint = '', attrs = '' }) {
  const err = errors[name];
  const describedBy = [hint ? `h-${name}` : '', err ? `e-${name}` : ''].filter(Boolean).join(' ');
  return html`<div class="field ${err ? 'has-error' : ''}">
    <label for="f-${name}">${label}${required ? '' : html` <span class="optional">(optional)</span>`}</label>
    ${hint ? html`<p class="hint" id="h-${name}">${hint}</p>` : ''}
    ${err ? html`<p class="field-error" id="e-${name}">${err}</p>` : ''}
    <input id="f-${name}" name="${name}" type="${type}" value="${value ?? ''}" ${required ? raw('required') : ''}
      ${describedBy ? raw(`aria-describedby="${describedBy}"`) : ''} ${err ? raw('aria-invalid="true"') : ''} ${raw(attrs)}>
  </div>`;
}

function selectField({ name, label, options, value, errors = {}, required = false, hint = '', blank = null }) {
  const err = errors[name];
  const describedBy = [hint ? `h-${name}` : '', err ? `e-${name}` : ''].filter(Boolean).join(' ');
  return html`<div class="field ${err ? 'has-error' : ''}">
    <label for="f-${name}">${label}${required ? '' : html` <span class="optional">(optional)</span>`}</label>
    ${hint ? html`<p class="hint" id="h-${name}">${hint}</p>` : ''}
    ${err ? html`<p class="field-error" id="e-${name}">${err}</p>` : ''}
    <select id="f-${name}" name="${name}" ${required ? raw('required') : ''}
      ${describedBy ? raw(`aria-describedby="${describedBy}"`) : ''} ${err ? raw('aria-invalid="true"') : ''}>
      ${blank !== null ? html`<option value="">${blank}</option>` : ''}
      ${options.map((o) => html`<option value="${o.value}" ${String(o.value) === String(value ?? '') ? raw('selected') : ''}>${o.label}</option>`)}
    </select>
  </div>`;
}

function photoTag(item, size = 48) {
  if (!item.photo) return html`<span class="nophoto" style="width:${size}px;height:${size}px">No photo</span>`;
  return html`<img src="/photos/${item.photo}" alt="Photo of ${item.name}" width="${size}" height="${size}" class="thumb" loading="lazy">`;
}

function lowBadge(item) {
  if (!item.low) return '';
  return html`<span class="badge low">Low</span>${item.on_order > 0 ? html` <span class="on-order">${item.on_order} on order</span>` : ''}`;
}

const TYPE_LABELS = { opening: 'Opening balance', receive: 'Receive', use: 'Use', move: 'Move', adjust: 'Adjust', count: 'Count' };
const STATUS_LABELS = { draft: 'Draft', sent: 'Sent', partially_received: 'Partially received', received: 'Received', cancelled: 'Cancelled' };

// ------------------------------------------------------------------ sign in
export function signInPage(ctx, { message = '', googleEnabled, allowedDomain }) {
  return layout(ctx, {
    title: 'Sign in',
    body: html`
      <h1>Sign in</h1>
      ${message ? html`<p class="error" role="alert">${message}</p>` : ''}
      ${googleEnabled
        ? html`<p>Sign in with your ${allowedDomain ? html`<strong>@${allowedDomain}</strong> ` : ''}Google account.</p>
               <p><a class="button" href="/auth/google">Sign in with Google</a></p>`
        : html`<p>Google sign-in is not configured on this server (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).</p>`}
      ${ctx.dev ? html`<p class="hint">In development you can also use the “Sign in as” switcher in the development bar at the top of the page.</p>` : ''}`,
  });
}

export function deniedPage(ctx, { email }) {
  return layout(ctx, {
    title: 'Not allowed',
    body: html`
      <h1>You can’t use Inventory yet</h1>
      <p class="error" role="alert">Ask an admin to add you.</p>
      ${email ? html`<p>You signed in as <strong>${email}</strong>, which does not match an active person in ${ctx.companyName}.</p>` : ''}
      <p><a href="/signin">Back to sign in</a></p>`,
  });
}

export function errorPage(ctx, { status, message }) {
  const titles = { 403: 'Not allowed', 404: 'Not found', 409: 'Not possible', 413: 'Too large' };
  return layout(ctx, {
    title: titles[status] || 'Something went wrong',
    body: html`<h1>${titles[status] || 'Something went wrong'}</h1>
      <p class="error" role="alert">${message}</p>
      <p><a href="/">Back to items</a></p>`,
  });
}

// ------------------------------------------------------------------ items list
export function itemsListPage(ctx, { items, filters, locations, suppliers }) {
  const admin = ctx.viewer.role === 'admin';
  const loc = filters.location_id ? locations.find((l) => l.id === filters.location_id) : null;
  const totalValue = admin ? items.reduce((a, i) => a + i.value_cents, 0) : 0;
  return layout(ctx, {
    title: 'Items',
    body: html`
      <div class="page-head">
        <h1>Items</h1>
        ${admin ? html`<a class="button" href="/items/new">New item</a>` : ''}
      </div>
      ${notice(ctx.notice)}
      <form method="get" action="/" class="filters" role="search" aria-label="Filter items">
        <div class="field">
          <label for="q">Search name, SKU or barcode</label>
          <input id="q" name="q" type="search" value="${filters.q || ''}" inputmode="search" autocomplete="off">
        </div>
        <div class="field">
          <label for="location">Location</label>
          <select id="location" name="location">
            <option value="">All locations</option>
            ${locations.map((l) => html`<option value="${l.id}" ${filters.location_id === l.id ? raw('selected') : ''}>${l.name}${l.active ? '' : ' (inactive)'}</option>`)}
          </select>
        </div>
        <div class="field">
          <label for="supplier">Supplier</label>
          <select id="supplier" name="supplier">
            <option value="">All suppliers</option>
            ${suppliers.map((s) => html`<option value="${s.id}" ${filters.supplier_id === s.id ? raw('selected') : ''}>${s.name}</option>`)}
          </select>
        </div>
        <div class="field checkbox">
          <input id="low" name="low" type="checkbox" value="1" ${filters.low ? raw('checked') : ''}>
          <label for="low">Low stock only</label>
        </div>
        <div class="field checkbox">
          <input id="archived" name="archived" type="checkbox" value="1" ${filters.archived ? raw('checked') : ''}>
          <label for="archived">Include archived</label>
        </div>
        <div class="field actions">
          <button type="submit">Filter</button>
          <a href="/">Clear</a>
        </div>
      </form>
      <p class="count" role="status">${items.length} ${items.length === 1 ? 'item' : 'items'}${loc ? html` with stock at ${loc.name}` : ''}</p>
      <div class="table-wrap">
      <table class="items">
        <caption class="visually-hidden">Items${loc ? ` at ${loc.name}` : ''}</caption>
        <thead><tr>
          <th scope="col">Photo</th>
          <th scope="col">Item</th>
          <th scope="col">SKU</th>
          ${loc ? html`<th scope="col" class="num">At ${loc.name}</th>` : ''}
          <th scope="col" class="num">On hand</th>
          <th scope="col">Stock</th>
          ${admin ? html`<th scope="col" class="num">Value</th>` : ''}
        </tr></thead>
        <tbody>
          ${items.length === 0 ? html`<tr><td colspan="${6 + (loc ? 1 : 0) + (admin ? 1 : 0)}">No items match.</td></tr>` : ''}
          ${items.map((i) => html`<tr data-sku="${i.sku}">
            <td>${photoTag(i)}</td>
            <td><a href="/i/${encodeURIComponent(i.sku)}">${i.name}</a>${i.archived ? html` <span class="badge archived">Archived</span>` : ''}</td>
            <td>${i.sku}</td>
            ${loc ? html`<td class="num">${qtyUnit(i.at_location, i.unit)}</td>` : ''}
            <td class="num" data-total="${i.on_hand}">${qtyUnit(i.on_hand, i.unit)}</td>
            <td>${lowBadge(i)}</td>
            ${admin ? html`<td class="num">${formatMoney(i.value_cents)}</td>` : ''}
          </tr>`)}
        </tbody>
        ${admin && items.length ? html`<tfoot><tr>
          <th scope="row" colspan="${5 + (loc ? 1 : 0)}">Total value of listed items (latest unit cost)</th>
          <td class="num">${formatMoney(totalValue)}</td>
        </tr></tfoot>` : ''}
      </table>
      </div>`,
  });
}

// ------------------------------------------------------------------ item page
export function itemPage(ctx, data, { error = '', forms = {}, recorded = '' } = {}) {
  const { item, locations, onOrder, history, historySum, costHistory } = data;
  const admin = ctx.viewer.role === 'admin';
  const enc = encodeURIComponent(item.sku);
  return layout(ctx, {
    title: item.name,
    body: html`
      <p class="crumbs"><a href="/">Items</a> › ${item.sku}</p>
      <div class="page-head">
        <h1>${item.name}</h1>
        ${admin ? html`<div class="actions">
          <a class="button" href="/i/${enc}/edit">Edit</a>
          ${item.archived
            ? html`<form method="post" action="/i/${enc}/unarchive" class="inline"><button type="submit">Restore from archive</button></form>`
            : html`<form method="post" action="/i/${enc}/archive" class="inline"><button type="submit" class="secondary">Archive</button></form>`}
        </div>` : ''}
      </div>
      ${notice(ctx.notice)}
      ${notice(recorded)}
      ${errorBox(error)}
      <div class="item-top">
        <div class="item-photo">${item.photo
          ? html`<img src="/photos/${item.photo}" alt="Photo of ${item.name}" class="photo">`
          : html`<span class="nophoto large">No photo</span>`}</div>
        <dl class="details">
          <dt>SKU</dt><dd>${item.sku}</dd>
          <dt>Unit</dt><dd>${item.unit}</dd>
          <dt>Barcode</dt><dd>${item.barcode || '—'}</dd>
          <dt>Supplier</dt><dd>${item.supplier_name || '—'}</dd>
          <dt>Reorder point</dt><dd>${qtyUnit(item.reorder_point, item.unit)}</dd>
          <dt>Reorder quantity</dt><dd>${qtyUnit(item.reorder_qty, item.unit)}</dd>
          <dt>Total on hand</dt><dd><strong data-total="${item.on_hand}">${qtyUnit(item.on_hand, item.unit)}</strong> ${lowBadge(item)}</dd>
          <dt>On order</dt><dd>${qtyUnit(item.on_order, item.unit)}</dd>
          ${admin ? html`
            <dt>Unit cost</dt><dd>${formatMoney(item.unit_cost_cents)}</dd>
            <dt>Stock value</dt><dd>${formatMoney(item.value_cents)} <span class="hint">(on hand × latest unit cost)</span></dd>` : ''}
          ${item.archived ? html`<dt>Status</dt><dd><span class="badge archived">Archived</span></dd>` : ''}
        </dl>
      </div>

      ${item.archived ? '' : recordStockSection(ctx, data, forms)}

      <h2 id="by-location">Quantity by location</h2>
      <table aria-labelledby="by-location">
        <thead><tr><th scope="col">Location</th><th scope="col" class="num">On hand</th></tr></thead>
        <tbody>
          ${locations.map((l) => html`<tr data-location="${l.code}"><th scope="row"><a href="/l/${encodeURIComponent(l.code)}">${l.name}</a>${l.active ? '' : ' (inactive)'}</th><td class="num">${qtyUnit(l.quantity, item.unit)}</td></tr>`)}
        </tbody>
        <tfoot><tr><th scope="row">Total</th><td class="num">${qtyUnit(item.on_hand, item.unit)}</td></tr></tfoot>
      </table>

      <h2 id="on-order">On order</h2>
      ${onOrder.length === 0 ? html`<p>Nothing on order.</p>` : html`
      <table aria-labelledby="on-order">
        <thead><tr><th scope="col">Purchase order</th><th scope="col">Status</th><th scope="col">Expected</th><th scope="col" class="num">Ordered</th><th scope="col" class="num">Received</th><th scope="col" class="num">Outstanding</th></tr></thead>
        <tbody>${onOrder.map((o) => html`<tr>
          <th scope="row"><a href="/purchase-orders/${encodeURIComponent(o.number)}">${o.number}</a></th><td>${STATUS_LABELS[o.status]}</td><td>${formatDate(o.expected_date)}</td>
          <td class="num">${o.qty_ordered}</td><td class="num">${o.qty_received}</td><td class="num">${qtyUnit(o.outstanding, item.unit)}</td>
        </tr>`)}</tbody>
      </table>`}

      <h2 id="history">Movement history</h2>
      <p class="hint">Every use, delivery, move, adjustment and count, oldest first, times in ${appTimeZone()}. Movements are permanent; mistakes are corrected with an adjustment.</p>
      <div class="table-wrap">
      <table aria-labelledby="history" class="history">
        <thead><tr>
          <th scope="col">When</th><th scope="col">Type</th><th scope="col">Location</th>
          <th scope="col" class="num">Change</th><th scope="col" class="num">Total after</th>
          <th scope="col">By</th><th scope="col">Reason</th><th scope="col">Reference</th>
          ${admin ? html`<th scope="col" class="num">Unit cost</th>` : ''}
        </tr></thead>
        <tbody>
          ${history.length === 0 ? html`<tr><td colspan="${admin ? 9 : 8}">No movements yet.</td></tr>` : ''}
          ${history.map((m) => html`<tr data-type="${m.type}">
            <td class="when">${formatShortDateTime(m.at)}</td>
            <td>${TYPE_LABELS[m.type]}</td>
            <td>${m.type === 'move' ? html`${m.from} → ${m.to}` : m.location_name}</td>
            <td class="num" data-quantity="${m.quantity}">${m.type === 'move' ? html`${m.moved} moved` : (m.quantity > 0 ? '+' : '') + m.quantity}</td>
            <td class="num">${m.total_after}</td>
            <td>${m.person_name || '—'}</td>
            <td>${m.reason || ''}</td>
            <td>${m.po_number ? html`<a href="/purchase-orders/${encodeURIComponent(m.po_number)}">${m.po_number}</a>` : (m.count_number ? html`<a href="/counts/${encodeURIComponent(m.count_number)}">${m.count_number}</a>` : '')}</td>
            ${admin ? html`<td class="num">${m.unit_cost_cents !== undefined ? formatMoney(m.unit_cost_cents) : ''}</td>` : ''}
          </tr>`)}
        </tbody>
        <tfoot><tr><th scope="row" colspan="4">Sum of all movements</th><td class="num" data-history-sum="${historySum}">${qtyUnit(historySum, item.unit)}</td><td colspan="${admin ? 4 : 3}"></td></tr></tfoot>
      </table>
      </div>

      ${admin && costHistory.length ? html`
        <h2 id="cost-history">Unit cost changes</h2>
        <table aria-labelledby="cost-history">
          <thead><tr><th scope="col">When</th><th scope="col">By</th><th scope="col">Source</th><th scope="col" class="num">Previous cost</th><th scope="col" class="num">New cost</th></tr></thead>
          <tbody>${costHistory.map((c) => html`<tr><td>${formatDateTime(c.at)}</td><td>${c.actor_name || '—'}</td>
            <td>${c.source === 'receive' && c.po_number ? html`Received on <a href="/purchase-orders/${encodeURIComponent(c.po_number)}">${c.po_number}</a>` : 'Item edited'}</td>
            <td class="num">${formatMoney(c.from_cents)}</td><td class="num">${formatMoney(c.to_cents)}</td></tr>`)}</tbody>
        </table>` : ''}`,
  });
}

export function itemFormPage(ctx, { item = null, values = {}, errors = {}, error = '', suppliers, movementCount = 0 }) {
  const isNew = !item;
  const v = {
    sku: values.sku ?? item?.sku ?? '',
    name: values.name ?? item?.name ?? '',
    unit: values.unit ?? item?.unit ?? '',
    barcode: values.barcode ?? item?.barcode ?? '',
    unit_cost: values.unit_cost ?? (item ? centsToInput(item.unit_cost_cents) : ''),
    reorder_point: values.reorder_point ?? item?.reorder_point ?? '',
    reorder_qty: values.reorder_qty ?? item?.reorder_qty ?? '',
    supplier_id: values.supplier_id ?? item?.supplier_id ?? '',
  };
  const unitLocked = !isNew && movementCount > 0;
  const action = isNew ? '/items/new' : `/i/${encodeURIComponent(item.sku)}/edit`;
  return layout(ctx, {
    title: isNew ? 'New item' : `Edit ${item.name}`,
    body: html`
      <p class="crumbs"><a href="/">Items</a>${item ? html` › <a href="/i/${encodeURIComponent(item.sku)}">${item.sku}</a>` : ''}</p>
      <h1>${isNew ? 'New item' : `Edit ${item.name}`}</h1>
      ${errorBox(error)}
      ${formErrorSummary(errors)}
      <form method="post" action="${action}" enctype="multipart/form-data" class="stack" novalidate>
        ${field({ name: 'sku', label: 'SKU', value: v.sku, errors, required: true, hint: 'Short and unique, such as GC-32. Item labels link to it.', attrs: 'autocapitalize="characters" autocomplete="off"' })}
        ${field({ name: 'name', label: 'Name', value: v.name, errors, required: true })}
        ${field({ name: 'unit', label: 'Unit', value: v.unit, errors, required: true,
          hint: unitLocked ? `This item has ${movementCount} movements, so its unit can no longer change (create a new item instead).` : 'The unit you buy and use it in: bottle, box, case, each.',
          attrs: unitLocked ? 'readonly' : '' })}
        ${field({ name: 'barcode', label: 'Barcode', value: v.barcode, errors, hint: 'UPC, EAN or Code 128 printed on the product. Must be unique.', attrs: 'inputmode="numeric" autocomplete="off"' })}
        ${field({ name: 'unit_cost', label: 'Unit cost ($)', value: v.unit_cost, errors, required: true, hint: 'Dollars and cents per unit, such as 4.25.', attrs: 'inputmode="decimal"' })}
        ${field({ name: 'reorder_point', label: 'Reorder point', value: v.reorder_point, errors, required: true, hint: 'Low when the total on hand is at or below this.', type: 'number', attrs: 'min="0" step="1" inputmode="numeric"' })}
        ${field({ name: 'reorder_qty', label: 'Reorder quantity', value: v.reorder_qty, errors, required: true, type: 'number', attrs: 'min="0" step="1" inputmode="numeric"' })}
        ${selectField({ name: 'supplier_id', label: 'Supplier', options: suppliers.map((s) => ({ value: s.id, label: s.name })), value: v.supplier_id, errors, required: true, blank: 'Choose a supplier' })}
        <div class="field ${errors.photo ? 'has-error' : ''}">
          <label for="f-photo">Photo <span class="optional">(optional)</span></label>
          <p class="hint" id="h-photo">JPEG, PNG, GIF or WebP, up to 5 MB.${Object.keys(errors).length ? ' If you chose a photo, choose it again.' : ''}</p>
          ${errors.photo ? html`<p class="field-error" id="e-photo">${errors.photo}</p>` : ''}
          ${item?.photo ? html`<p><img src="/photos/${item.photo}" alt="Current photo of ${item.name}" class="thumb" width="96" height="96"></p>` : ''}
          <input id="f-photo" name="photo" type="file" accept="image/jpeg,image/png,image/gif,image/webp" aria-describedby="h-photo${errors.photo ? ' e-photo' : ''}">
        </div>
        ${item?.photo ? html`<div class="field checkbox"><input id="f-remove_photo" name="remove_photo" type="checkbox" value="1"><label for="f-remove_photo">Remove the current photo</label></div>` : ''}
        <div class="form-actions">
          <button type="submit">${isNew ? 'Create item' : 'Save changes'}</button>
          <a href="${item ? `/i/${encodeURIComponent(item.sku)}` : '/'}">Cancel</a>
        </div>
      </form>`,
  });
}

// ------------------------------------------------------------------ people
export function peoplePage(ctx, { people }) {
  return layout(ctx, {
    title: 'People',
    body: html`
      <div class="page-head"><h1>People</h1><a class="button" href="/people/new">Add person</a></div>
      ${notice(ctx.notice)}
      <p class="hint">People sign in with their company Google account. Only active people can sign in.</p>
      <div class="table-wrap">
      <table>
        <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Default location</th><th scope="col">Status</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead>
        <tbody>${people.map((p) => html`<tr>
          <th scope="row">${p.name}</th><td>${p.email}</td><td>${p.role === 'admin' ? 'Admin' : 'Staff'}</td>
          <td>${p.default_location_name || '—'}</td><td>${p.active ? 'Active' : html`<span class="badge archived">Inactive</span>`}</td>
          <td><a href="/people/${p.id}/edit">Edit<span class="visually-hidden"> ${p.name}</span></a></td>
        </tr>`)}</tbody>
      </table>
      </div>`,
  });
}

export function personFormPage(ctx, { person = null, values = {}, errors = {}, locations }) {
  const isNew = !person;
  const v = {
    name: values.name ?? person?.name ?? '',
    email: values.email ?? person?.email ?? '',
    role: values.role ?? person?.role ?? 'staff',
    default_location_id: values.default_location_id ?? person?.default_location_id ?? '',
    active: values.active !== undefined ? values.active === '1' : (person ? !!person.active : true),
  };
  return layout(ctx, {
    title: isNew ? 'Add person' : `Edit ${person.name}`,
    body: html`
      <p class="crumbs"><a href="/people">People</a></p>
      <h1>${isNew ? 'Add person' : `Edit ${person.name}`}</h1>
      ${formErrorSummary(errors)}
      <form method="post" action="${isNew ? '/people/new' : `/people/${person.id}/edit`}" class="stack" novalidate>
        ${field({ name: 'name', label: 'Name', value: v.name, errors, required: true, attrs: 'autocomplete="off"' })}
        ${field({ name: 'email', label: 'Email', value: v.email, errors, required: true, type: 'email', hint: ctx.allowedDomain ? `Their company Google account, ending in @${ctx.allowedDomain}.` : '', attrs: 'autocomplete="off"' })}
        ${selectField({ name: 'role', label: 'Role', options: [{ value: 'staff', label: 'Staff' }, { value: 'admin', label: 'Admin' }], value: v.role, errors, required: true,
          hint: 'Admins manage people, locations, suppliers, items and costs. Staff see items and quantities but never costs.' })}
        ${selectField({ name: 'default_location_id', label: 'Default location', options: locations.filter((l) => l.active || l.id === v.default_location_id).map((l) => ({ value: l.id, label: l.name })), value: v.default_location_id, errors, blank: 'None' })}
        <input type="hidden" name="active_present" value="1">
        <div class="field checkbox ${errors.active ? 'has-error' : ''}">
          ${errors.active ? html`<p class="field-error" id="e-active">${errors.active}</p>` : ''}
          <input id="f-active" name="active" type="checkbox" value="1" ${v.active ? raw('checked') : ''}>
          <label for="f-active">Active (can sign in)</label>
        </div>
        <div class="form-actions"><button type="submit">${isNew ? 'Add person' : 'Save changes'}</button> <a href="/people">Cancel</a></div>
      </form>`,
  });
}

// ------------------------------------------------------------------ locations
export function locationsPage(ctx, { locations, error = '' }) {
  return layout(ctx, {
    title: 'Locations',
    body: html`
      <div class="page-head"><h1>Locations</h1><a class="button" href="/locations/new">Add location</a></div>
      ${notice(ctx.notice)}
      ${errorBox(error)}
      <p class="hint">A location can be deactivated only when it is empty.</p>
      <div class="table-wrap">
      <table>
        <thead><tr><th scope="col">Name</th><th scope="col">Code</th><th scope="col" class="num">Units on hand</th><th scope="col">Status</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead>
        <tbody>${locations.map((l) => html`<tr data-location="${l.code}">
          <th scope="row"><a href="/l/${encodeURIComponent(l.code)}">${l.name}</a></th><td>${l.code}</td><td class="num">${l.units_on_hand}</td>
          <td>${l.active ? 'Active' : html`<span class="badge archived">Inactive</span>`}</td>
          <td class="row-actions">
            <a href="/locations/${l.id}/edit">Edit<span class="visually-hidden"> ${l.name}</span></a>
            <form method="post" action="/locations/${l.id}/${l.active ? 'deactivate' : 'activate'}" class="inline">
              <button type="submit" class="secondary">${l.active ? 'Deactivate' : 'Reactivate'}<span class="visually-hidden"> ${l.name}</span></button>
            </form>
          </td>
        </tr>`)}</tbody>
      </table>
      </div>`,
  });
}

export function locationFormPage(ctx, { location = null, values = {}, errors = {} }) {
  const isNew = !location;
  const v = { name: values.name ?? location?.name ?? '', code: values.code ?? location?.code ?? '' };
  return layout(ctx, {
    title: isNew ? 'Add location' : `Edit ${location.name}`,
    body: html`
      <p class="crumbs"><a href="/locations">Locations</a></p>
      <h1>${isNew ? 'Add location' : `Edit ${location.name}`}</h1>
      ${formErrorSummary(errors)}
      <form method="post" action="${isNew ? '/locations/new' : `/locations/${location.id}/edit`}" class="stack" novalidate>
        ${field({ name: 'name', label: 'Name', value: v.name, errors, required: true, hint: 'Such as Store room or Van 1. Must be unique.' })}
        ${field({ name: 'code', label: 'Code', value: v.code, errors, required: true, hint: 'Short and unique, used on location labels, such as VAN1.', attrs: 'autocapitalize="characters" autocomplete="off"' })}
        <div class="form-actions"><button type="submit">${isNew ? 'Add location' : 'Save changes'}</button> <a href="/locations">Cancel</a></div>
      </form>`,
  });
}

// ------------------------------------------------------------------ suppliers
export function suppliersPage(ctx, { suppliers }) {
  return layout(ctx, {
    title: 'Suppliers',
    body: html`
      <div class="page-head"><h1>Suppliers</h1><a class="button" href="/suppliers/new">Add supplier</a></div>
      ${notice(ctx.notice)}
      <div class="table-wrap">
      <table>
        <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col" class="num">Lead time</th><th scope="col" class="num">Items</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead>
        <tbody>${suppliers.map((s) => html`<tr>
          <th scope="row"><a href="/?supplier=${s.id}">${s.name}</a></th><td>${s.email}</td><td class="num">${s.lead_time_days} ${s.lead_time_days === 1 ? 'day' : 'days'}</td>
          <td class="num">${s.item_count}</td>
          <td><a href="/suppliers/${s.id}/edit">Edit<span class="visually-hidden"> ${s.name}</span></a></td>
        </tr>`)}</tbody>
      </table>
      </div>`,
  });
}

export function supplierFormPage(ctx, { supplier = null, values = {}, errors = {} }) {
  const isNew = !supplier;
  const v = {
    name: values.name ?? supplier?.name ?? '',
    email: values.email ?? supplier?.email ?? '',
    lead_time_days: values.lead_time_days ?? supplier?.lead_time_days ?? '',
  };
  return layout(ctx, {
    title: isNew ? 'Add supplier' : `Edit ${supplier.name}`,
    body: html`
      <p class="crumbs"><a href="/suppliers">Suppliers</a></p>
      <h1>${isNew ? 'Add supplier' : `Edit ${supplier.name}`}</h1>
      ${formErrorSummary(errors)}
      <form method="post" action="${isNew ? '/suppliers/new' : `/suppliers/${supplier.id}/edit`}" class="stack" novalidate>
        ${field({ name: 'name', label: 'Name', value: v.name, errors, required: true })}
        ${field({ name: 'email', label: 'Email', value: v.email, errors, required: true, type: 'email', hint: 'Purchase orders are emailed here.' })}
        ${field({ name: 'lead_time_days', label: 'Lead time (days)', value: v.lead_time_days, errors, required: true, type: 'number', hint: 'Days from sending an order to delivery.', attrs: 'min="0" max="365" step="1" inputmode="numeric"' })}
        <div class="form-actions"><button type="submit">${isNew ? 'Add supplier' : 'Save changes'}</button> <a href="/suppliers">Cancel</a></div>
      </form>`,
  });
}

// ------------------------------------------------------------------ recording stock (section 6)
const ADJUST_REASONS = ['Damaged', 'Lost', 'Found', 'Correction', 'Opening balance'];

function stepper({ id, name = 'quantity', value = '1', label, hint = '', error = '', min = '1' }) {
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ');
  return html`<div class="field ${error ? 'has-error' : ''}">
    <label for="${id}">${label}</label>
    ${hint ? html`<p class="hint" id="${id}-hint">${hint}</p>` : ''}
    ${error ? html`<p class="field-error" id="${id}-error">${error}</p>` : ''}
    <div class="stepper">
      <button type="button" class="secondary step" data-step="-1" data-target="${id}" hidden>−<span class="visually-hidden"> one less</span></button>
      <input id="${id}" name="${name}" type="number" min="${min}" step="1" value="${value}" inputmode="numeric" required
        ${describedBy ? raw(`aria-describedby="${describedBy}"`) : ''} ${error ? raw('aria-invalid="true"') : ''}>
      <button type="button" class="secondary step" data-step="1" data-target="${id}" hidden>+<span class="visually-hidden"> one more</span></button>
    </div>
  </div>`;
}

function selectBox({ id, name, label, options, value, error = '', blank = null, hint = '' }) {
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ');
  return html`<div class="field ${error ? 'has-error' : ''}">
    <label for="${id}">${label}</label>
    ${hint ? html`<p class="hint" id="${id}-hint">${hint}</p>` : ''}
    ${error ? html`<p class="field-error" id="${id}-error">${error}</p>` : ''}
    <select id="${id}" name="${name}" required ${describedBy ? raw(`aria-describedby="${describedBy}"`) : ''} ${error ? raw('aria-invalid="true"') : ''}>
      ${blank !== null ? html`<option value="">${blank}</option>` : ''}
      ${options.map((o) => html`<option value="${o.value}" ${String(o.value) === String(value ?? '') ? raw('selected') : ''}>${o.label}</option>`)}
    </select>
  </div>`;
}

function formError(f) {
  return f && f.error ? html`<p class="error" role="alert">${f.error}</p>` : '';
}

function recordStockSection(ctx, data, forms) {
  const { item } = data;
  const admin = ctx.viewer.role === 'admin';
  const enc = encodeURIComponent(item.sku);
  const active = data.locations.filter((l) => l.active);
  const locOptions = active.map((l) => ({ value: l.id, label: `${l.name} (${l.quantity} on hand)` }));
  const use = forms.use || {}; const mv = forms.move || {}; const adj = forms.adjust || {};
  const uv = use.values || {}; const ue = use.errors || {};
  const mvv = mv.values || {}; const mve = mv.errors || {};
  const av = adj.values || {}; const ae = adj.errors || {};
  const units = plural(item.unit, 2);
  return html`
  <section class="record" aria-labelledby="record-stock">
    <h2 id="record-stock">Record stock</h2>
    <div class="record-forms">
      <form id="use" class="card" method="post" action="/i/${enc}/use#use" data-once>
        <h3>Use</h3>
        ${formError(use)}
        ${selectBox({ id: 'use-location', name: 'location_id', label: 'Location', options: locOptions, value: uv.location_id ?? data.defaultLocationId, error: ue.location_id })}
        ${stepper({ id: 'use-quantity', label: `Quantity (${units})`, value: uv.quantity ?? '1', error: ue.quantity })}
        <button type="submit">Use</button>
      </form>
      <form id="move" class="card" method="post" action="/i/${enc}/move#move" data-once>
        <h3>Move</h3>
        ${formError(mv)}
        ${selectBox({ id: 'move-from', name: 'from_location_id', label: 'From', options: locOptions, value: mvv.from_location_id ?? data.defaultLocationId, error: mve.from_location_id })}
        ${selectBox({ id: 'move-to', name: 'to_location_id', label: 'To', options: locOptions, value: mvv.to_location_id ?? '', error: mve.to_location_id, blank: 'Choose a location' })}
        ${stepper({ id: 'move-quantity', label: `Quantity (${units})`, value: mvv.quantity ?? '1', error: mve.quantity })}
        <button type="submit">Move</button>
      </form>
      ${admin ? html`
      <form id="adjust" class="card" method="post" action="/i/${enc}/adjust#adjust" data-once>
        <h3>Adjust</h3>
        ${formError(adj)}
        ${selectBox({ id: 'adjust-location', name: 'location_id', label: 'Location', options: locOptions, value: av.location_id ?? data.defaultLocationId, error: ae.location_id })}
        <div class="field ${ae.quantity ? 'has-error' : ''}">
          <label for="adjust-quantity">Change (${units})</label>
          <p class="hint" id="adjust-quantity-hint">Negative removes stock, such as -2; positive adds it.</p>
          ${ae.quantity ? html`<p class="field-error" id="adjust-quantity-error">${ae.quantity}</p>` : ''}
          <input id="adjust-quantity" name="quantity" type="number" step="1" value="${av.quantity ?? ''}" required
            aria-describedby="adjust-quantity-hint${ae.quantity ? ' adjust-quantity-error' : ''}" ${ae.quantity ? raw('aria-invalid="true"') : ''}>
        </div>
        ${selectBox({ id: 'adjust-reason', name: 'reason', label: 'Reason', options: ADJUST_REASONS.map((r) => ({ value: r, label: r })), value: av.reason ?? '', error: ae.reason, blank: 'Choose a reason' })}
        <button type="submit">Adjust</button>
      </form>` : ''}
    </div>
    <p class="hint">Movements are permanent. ${admin ? 'Correct a mistake with an adjustment and a reason.' : 'To correct a mistake, ask an admin to record an adjustment.'}</p>
  </section>`;
}

// ------------------------------------------------------------------ location page (screen 3)
export function locationPage(ctx, data, { forms = {}, recorded = '' } = {}) {
  const { location: loc, inStock, outOfStock, items, locations } = data;
  const admin = ctx.viewer.role === 'admin';
  const enc = encodeURIComponent(loc.code);
  const use = forms.use || {}; const mv = forms.move || {}; const adj = forms.adjust || {};
  const uv = use.values || {}; const ue = use.errors || {};
  const mvv = mv.values || {}; const mve = mv.errors || {};
  const av = adj.values || {}; const ae = adj.errors || {};
  const itemOptions = items.map((i) => ({ value: i.id, label: `${i.name} (${i.here} here)` }));
  const locOptions = locations.map((l) => ({ value: l.id, label: l.name }));
  const itemLink = (i) => html`<a href="/i/${encodeURIComponent(i.sku)}?location=${enc}">${i.name}</a>`;
  return layout(ctx, {
    title: loc.name,
    body: html`
      <p class="crumbs"><a href="/">Items</a> › ${admin ? html`<a href="/locations">Locations</a> › ` : ''}${loc.code}</p>
      <div class="page-head">
        <h1>${loc.name} <span class="code">${loc.code}</span></h1>
        <div class="actions">
          <a class="button secondary-link" href="/scan">Scan</a>
          ${loc.active ? html`<a class="button secondary-link" href="/counts?location=${enc}">Count this location</a>` : ''}
        </div>
      </div>
      ${notice(recorded)}
      ${loc.active ? '' : html`<p class="error" role="alert">${loc.name} is inactive; stock cannot be recorded here.</p>`}
      <h2 id="here">Items here</h2>
      ${inStock.length === 0 ? html`<p>Nothing is on hand at ${loc.name}.</p>` : html`
      <div class="table-wrap">
      <table aria-labelledby="here" class="location-items">
        <thead><tr><th scope="col">Item</th><th scope="col">SKU</th><th scope="col" class="num">On hand here</th><th scope="col"><span class="visually-hidden">Use one</span></th></tr></thead>
        <tbody>
          ${inStock.map((i) => html`<tr data-sku="${i.sku}">
            <th scope="row">${itemLink(i)}${i.low ? html` <span class="badge low">Low</span>` : ''}</th>
            <td>${i.sku}</td>
            <td class="num" data-quantity="${i.quantity}">${qtyUnit(i.quantity, i.unit)}</td>
            <td>${loc.active ? html`<form method="post" action="/l/${enc}/use" class="inline" data-once>
              <input type="hidden" name="item_id" value="${i.id}">
              <input type="hidden" name="quantity" value="1">
              <button type="submit">Use 1<span class="visually-hidden"> ${i.unit} of ${i.name}</span></button>
            </form>` : ''}</td>
          </tr>`)}
        </tbody>
      </table>
      </div>`}
      ${outOfStock.length ? html`
      <h2 id="none-left">None left here</h2>
      <table aria-labelledby="none-left">
        <thead><tr><th scope="col">Item</th><th scope="col">SKU</th><th scope="col" class="num">On hand here</th></tr></thead>
        <tbody>${outOfStock.map((i) => html`<tr data-sku="${i.sku}"><th scope="row">${itemLink(i)}${i.low ? html` <span class="badge low">Low</span>` : ''}</th><td>${i.sku}</td><td class="num" data-quantity="${i.quantity}">${qtyUnit(i.quantity, i.unit)}</td></tr>`)}</tbody>
      </table>` : ''}
      ${loc.active ? html`
      <section class="record" aria-labelledby="record-stock">
        <h2 id="record-stock">Record stock at ${loc.name}</h2>
        <div class="record-forms">
          <form id="use" class="card" method="post" action="/l/${enc}/use#use" data-once>
            <h3>Use</h3>
            ${formError(use)}
            ${selectBox({ id: 'use-item', name: 'item_id', label: 'Item', options: itemOptions, value: uv.item_id ?? '', error: ue.item_id, blank: 'Choose an item' })}
            ${stepper({ id: 'use-quantity', label: 'Quantity', value: uv.quantity ?? '1', error: ue.quantity })}
            <button type="submit">Use</button>
          </form>
          <form id="move" class="card" method="post" action="/l/${enc}/move#move" data-once>
            <h3>Move</h3>
            ${formError(mv)}
            ${selectBox({ id: 'move-item', name: 'item_id', label: 'Item', options: itemOptions, value: mvv.item_id ?? '', error: mve.item_id, blank: 'Choose an item' })}
            ${selectBox({ id: 'move-from', name: 'from_location_id', label: 'From', options: locOptions, value: mvv.from_location_id ?? loc.id, error: mve.from_location_id })}
            ${selectBox({ id: 'move-to', name: 'to_location_id', label: 'To', options: locOptions, value: mvv.to_location_id ?? '', error: mve.to_location_id, blank: 'Choose a location' })}
            ${stepper({ id: 'move-quantity', label: 'Quantity', value: mvv.quantity ?? '1', error: mve.quantity })}
            <button type="submit">Move</button>
          </form>
          ${admin ? html`
          <form id="adjust" class="card" method="post" action="/l/${enc}/adjust#adjust" data-once>
            <h3>Adjust</h3>
            ${formError(adj)}
            ${selectBox({ id: 'adjust-item', name: 'item_id', label: 'Item', options: itemOptions, value: av.item_id ?? '', error: ae.item_id, blank: 'Choose an item' })}
            <div class="field ${ae.quantity ? 'has-error' : ''}">
              <label for="adjust-quantity">Change</label>
              <p class="hint" id="adjust-quantity-hint">Negative removes stock, such as -2; positive adds it.</p>
              ${ae.quantity ? html`<p class="field-error" id="adjust-quantity-error">${ae.quantity}</p>` : ''}
              <input id="adjust-quantity" name="quantity" type="number" step="1" value="${av.quantity ?? ''}" required
                aria-describedby="adjust-quantity-hint${ae.quantity ? ' adjust-quantity-error' : ''}" ${ae.quantity ? raw('aria-invalid="true"') : ''}>
            </div>
            ${selectBox({ id: 'adjust-reason', name: 'reason', label: 'Reason', options: ADJUST_REASONS.map((r) => ({ value: r, label: r })), value: av.reason ?? '', error: ae.reason, blank: 'Choose a reason' })}
            <button type="submit">Adjust</button>
          </form>` : ''}
        </div>
        <p class="hint">Movements are permanent. ${admin ? 'Correct a mistake with an adjustment and a reason.' : 'To correct a mistake, ask an admin to record an adjustment.'}</p>
      </section>` : ''}`,
  });
}

// ------------------------------------------------------------------ scan (screen 4)
export function scanPage(ctx, { code = '', result = null, error = '' } = {}) {
  const admin = ctx.viewer.role === 'admin';
  return layout(ctx, {
    title: 'Scan',
    body: html`
      <h1>Scan</h1>
      <div class="scanner" data-scanner>
        <p class="hint" data-scan-status role="status" aria-live="polite">Point the camera at a QR label or a product barcode (UPC, EAN or Code 128).</p>
        <video data-scan-video playsinline muted hidden aria-label="Camera preview"></video>
        <p class="scan-buttons">
          <button type="button" data-scan-start hidden>Open camera</button>
          <button type="button" class="secondary" data-scan-stop hidden>Stop camera</button>
        </p>
        <noscript><p>The camera needs JavaScript. Type the code below instead.</p></noscript>
      </div>
      <form method="get" action="/scan" class="stack scan-form" role="search" aria-label="Find by code" data-scan-form>
        <div class="field ${error ? 'has-error' : ''}">
          <label for="code">Barcode, SKU or location code</label>
          <p class="hint" id="code-hint">Type it, or use a keyboard-style barcode scanner (it presses Enter for you).</p>
          ${error ? html`<p class="field-error" id="code-error">${error}</p>` : ''}
          <input id="code" name="code" type="text" value="${code}" autocomplete="off" autocapitalize="characters" spellcheck="false" autofocus
            aria-describedby="code-hint${error ? ' code-error' : ''}" ${error ? raw('aria-invalid="true"') : ''}>
        </div>
        <div class="form-actions"><button type="submit">Open</button></div>
      </form>
      ${result && result.kind === 'none' ? html`
        <div class="error" role="alert" data-scan-miss>
          ${admin
            ? html`<p>No item has this barcode, and no item SKU or location code matches <strong>${result.code}</strong>.</p>
                   <p><a class="button" href="/items/new?barcode=${encodeURIComponent(result.code)}">Create item with this barcode</a></p>`
            : html`<p>No item has this barcode.</p><p>Nothing matches <strong>${result.code}</strong>. Ask an admin to add it.</p>`}
        </div>` : ''}`,
  });
}

// ------------------------------------------------------------------ labels (section 12)
export function labelsPage(ctx, { items, locations }) {
  return layout(ctx, {
    title: 'Labels',
    body: html`
      <h1>Labels</h1>
      <p>Labels print on US Letter sheets of 30 (3 across, 10 down), the common 1 × 2⅝ inch address label size (such as Avery 5160).
        Item labels show the name, SKU and a QR code for the item page; location labels show the name and a QR code for the location page.
        Any phone camera opens the link; the person must be signed in.</p>
      <form method="get" action="/labels/sheet" class="labels-form">
        <h2 id="item-labels">Item labels</h2>
        <div class="table-wrap">
        <table aria-labelledby="item-labels">
          <thead><tr><th scope="col">Print</th><th scope="col">Item</th><th scope="col">SKU</th><th scope="col" class="num">Copies</th></tr></thead>
          <tbody>${items.map((i) => html`<tr>
            <td><input type="checkbox" id="item-${i.sku}" name="item" value="${i.sku}" checked></td>
            <td><label for="item-${i.sku}">${i.name}</label></td>
            <td>${i.sku}</td>
            <td class="num"><label class="visually-hidden" for="copies-${i.sku}">Copies of the ${i.name} label</label>
              <input id="copies-${i.sku}" name="copies.${i.sku}" type="number" min="1" max="300" step="1" value="1" class="narrow" inputmode="numeric"></td>
          </tr>`)}</tbody>
        </table>
        </div>
        <h2 id="location-labels">Location labels</h2>
        <div class="table-wrap">
        <table aria-labelledby="location-labels">
          <thead><tr><th scope="col">Print</th><th scope="col">Location</th><th scope="col">Code</th><th scope="col" class="num">Copies</th></tr></thead>
          <tbody>${locations.map((l) => html`<tr>
            <td><input type="checkbox" id="loc-${l.code}" name="location" value="${l.code}" checked></td>
            <td><label for="loc-${l.code}">${l.name}</label></td>
            <td>${l.code}</td>
            <td class="num"><label class="visually-hidden" for="lcopies-${l.code}">Copies of the ${l.name} label</label>
              <input id="lcopies-${l.code}" name="copies.loc.${l.code}" type="number" min="1" max="300" step="1" value="1" class="narrow" inputmode="numeric"></td>
          </tr>`)}</tbody>
        </table>
        </div>
        <div class="field">
          <label for="skip">Labels already used on the first sheet</label>
          <p class="hint" id="skip-hint">To reuse a partly used sheet, enter how many labels are gone; printing starts after them (left to right, top to bottom).</p>
          <input id="skip" name="skip" type="number" min="0" max="29" step="1" value="0" class="narrow" inputmode="numeric" aria-describedby="skip-hint">
        </div>
        <div class="form-actions"><button type="submit">Make label sheet</button></div>
      </form>`,
  });
}

const PER_SHEET = 30;

export function labelSheetPage(ctx, { labels, skip = 0, backQuery = '' }) {
  const slots = [...new Array(skip).fill(null), ...labels];
  const sheets = [];
  for (let i = 0; i < slots.length; i += PER_SHEET) sheets.push(slots.slice(i, i + PER_SHEET));
  if (sheets.length === 0) sheets.push([]);
  const labelHtml = (l) => {
    if (!l) return html`<div class="label blank" aria-hidden="true"></div>`;
    if (l.kind === 'item') {
      return html`<div class="label item-label" data-label="item" data-url="${l.url}">
        ${raw(qrSvg(l.url, { title: `QR code for ${l.name}: ${l.url}` }))}
        <div class="label-text"><span class="label-name">${l.name}</span><span class="label-sku">${l.sku}</span></div>
      </div>`;
    }
    return html`<div class="label loc-label" data-label="location" data-url="${l.url}">
      ${raw(qrSvg(l.url, { title: `QR code for ${l.name}: ${l.url}` }))}
      <div class="label-text"><span class="label-name">${l.name}</span><span class="label-sku">${l.code}</span></div>
    </div>`;
  };
  return layout(ctx, {
    title: 'Label sheet',
    body: html`
      <style>@page { size: 8.5in 11in; margin: 0; }</style>
      <div class="no-print sheet-tools">
        <p class="crumbs"><a href="/labels${backQuery}">Labels</a> › Sheet</p>
        <h1>Label sheet</h1>
        <p>${labels.length} ${labels.length === 1 ? 'label' : 'labels'} on ${sheets.length} US Letter ${sheets.length === 1 ? 'sheet' : 'sheets'} of 30 (3 across, 10 down, 1 × 2⅝ inch).
          Print at 100% scale (“Actual size”), with margins set to none and headers and footers off.</p>
        ${labels.length === 0 ? html`<p class="error" role="alert">No labels selected. Go back and tick at least one item or location.</p>` : ''}
        <p><button type="button" data-print>Print</button> <a href="/labels${backQuery}">Change the selection</a></p>
      </div>
      <div class="sheets">
        ${sheets.map((sheet, n) => html`<section class="sheet" aria-label="Sheet ${n + 1} of ${sheets.length}">
          ${[...sheet, ...new Array(PER_SHEET - sheet.length).fill(null)].map(labelHtml)}
        </section>`)}
      </div>`,
  });
}

// ------------------------------------------------------------------ outbox (section 10)
const KIND_LABELS = { low_stock: 'Low stock', po_sent: 'Purchase order', po_cancelled: 'Purchase order cancelled', po_overdue: 'Overdue purchase order', count_submitted: 'Count submitted' };
const NOTIFICATION_STATUS = { queued: 'Queued', sent: 'Sent', failed: 'Failed', logged: 'Logged (not sent)' };

export function outboxPage(ctx, { notifications, provider, counts }) {
  return layout(ctx, {
    title: 'Outbox',
    body: html`
      <h1>Outbox</h1>
      <p>${provider
        ? html`Emails are sent through <strong>${provider}</strong>. Every email is written here first; a failed email never blocks the action that caused it.`
        : html`No email provider is configured, so emails are written here and logged, <strong>not sent</strong>.`}</p>
      <p class="count" role="status">${notifications.length} ${notifications.length === 1 ? 'email' : 'emails'}${Object.keys(counts).length
        ? ` (${Object.entries(counts).map(([k, n]) => `${n} ${NOTIFICATION_STATUS[k].toLowerCase()}`).join(', ')})` : ''}, newest first.</p>
      <div class="table-wrap">
      <table class="outbox">
        <thead><tr><th scope="col">Written</th><th scope="col">Kind</th><th scope="col">To</th><th scope="col">Subject</th><th scope="col">Status</th></tr></thead>
        <tbody>
          ${notifications.length === 0 ? html`<tr><td colspan="5">The outbox is empty.</td></tr>` : ''}
          ${notifications.map((n) => html`<tr data-kind="${n.kind}" data-status="${n.status}">
            <td class="when">${formatShortDateTime(n.queued_at)}</td>
            <td>${KIND_LABELS[n.kind] || n.kind}</td>
            <td>${n.to_email}</td>
            <td><a href="/outbox/${n.id}">${n.subject}</a></td>
            <td>${NOTIFICATION_STATUS[n.status] || n.status}${n.error ? html`<br><span class="field-error">${n.error}</span>` : ''}</td>
          </tr>`)}
        </tbody>
      </table>
      </div>
      <p class="hint">Times in ${appTimeZone()}.</p>`,
  });
}

export function outboxEmailPage(ctx, { n }) {
  return layout(ctx, {
    title: n.subject,
    body: html`
      <p class="crumbs"><a href="/outbox">Outbox</a></p>
      <h1>${n.subject}</h1>
      <dl class="details">
        <dt>To</dt><dd>${n.to_email}</dd>
        <dt>Kind</dt><dd>${KIND_LABELS[n.kind] || n.kind}</dd>
        <dt>Written</dt><dd>${formatDateTime(n.queued_at)}</dd>
        <dt>Status</dt><dd>${NOTIFICATION_STATUS[n.status] || n.status}</dd>
        ${n.error ? html`<dt>Error</dt><dd class="field-error">${n.error}</dd>` : ''}
      </dl>
      <h2 id="body">Message</h2>
      <pre class="email-body">${n.body}</pre>`,
  });
}

// ------------------------------------------------------------------ purchase orders (section 7, screen 5)
function poStatusBadge(po) {
  return html`<span class="badge status-${po.status}">${STATUS_LABELS[po.status]}</span>${po.closed_short ? html` <span class="badge archived">Closed short</span>` : ''}${po.overdue ? html` <span class="badge low">Overdue</span>` : ''}`;
}

const PO_FILTERS = [
  { value: '', label: 'All' }, { value: 'open', label: 'Open (draft, sent, partially received)' },
  { value: 'draft', label: 'Draft' }, { value: 'sent', label: 'Sent' }, { value: 'partially_received', label: 'Partially received' },
  { value: 'received', label: 'Received' }, { value: 'cancelled', label: 'Cancelled' },
];

export function purchaseOrdersPage(ctx, { pos, status = '', message = '' }) {
  const admin = ctx.viewer.role === 'admin';
  return layout(ctx, {
    title: 'Purchase orders',
    body: html`
      <div class="page-head">
        <h1>${admin ? 'Purchase orders' : 'Purchase orders to receive'}</h1>
        ${admin ? html`<div class="actions"><a class="button" href="/reorder">Reorder suggestions</a> <a class="button secondary-link" href="/purchase-orders/new">New purchase order</a></div>` : ''}
      </div>
      ${notice(message)}
      ${admin ? html`
      <form method="get" action="/purchase-orders" class="filters" aria-label="Filter purchase orders">
        <div class="field">
          <label for="status">Status</label>
          <select id="status" name="status">${PO_FILTERS.map((f) => html`<option value="${f.value}" ${f.value === status ? raw('selected') : ''}>${f.label}</option>`)}</select>
        </div>
        <div class="field actions"><button type="submit">Filter</button></div>
      </form>` : html`<p>Orders that have been sent to a supplier and are waiting for delivery. Open one to receive what arrived.</p>`}
      <p class="count" role="status">${pos.length} ${pos.length === 1 ? 'purchase order' : 'purchase orders'}</p>
      <div class="table-wrap">
      <table class="pos">
        <thead><tr>
          <th scope="col">Number</th><th scope="col">Supplier</th><th scope="col">Status</th>
          <th scope="col">Expected</th><th scope="col">Created by</th><th scope="col" class="num">Lines</th><th scope="col" class="num">Outstanding</th>
          ${admin ? html`<th scope="col" class="num">Total</th>` : ''}
        </tr></thead>
        <tbody>
          ${pos.length === 0 ? html`<tr><td colspan="${admin ? 8 : 7}">${admin ? 'No purchase orders match.' : 'No orders are waiting for delivery.'}</td></tr>` : ''}
          ${pos.map((po) => html`<tr data-po="${po.number}" data-status="${po.status}">
            <th scope="row"><a href="/purchase-orders/${encodeURIComponent(po.number)}">${po.number}</a></th>
            <td>${po.supplier_name}</td>
            <td>${poStatusBadge(po)}</td>
            <td>${po.expected_date ? formatDate(po.expected_date) : '—'}</td>
            <td>${po.created_by_name || '—'}</td>
            <td class="num">${po.lines.length}</td>
            <td class="num">${po.status === 'cancelled' || po.closed_short ? '—' : po.outstanding}</td>
            ${admin ? html`<td class="num">${formatMoney(po.total_cents)}</td>` : ''}
          </tr>`)}
        </tbody>
      </table>
      </div>`,
  });
}

export function newPurchaseOrderPage(ctx, { suppliers, values = {}, errors = {} }) {
  return layout(ctx, {
    title: 'New purchase order',
    body: html`
      <p class="crumbs"><a href="/purchase-orders">Purchase orders</a></p>
      <h1>New purchase order</h1>
      <p>This makes a blank draft. You add items to it next. To order everything that is running low, use <a href="/reorder">Reorder suggestions</a>.</p>
      ${formErrorSummary(errors)}
      <form method="post" action="/purchase-orders/new" class="stack" novalidate>
        ${selectField({ name: 'supplier_id', label: 'Supplier', options: suppliers.map((s) => ({ value: s.id, label: s.name })), value: values.supplier_id ?? '', errors, required: true, blank: 'Choose a supplier' })}
        <div class="field ${errors.notes ? 'has-error' : ''}">
          <label for="f-notes">Notes <span class="optional">(optional)</span></label>
          <p class="hint" id="h-notes">Included in the email to the supplier.</p>
          ${errors.notes ? html`<p class="field-error" id="e-notes">${errors.notes}</p>` : ''}
          <textarea id="f-notes" name="notes" rows="3" aria-describedby="h-notes">${values.notes ?? ''}</textarea>
        </div>
        <div class="form-actions"><button type="submit">Create draft</button> <a href="/purchase-orders">Cancel</a></div>
      </form>`,
  });
}

const PO_NOTICES = {
  created: (po) => `Draft ${po.number} created for ${po.supplier_name}.`,
  lines_saved: () => 'Lines saved.',
  line_added: () => 'Line added.',
  line_removed: () => 'Line removed.',
  sent: (po) => `${po.number} sent: the email to ${po.supplier_email || po.supplier_name} is in the outbox. Expected ${formatDate(po.expected_date)}.`,
  closed: (po) => `${po.number} closed short: the outstanding quantities are cancelled and no longer on order.`,
  cancelled: (po) => `${po.number} cancelled.${po.sent_at ? ' The supplier has been emailed (see the outbox).' : ''}`,
};

export function purchaseOrderPage(ctx, data, { noticeCode = '', received = '', error = '', forms = {} } = {}) {
  const { po, receipts } = data;
  const admin = ctx.viewer.role === 'admin';
  const enc = encodeURIComponent(po.number);
  const open = po.status === 'sent' || po.status === 'partially_received';
  const draft = po.status === 'draft';
  const nothingReceived = po.lines.every((l) => l.qty_received === 0);
  const lf = forms.lines || {}; const lv = lf.values || {}; const le = lf.errors || {};
  const af = forms.add || {}; const av = af.values || {}; const ae = af.errors || {};
  const sf = forms.send || {}; const se = sf.errors || {};
  const rf = forms.receive || {}; const rv = rf.values || {}; const re = rf.errors || {};
  const cf = forms.cancel || {};
  const noticeText = PO_NOTICES[noticeCode] ? PO_NOTICES[noticeCode](po) : '';
  const cancellable = admin && (draft || (po.status === 'sent' && nothingReceived) || po.status === 'partially_received');
  const shown = { lines: draft && admin, add: draft && admin, send: draft && admin, receive: open, cancel: cancellable };
  // A refusal for a form that is no longer on the page (the order changed meanwhile) is shown at the top.
  const orphan = Object.entries(forms).filter(([k, f]) => !shown[k] && f && f.error).map(([, f]) => f.error).join(' ');
  error = error || orphan;
  return layout(ctx, {
    title: po.number,
    body: html`
      <p class="crumbs"><a href="/purchase-orders">Purchase orders</a> › ${po.number}</p>
      <div class="page-head">
        <h1>${po.number} <span class="code">${po.supplier_name}</span></h1>
        <p>${poStatusBadge(po)}</p>
      </div>
      ${notice(noticeText)}
      ${notice(received)}
      ${errorBox(error)}
      <dl class="details">
        <dt>Supplier</dt><dd>${po.supplier_name}${admin && po.supplier_email ? html` (${po.supplier_email}, lead time ${po.lead_time_days} ${po.lead_time_days === 1 ? 'day' : 'days'})` : ''}</dd>
        <dt>Status</dt><dd>${STATUS_LABELS[po.status]}${po.closed_short ? ' (closed short: outstanding quantities cancelled)' : ''}</dd>
        <dt>Created by</dt><dd>${po.created_by_name || '—'}</dd>
        <dt>Sent</dt><dd>${po.sent_at ? formatDateTime(po.sent_at) : 'Not sent'}</dd>
        <dt>Expected</dt><dd>${po.expected_date ? formatDate(po.expected_date) : (draft ? 'Set when sent' : '—')}${po.overdue ? html` <span class="badge low">Overdue</span>` : ''}</dd>
        ${admin && data.reminder ? html`<dt>Overdue reminder</dt><dd>Sent ${formatDateTime(data.reminder.at)} to ${data.reminder.recipients.join(', ')}</dd>` : ''}
        ${po.notes && admin ? html`<dt>Notes</dt><dd>${po.notes}</dd>` : ''}
        ${admin ? html`<dt>Total</dt><dd><strong data-po-total="${po.total_cents}">${formatMoney(po.total_cents)}</strong></dd>` : ''}
      </dl>

      ${draft && admin ? draftEditor(po, data, { lv, le, lf, av, ae, af }) : html`
      <h2 id="lines">Lines</h2>
      <div class="table-wrap">
      <table aria-labelledby="lines" class="po-lines">
        <thead><tr>
          <th scope="col">Item</th><th scope="col">SKU</th><th scope="col" class="num">Ordered</th><th scope="col" class="num">Received</th><th scope="col" class="num">${po.closed_short ? 'Cancelled' : 'Outstanding'}</th>
          ${admin ? html`<th scope="col" class="num">Unit cost</th><th scope="col" class="num">Line total</th>` : ''}
        </tr></thead>
        <tbody>${po.lines.map((l) => html`<tr data-sku="${l.sku}">
          <th scope="row"><a href="/i/${encodeURIComponent(l.sku)}">${l.item_name}</a></th><td>${l.sku}</td>
          <td class="num">${qtyUnit(l.qty_ordered, l.unit)}</td><td class="num">${l.qty_received}</td><td class="num">${po.status === 'cancelled' ? '—' : l.outstanding}</td>
          ${admin ? html`<td class="num">${formatMoney(l.unit_cost_cents)}</td><td class="num">${formatMoney(l.line_total_cents)}</td>` : ''}
        </tr>`)}</tbody>
        ${admin ? html`<tfoot><tr><th scope="row" colspan="6">Total</th><td class="num">${formatMoney(po.total_cents)}</td></tr></tfoot>` : ''}
      </table>
      </div>`}

      ${draft && admin ? html`
      <section aria-labelledby="send-h" class="card po-action">
        <h2 id="send-h">Send to ${po.supplier_name}</h2>
        <p>Emails the order (lines, quantities, unit costs and total) to ${po.supplier_email}. After sending, the lines count as on order and can no longer be edited.</p>
        ${formError(sf)}
        <form method="post" action="/purchase-orders/${enc}/send" class="inline-form" data-once>
          <div class="field ${se.expected_date ? 'has-error' : ''}">
            <label for="send-expected">Expected delivery date</label>
            <p class="hint" id="send-expected-hint">Defaults to today plus the supplier's lead time (${po.lead_time_days} ${po.lead_time_days === 1 ? 'day' : 'days'}).</p>
            ${se.expected_date ? html`<p class="field-error" id="send-expected-error">${se.expected_date}</p>` : ''}
            <input id="send-expected" name="expected_date" type="date" value="${(sf.values && sf.values.expected_date) || data.defaultExpectedDate}" min="${data.today}" required
              aria-describedby="send-expected-hint${se.expected_date ? ' send-expected-error' : ''}">
          </div>
          <button type="submit" ${po.lines.length ? '' : raw('disabled')}>Send purchase order</button>
        </form>
      </section>` : ''}

      ${open ? html`
      <section aria-labelledby="receive-h" class="card po-action">
        <h2 id="receive-h">Receive a delivery</h2>
        <p>Enter what arrived on each line. You can receive part of an order now and the rest later.</p>
        ${formError(rf)}
        <form method="post" action="/purchase-orders/${enc}/receive#receive-h" data-once>
          ${selectBox({ id: 'receive-location', name: 'location_id', label: 'Receive into', options: data.locations.map((l) => ({ value: l.id, label: l.name })), value: rv.location_id ?? data.defaultLocationId, error: re.location_id })}
          <div class="table-wrap">
          <table class="receive-lines">
            <caption class="visually-hidden">Quantities received now</caption>
            <thead><tr><th scope="col">Item</th><th scope="col" class="num">Ordered</th><th scope="col" class="num">Received so far</th><th scope="col" class="num">Outstanding</th><th scope="col">Receiving now</th></tr></thead>
            <tbody>${po.lines.map((l) => {
              const err = re[`receive_${l.id}`];
              return html`<tr data-sku="${l.sku}">
                <th scope="row">${l.item_name}</th>
                <td class="num">${qtyUnit(l.qty_ordered, l.unit)}</td><td class="num">${l.qty_received}</td><td class="num">${l.outstanding}</td>
                <td class="${err ? 'has-error' : ''}">
                  <label class="visually-hidden" for="receive-${l.id}">Receiving now: ${l.item_name} (${plural(l.unit, 2)})</label>
                  ${err ? html`<p class="field-error" id="receive-${l.id}-error">${err}</p>` : ''}
                  <input id="receive-${l.id}" name="receive_${l.id}" type="number" min="0" step="1" value="${rv[`receive_${l.id}`] ?? '0'}" class="narrow" inputmode="numeric"
                    ${l.outstanding === 0 ? raw('readonly') : ''} ${err ? raw(`aria-invalid="true" aria-describedby="receive-${l.id}-error"`) : ''}>
                </td>
              </tr>`;
            })}</tbody>
          </table>
          </div>
          ${re.lines ? html`<p class="field-error">${re.lines}</p>` : ''}
          <p><button type="submit">Receive</button></p>
        </form>
        <p class="hint">More arrived than was ordered? Receive up to the outstanding quantity here, then ${admin ? 'record the extra units as an adjustment with the reason Found.' : 'ask an admin to record the extra units as an adjustment with the reason Found.'}</p>
      </section>` : ''}

      ${cancellable ? html`
      <section aria-labelledby="close-h" class="card po-action">
        <h2 id="close-h">${po.status === 'partially_received' ? 'Close short' : 'Cancel this order'}</h2>
        ${formError(cf)}
        ${po.status === 'partially_received' ? html`
          <p>Nothing more is coming? Closing short cancels the outstanding quantities (${po.outstanding} ${po.outstanding === 1 ? 'unit' : 'units'}), so they are no longer on order, and marks the order received.</p>
          <form method="post" action="/purchase-orders/${enc}/close-short" data-once>
            <button type="submit" class="secondary">Close short</button>
          </form>` : html`
          <p>${po.status === 'sent' ? `${po.supplier_name} will be emailed that the order is cancelled.` : 'The draft is kept, marked cancelled.'}</p>
          <form method="post" action="/purchase-orders/${enc}/cancel" data-once>
            <div class="field">
              <label for="cancel-reason">Reason <span class="optional">(optional${po.status === 'sent' ? ', included in the email' : ''})</span></label>
              <input id="cancel-reason" name="reason" type="text" maxlength="500">
            </div>
            <button type="submit" class="danger">Cancel ${po.number}</button>
          </form>`}
      </section>` : ''}

      ${receipts.length ? html`
      <h2 id="receipts">Receipts</h2>
      <div class="table-wrap">
      <table aria-labelledby="receipts">
        <thead><tr><th scope="col">When</th><th scope="col">Item</th><th scope="col" class="num">Quantity</th><th scope="col">Into</th><th scope="col">By</th></tr></thead>
        <tbody>${receipts.map((r) => html`<tr><td class="when">${formatShortDateTime(r.at)}</td><td>${r.item_name}</td><td class="num">${qtyUnit(r.quantity, r.unit)}</td><td>${r.location_name}</td><td>${r.person_name || '—'}</td></tr>`)}</tbody>
      </table>
      </div>` : ''}`,
  });
}

function draftEditor(po, data, { lv, le, lf, av, ae, af }) {
  const enc = encodeURIComponent(po.number);
  const onPo = new Set(po.lines.map((l) => l.item_id));
  const addable = data.items.filter((i) => !onPo.has(i.id));
  return html`
      <h2 id="lines">Lines</h2>
      ${formError(lf)}
      ${po.lines.length === 0 ? html`<p>No lines yet. Add an item below.</p>` : html`
      <form method="post" action="/purchase-orders/${enc}/lines#lines">
        <div class="table-wrap">
        <table aria-labelledby="lines" class="po-lines">
          <thead><tr><th scope="col">Item</th><th scope="col">SKU</th><th scope="col">Quantity</th><th scope="col">Unit cost ($)</th><th scope="col" class="num">Line total</th><th scope="col"><span class="visually-hidden">Remove</span></th></tr></thead>
          <tbody>${po.lines.map((l) => {
            const qe = le[`qty_${l.id}`]; const ce = le[`cost_${l.id}`];
            return html`<tr data-sku="${l.sku}">
              <th scope="row"><a href="/i/${encodeURIComponent(l.sku)}">${l.item_name}</a></th><td>${l.sku}</td>
              <td class="${qe ? 'has-error' : ''}"><label class="visually-hidden" for="qty-${l.id}">Quantity of ${l.item_name} (${plural(l.unit, 2)})</label>
                ${qe ? html`<p class="field-error" id="qty-${l.id}-error">${qe}</p>` : ''}
                <input id="qty-${l.id}" name="qty_${l.id}" type="number" min="1" step="1" value="${lv[`qty_${l.id}`] ?? l.qty_ordered}" class="narrow" inputmode="numeric" required ${qe ? raw(`aria-invalid="true" aria-describedby="qty-${l.id}-error"`) : ''}> ${plural(l.unit, l.qty_ordered)}</td>
              <td class="${ce ? 'has-error' : ''}"><label class="visually-hidden" for="cost-${l.id}">Unit cost of ${l.item_name} in dollars</label>
                ${ce ? html`<p class="field-error" id="cost-${l.id}-error">${ce}</p>` : ''}
                <input id="cost-${l.id}" name="cost_${l.id}" type="text" value="${lv[`cost_${l.id}`] ?? centsToInput(l.unit_cost_cents)}" class="narrow" inputmode="decimal" required ${ce ? raw(`aria-invalid="true" aria-describedby="cost-${l.id}-error"`) : ''}>
                ${l.item_unit_cost_cents !== l.unit_cost_cents ? html`<span class="hint">Item's current cost ${formatMoney(l.item_unit_cost_cents)}</span>` : ''}</td>
              <td class="num">${formatMoney(l.line_total_cents)}</td>
              <td><button type="submit" name="remove" value="${l.id}" class="secondary" formnovalidate>Remove<span class="visually-hidden"> ${l.item_name}</span></button></td>
            </tr>`;
          })}</tbody>
          <tfoot><tr><th scope="row" colspan="4">Total</th><td class="num">${formatMoney(po.total_cents)}</td><td></td></tr></tfoot>
        </table>
        </div>
        <div class="field">
          <label for="po-notes">Notes <span class="optional">(optional, included in the email)</span></label>
          <textarea id="po-notes" name="notes" rows="2">${lv.notes ?? po.notes ?? ''}</textarea>
        </div>
        <p><button type="submit" name="save" value="1">Save lines</button></p>
      </form>`}
      <section aria-labelledby="add-h" class="card po-action">
        <h3 id="add-h">Add an item</h3>
        ${formError(af)}
        ${addable.length === 0 ? html`<p>Every active item is already on this order.</p>` : html`
        <form method="post" action="/purchase-orders/${enc}/add-line#add-h" class="inline-form">
          ${selectBox({ id: 'add-item', name: 'item_id', label: 'Item', options: addable.map((i) => ({ value: i.id, label: `${i.name} (${i.sku})${i.supplier_id === po.supplier_id ? '' : ' (other supplier)'}` })), value: av.item_id ?? '', error: ae.item_id, blank: 'Choose an item' })}
          <div class="field ${ae.qty_ordered ? 'has-error' : ''}">
            <label for="add-qty">Quantity</label>
            <p class="hint" id="add-qty-hint">Leave blank for the item's reorder quantity.</p>
            ${ae.qty_ordered ? html`<p class="field-error" id="add-qty-error">${ae.qty_ordered}</p>` : ''}
            <input id="add-qty" name="qty_ordered" type="number" min="1" step="1" value="${av.qty_ordered ?? ''}" class="narrow" inputmode="numeric" aria-describedby="add-qty-hint${ae.qty_ordered ? ' add-qty-error' : ''}">
          </div>
          <div class="field ${ae.unit_cost ? 'has-error' : ''}">
            <label for="add-cost">Unit cost ($)</label>
            <p class="hint" id="add-cost-hint">Leave blank for the item's current unit cost.</p>
            ${ae.unit_cost ? html`<p class="field-error" id="add-cost-error">${ae.unit_cost}</p>` : ''}
            <input id="add-cost" name="unit_cost" type="text" value="${av.unit_cost ?? ''}" class="narrow" inputmode="decimal" aria-describedby="add-cost-hint${ae.unit_cost ? ' add-cost-error' : ''}">
          </div>
          <button type="submit">Add line</button>
        </form>`}
      </section>`;
}

// ------------------------------------------------------------------ reorder suggestions (R5)
export function reorderPage(ctx, { groups, error = '' }) {
  const grand = groups.reduce((a, g) => a + g.total_cents, 0);
  return layout(ctx, {
    title: 'Reorder suggestions',
    body: html`
      <p class="crumbs"><a href="/purchase-orders">Purchase orders</a> › Reorder suggestions</p>
      <h1>Reorder suggestions</h1>
      <p>An item is suggested when its total on hand plus what is already on order (sent and partially received orders) is at or below its reorder point.
        The suggested quantity is its reorder quantity at its current unit cost. Items that are low but have enough on order are not suggested.</p>
      ${errorBox(error)}
      ${groups.length === 0 ? html`<p class="notice" role="status">Nothing needs reordering.</p>` : html`
      <form method="post" action="/reorder">
        ${groups.map((g) => html`
        <h2 id="sup-${g.supplier_id}">${g.supplier_name}</h2>
        <div class="table-wrap">
        <table aria-labelledby="sup-${g.supplier_id}" class="suggestions" data-supplier="${g.supplier_name}">
          <thead><tr>
            <th scope="col">Order</th><th scope="col">Item</th><th scope="col">SKU</th><th scope="col" class="num">On hand</th><th scope="col" class="num">On order</th>
            <th scope="col" class="num">Reorder at</th><th scope="col" class="num">Suggested</th><th scope="col" class="num">Unit cost</th><th scope="col" class="num">Line total</th>
          </tr></thead>
          <tbody>${g.items.map((i) => html`<tr data-sku="${i.sku}">
            <td><input type="checkbox" id="sg-${i.item_id}" name="item" value="${i.item_id}" ${i.in_drafts.length ? '' : raw('checked')}></td>
            <th scope="row"><label for="sg-${i.item_id}">${i.name}</label>${i.in_drafts.length ? html` <span class="hint">(already on draft ${i.in_drafts.map((n, k) => html`${k ? ', ' : ''}<a href="/purchase-orders/${encodeURIComponent(n)}">${n}</a>`)})</span>` : ''}</th>
            <td>${i.sku}</td>
            <td class="num">${i.on_hand}</td><td class="num">${i.on_order}</td><td class="num">${i.reorder_point}</td>
            <td class="num" data-suggested="${i.qty}">${qtyUnit(i.qty, i.unit)}</td>
            <td class="num">${formatMoney(i.unit_cost_cents)}</td>
            <td class="num" data-line-total="${i.line_total_cents}">${formatMoney(i.line_total_cents)}</td>
          </tr>`)}</tbody>
          <tfoot><tr><th scope="row" colspan="8">${g.supplier_name} total</th><td class="num">${formatMoney(g.total_cents)}</td></tr></tfoot>
        </table>
        </div>`)}
        <p>Total of all suggestions: <strong>${formatMoney(grand)}</strong></p>
        <p><button type="submit">Create draft purchase orders</button></p>
        <p class="hint">Makes one draft per supplier with the ticked items. You can change quantities and costs on each draft before sending it.</p>
      </form>`}`,
  });
}

// ------------------------------------------------------------------ counts (section 9 screen 6, R7)
const COUNT_STATUS = { open: 'Open', submitted: 'Submitted', approved: 'Approved', cancelled: 'Cancelled' };
const signedQty = (n) => (n > 0 ? `+${n}` : String(n));
const signedMoney = (c) => (c > 0 ? `+${formatMoney(c)}` : formatMoney(c));

function countBadge(c) {
  return html`<span class="badge status-count-${c.status}">${COUNT_STATUS[c.status]}</span>`;
}

export function countsPage(ctx, { counts, locations, defaultLocationId = '', values = {}, errors = {}, error = '', openCount = '' }) {
  const admin = ctx.viewer.role === 'admin';
  const fieldErr = errors.location_id;
  return layout(ctx, {
    title: 'Counts',
    body: html`
      <h1>Counts</h1>
      <p>A count checks what is physically at one location. Counts are blind: nobody sees the expected quantities while counting.
        After it is submitted, an admin reviews the differences and approves them, which corrects the stock.</p>
      <section class="card" aria-labelledby="start-h">
        <h2 id="start-h">Start a count</h2>
        ${error && !fieldErr ? html`<div class="error" role="alert"><p>${error}</p>${openCount ? html`<p><a href="/counts/${encodeURIComponent(openCount)}">Open ${openCount}</a></p>` : ''}</div>` : ''}
        <form method="post" action="/counts/start" class="inline-form" data-once>
          ${selectBox({ id: 'start-location', name: 'location_id', label: 'Location', options: locations.map((l) => ({ value: l.id, label: l.name })), value: values.location_id ?? defaultLocationId, error: fieldErr, blank: 'Choose a location' })}
          <button type="submit">Start count</button>
        </form>
        <p class="hint">Every item stocked at the location gets a line. One count at a time per location.</p>
      </section>
      <h2 id="counts-h">All counts</h2>
      <p class="count" role="status">${counts.length} ${counts.length === 1 ? 'count' : 'counts'}</p>
      <div class="table-wrap">
      <table aria-labelledby="counts-h" class="counts">
        <thead><tr>
          <th scope="col">Number</th><th scope="col">Location</th><th scope="col">Status</th><th scope="col">Started</th>
          <th scope="col">Started by</th><th scope="col">Submitted by</th><th scope="col">Approved by</th><th scope="col" class="num">Lines counted</th>
          ${admin ? html`<th scope="col" class="num">Differences</th><th scope="col" class="num">Value</th>` : ''}
        </tr></thead>
        <tbody>
          ${counts.length === 0 ? html`<tr><td colspan="${admin ? 10 : 8}">No counts yet.</td></tr>` : ''}
          ${counts.map((c) => html`<tr data-count="${c.number}" data-status="${c.status}">
            <th scope="row"><a href="/counts/${encodeURIComponent(c.number)}">${c.number}</a></th>
            <td>${c.location_name}</td><td>${countBadge(c)}</td>
            <td class="when">${formatShortDateTime(c.started_at)}</td>
            <td>${c.started_by_name || '—'}</td><td>${c.submitted_by_name || '—'}</td><td>${c.approved_by_name || '—'}</td>
            <td class="num">${c.counted_lines} of ${c.total_lines}</td>
            ${admin ? html`<td class="num">${c.differences === undefined ? '—' : c.differences}</td>
              <td class="num">${c.difference_value_cents === undefined ? '—' : signedMoney(c.difference_value_cents)}</td>` : ''}
          </tr>`)}
        </tbody>
      </table>
      </div>
      <p class="hint">Times in ${appTimeZone()}.</p>`,
  });
}

function countedTable(c, caption) {
  return html`
      <div class="table-wrap">
      <table class="count-lines">
        <caption class="visually-hidden">${caption}</caption>
        <thead><tr><th scope="col">Item</th><th scope="col">SKU</th><th scope="col" class="num">Counted</th><th scope="col">Note</th></tr></thead>
        <tbody>${c.lines.map((l) => html`<tr data-sku="${l.sku}">
          <th scope="row"><a href="/i/${encodeURIComponent(l.sku)}">${l.name}</a></th><td>${l.sku}</td>
          <td class="num">${l.counted === null ? '—' : qtyUnit(l.counted, l.unit)}</td>
          <td>${l.changed_during_count ? html`<span class="badge low">Changed during count</span>` : ''}</td>
        </tr>`)}</tbody>
      </table>
      </div>`;
}

function countEntry(c, data, forms) {
  const enc = encodeURIComponent(c.number);
  const lf = forms.lines || {}; const lv = lf.values || {}; const le = lf.errors || {};
  const af = forms.add || {}; const av = af.values || {}; const ae = af.errors || {};
  return html`
      <section aria-labelledby="lines">
        <h2 id="lines">Enter what you count</h2>
        <p>Count what is physically at ${c.location_name} and enter the number for each item, in its unit. This is a blind count: expected quantities are not shown.
          Leave a line blank until you have counted it, and enter 0 when there are none. Save as you go; submit when every line is counted.</p>
        ${formError(lf)}
        ${c.lines.length === 0 ? html`<p>No items are stocked here yet. Add what you find below.</p>` : html`
        <form method="post" action="/counts/${enc}/lines#lines">
          <div class="table-wrap">
          <table class="count-lines">
            <caption class="visually-hidden">Counted quantities at ${c.location_name}</caption>
            <thead><tr><th scope="col">Item</th><th scope="col">SKU</th><th scope="col">Counted</th><th scope="col">Note</th></tr></thead>
            <tbody>${c.lines.map((l) => {
              const err = le[`counted_${l.item_id}`];
              return html`<tr data-sku="${l.sku}">
                <th scope="row">${l.name}</th><td>${l.sku}</td>
                <td class="${err ? 'has-error' : ''}">
                  <label class="visually-hidden" for="counted-${l.item_id}">Counted: ${l.name} (${plural(l.unit, 2)})</label>
                  ${err ? html`<p class="field-error" id="counted-${l.item_id}-error">${err}</p>` : ''}
                  <input id="counted-${l.item_id}" name="counted_${l.item_id}" type="number" min="0" step="1" inputmode="numeric" class="narrow"
                    value="${lv[`counted_${l.item_id}`] ?? (l.counted ?? '')}" ${err ? raw(`aria-invalid="true" aria-describedby="counted-${l.item_id}-error"`) : ''}>
                  ${plural(l.unit, 2)}
                  <input type="hidden" name="orig_${l.item_id}" value="${l.counted ?? ''}">
                </td>
                <td>${l.changed_during_count ? html`<span class="badge low">Changed during count</span> <span class="hint">Stock moved here after the count started; count it again just before submitting.</span>` : ''}</td>
              </tr>`;
            })}</tbody>
          </table>
          </div>
          ${le.lines ? html`<p class="field-error">${le.lines}</p>` : ''}
          <p class="form-actions">
            <button type="submit" name="action" value="save" class="secondary">Save</button>
            <button type="submit" name="action" value="submit">Submit count</button>
          </p>
        </form>`}
      </section>
      ${data.addable && data.addable.length ? html`
      <section aria-labelledby="add-h" class="card po-action">
        <h3 id="add-h">Add an item found here</h3>
        ${formError(af)}
        <form method="post" action="/counts/${enc}/add-item#add-h" class="inline-form">
          ${selectBox({ id: 'add-item', name: 'item_id', label: 'Item', options: data.addable.map((i) => ({ value: i.id, label: `${i.name} (${i.sku})` })), value: av.item_id ?? '', error: ae.item_id, blank: 'Choose an item' })}
          <div class="field ${ae.counted ? 'has-error' : ''}">
            <label for="add-counted">Counted <span class="optional">(optional)</span></label>
            ${ae.counted ? html`<p class="field-error" id="add-counted-error">${ae.counted}</p>` : ''}
            <input id="add-counted" name="counted" type="number" min="0" step="1" inputmode="numeric" class="narrow" value="${av.counted ?? ''}">
          </div>
          <button type="submit">Add to count</button>
        </form>
      </section>` : ''}`;
}

function countReview(c, forms) {
  const enc = encodeURIComponent(c.number);
  const af = forms.approve || {};
  const moves = c.lines.filter((l) => l.difference).length;
  return html`
      <section aria-labelledby="lines">
        <h2 id="lines">Review differences</h2>
        <p>Difference is counted minus on hand now. Approving posts one count movement for each line with a difference, so ${c.location_name} ends at the counted quantities.
          Values use each item's current unit cost.</p>
        <p class="count" role="status" data-differences="${c.differences}">${c.differences} ${c.differences === 1 ? 'difference' : 'differences'}, net ${signedMoney(c.difference_value_cents)}</p>
        ${c.unresolved.length ? html`<p class="error" role="alert">Changed during count: recount or confirm ${c.unresolved.join(', ')} before approving.</p>` : ''}
        <div class="table-wrap">
        <table class="count-review">
          <caption class="visually-hidden">Count ${c.number} at ${c.location_name}: expected, on hand now, counted and differences</caption>
          <thead><tr>
            <th scope="col">Item</th><th scope="col" class="num">Expected</th><th scope="col" class="num">On hand now</th><th scope="col" class="num">Counted</th>
            <th scope="col" class="num">Difference</th><th scope="col" class="num">Value</th><th scope="col">Check</th>
          </tr></thead>
          <tbody>${c.lines.map((l) => {
            const lf = forms[`line_${l.item_id}`] || {};
            const rerr = (lf.errors || {})[`recount_${l.item_id}`];
            const itemEnc = encodeURIComponent(l.item_id);
            return html`<tr data-sku="${l.sku}" data-difference="${l.difference}">
              <th scope="row"><a href="/i/${encodeURIComponent(l.sku)}">${l.name}</a> <span class="hint">${l.sku}</span></th>
              <td class="num">${l.expected}</td><td class="num">${l.on_hand_now}</td><td class="num">${l.counted}</td>
              <td class="num">${l.difference ? html`<strong>${signedQty(l.difference)}</strong>` : '0'}</td>
              <td class="num">${l.difference ? signedMoney(l.value_cents) : ''}</td>
              <td class="check">
                ${l.changed_during_count ? html`<p><span class="badge low">Changed during count</span>
                  ${l.resolved
                    ? html` <span class="hint">${l.resolution.kind === 'confirmed' ? 'Confirmed' : 'Recounted'} by ${l.resolution.by}</span>`
                    : html` <span class="hint">Needs a recount or confirmation.</span>`}</p>` : ''}
                ${lf.error && !rerr ? html`<p class="field-error">${lf.error}</p>` : ''}
                ${rerr ? html`<p class="field-error" id="recount-${l.item_id}-error">${rerr}</p>` : ''}
                <form method="post" action="/counts/${enc}/lines/${itemEnc}/recount#lines" class="inline">
                  <label class="visually-hidden" for="recount-${l.item_id}">Recount ${l.name} (${plural(l.unit, 2)})</label>
                  <input id="recount-${l.item_id}" name="counted" type="number" min="0" step="1" inputmode="numeric" class="narrow" value="" ${rerr ? raw(`aria-invalid="true" aria-describedby="recount-${l.item_id}-error"`) : ''}>
                  <button type="submit" class="secondary">Recount<span class="visually-hidden"> ${l.name}</span></button>
                </form>
                ${l.changed_during_count && !l.resolved ? html`
                <form method="post" action="/counts/${enc}/lines/${itemEnc}/confirm#lines" class="inline">
                  <button type="submit" class="secondary">Confirm ${l.counted}<span class="visually-hidden"> for ${l.name}</span></button>
                </form>` : ''}
              </td>
            </tr>`;
          })}</tbody>
          <tfoot><tr><th scope="row" colspan="5">Net value of the differences</th><td class="num">${signedMoney(c.difference_value_cents)}</td><td></td></tr></tfoot>
        </table>
        </div>
      </section>
      <section aria-labelledby="approve-h" class="card po-action">
        <h2 id="approve-h">Approve</h2>
        ${formError(af)}
        <p>${moves === 0 ? 'Nothing will be posted: every counted quantity matches what is on hand.' : `Posts ${moves} count ${moves === 1 ? 'movement' : 'movements'} at ${c.location_name}.`}</p>
        <form method="post" action="/counts/${enc}/approve" data-once>
          <button type="submit">Approve ${c.number}</button>
        </form>
      </section>`;
}

function countApproved(c) {
  return html`
      <h2 id="lines">Result</h2>
      <p class="count" role="status" data-differences="${c.differences}">${c.differences} count ${c.differences === 1 ? 'movement' : 'movements'} posted, net ${signedMoney(c.difference_value_cents)} at current unit costs.</p>
      <div class="table-wrap">
      <table class="count-review">
        <caption class="visually-hidden">Count ${c.number} at ${c.location_name}: posted differences</caption>
        <thead><tr><th scope="col">Item</th><th scope="col" class="num">Expected</th><th scope="col" class="num">Counted</th><th scope="col" class="num">Posted</th><th scope="col" class="num">Value</th><th scope="col">Note</th></tr></thead>
        <tbody>${c.lines.map((l) => html`<tr data-sku="${l.sku}" data-difference="${l.difference}">
          <th scope="row"><a href="/i/${encodeURIComponent(l.sku)}">${l.name}</a></th>
          <td class="num">${l.expected}</td><td class="num">${l.counted}</td>
          <td class="num">${l.difference ? html`<strong>${signedQty(l.difference)}</strong>` : '0'}</td>
          <td class="num">${l.difference ? signedMoney(l.value_cents) : ''}</td>
          <td>${l.changed_during_count ? html`<span class="badge low">Changed during count</span>` : ''}</td>
        </tr>`)}</tbody>
        <tfoot><tr><th scope="row" colspan="4">Net value</th><td class="num">${signedMoney(c.difference_value_cents)}</td><td></td></tr></tfoot>
      </table>
      </div>`;
}

export function countPage(ctx, data, { noticeText = '', forms = {} } = {}) {
  const c = data.count;
  const admin = ctx.viewer.role === 'admin';
  const enc = encodeURIComponent(c.number);
  const shown = new Set();
  if (c.status === 'open') { shown.add('lines'); shown.add('add'); }
  if (c.status === 'submitted' && admin) { shown.add('approve'); c.lines.forEach((l) => shown.add(`line_${l.item_id}`)); }
  if (data.canCancel) shown.add('cancel');
  const orphan = Object.entries(forms).filter(([k, f]) => !shown.has(k) && f && f.error).map(([, f]) => f.error).join(' ');
  const cf = forms.cancel || {};
  let main;
  if (c.status === 'open') main = countEntry(c, data, forms);
  else if (c.status === 'submitted') {
    main = admin ? countReview(c, forms) : html`<p>Submitted by ${c.submitted_by_name}. An admin will review the differences and approve the count.</p>
      <h2 id="lines">Counted quantities</h2>${countedTable(c, `Counted quantities at ${c.location_name}`)}`;
  } else if (c.status === 'approved') {
    main = admin ? countApproved(c) : html`<h2 id="lines">Counted quantities</h2>${countedTable(c, `Counted quantities at ${c.location_name}`)}`;
  } else {
    main = html`<p>This count was cancelled; nothing was posted.</p><h2 id="lines">Counted quantities</h2>${countedTable(c, `Counted quantities at ${c.location_name}`)}`;
  }
  return layout(ctx, {
    title: `Count ${c.number}`,
    body: html`
      <p class="crumbs"><a href="/counts">Counts</a> › ${c.number}</p>
      <div class="page-head">
        <h1>Count ${c.number} <span class="code">${c.location_name}</span></h1>
        <p>${countBadge(c)}</p>
      </div>
      ${notice(noticeText)}
      ${errorBox(orphan)}
      <dl class="details">
        <dt>Location</dt><dd><a href="/l/${encodeURIComponent(c.location_code)}">${c.location_name}</a></dd>
        <dt>Status</dt><dd>${COUNT_STATUS[c.status]}</dd>
        <dt>Started</dt><dd>${formatDateTime(c.started_at)} by ${c.started_by_name || '—'}</dd>
        ${c.submitted_by_name ? html`<dt>Submitted by</dt><dd>${c.submitted_by_name}</dd>` : ''}
        ${c.approved_by_name ? html`<dt>Approved by</dt><dd>${c.approved_by_name}</dd>` : ''}
        <dt>Progress</dt><dd>${c.counted_lines} of ${c.total_lines} ${c.total_lines === 1 ? 'line' : 'lines'} counted</dd>
      </dl>
      ${main}
      ${data.canCancel ? html`
      <section aria-labelledby="cancel-h" class="card po-action">
        <h2 id="cancel-h">Cancel this count</h2>
        ${formError(cf)}
        <p>Nothing is posted and the location can be counted again.</p>
        <form method="post" action="/counts/${enc}/cancel" data-once>
          <div class="field">
            <label for="cancel-reason">Reason <span class="optional">(optional)</span></label>
            <input id="cancel-reason" name="reason" type="text" maxlength="500">
          </div>
          <button type="submit" class="danger">Cancel ${c.number}</button>
        </form>
      </section>` : ''}`,
  });
}

// ------------------------------------------------------------------ reports (section 9 screen 7)
export function reportsPage(ctx, { byLocation, bySupplier, low, usage, windows, movementCount }) {
  return layout(ctx, {
    title: 'Reports',
    body: html`
      <h1>Reports</h1>
      <p>Stock value is an estimate: the quantity on hand times each item's latest unit cost, not an accounting valuation.</p>
      <nav aria-label="Reports on this page" class="toc">
        <ul>
          <li><a href="#value-location">Stock value by location</a></li>
          <li><a href="#value-supplier">Stock value by supplier</a></li>
          <li><a href="#low">Low stock</a></li>
          <li><a href="#usage">Usage</a></li>
          <li><a href="#export">Movement export</a></li>
        </ul>
      </nav>

      <h2 id="value-location">Stock value by location</h2>
      <div class="table-wrap">
      <table aria-labelledby="value-location" class="report-location">
        <thead><tr><th scope="col">Location</th><th scope="col" class="num">Units on hand</th><th scope="col" class="num">Value</th></tr></thead>
        <tbody>${byLocation.rows.map((r) => html`<tr data-location="${r.code}">
          <th scope="row"><a href="/l/${encodeURIComponent(r.code)}">${r.name}</a>${r.active ? '' : ' (inactive)'}</th>
          <td class="num">${r.units}</td><td class="num" data-value="${r.value_cents}">${formatMoney(r.value_cents)}</td>
        </tr>`)}</tbody>
        <tfoot><tr><th scope="row">Total</th><td class="num">${byLocation.units}</td><td class="num" data-value="${byLocation.value_cents}">${formatMoney(byLocation.value_cents)}</td></tr></tfoot>
      </table>
      </div>

      <h2 id="value-supplier">Stock value by supplier</h2>
      <div class="table-wrap">
      <table aria-labelledby="value-supplier" class="report-supplier">
        <thead><tr><th scope="col">Supplier</th><th scope="col" class="num">Items</th><th scope="col" class="num">Units on hand</th><th scope="col" class="num">Value</th></tr></thead>
        <tbody>${bySupplier.rows.map((r) => html`<tr data-supplier="${r.name}">
          <th scope="row">${r.supplier_id ? html`<a href="/?supplier=${encodeURIComponent(r.supplier_id)}">${r.name}</a>` : r.name}</th>
          <td class="num">${r.items}</td><td class="num">${r.units}</td><td class="num" data-value="${r.value_cents}">${formatMoney(r.value_cents)}</td>
        </tr>`)}</tbody>
        <tfoot><tr><th scope="row" colspan="2">Total</th><td class="num">${bySupplier.units}</td><td class="num" data-value="${bySupplier.value_cents}">${formatMoney(bySupplier.value_cents)}</td></tr></tfoot>
      </table>
      </div>

      <h2 id="low">Low stock</h2>
      <p class="hint">Items whose total on hand is at or below the reorder point, with what is already on order (sent and partially received purchase orders).</p>
      ${low.length === 0 ? html`<p>No items are low.</p>` : html`
      <div class="table-wrap">
      <table aria-labelledby="low" class="report-low">
        <thead><tr><th scope="col">Item</th><th scope="col">SKU</th><th scope="col">Supplier</th><th scope="col" class="num">On hand</th><th scope="col" class="num">Reorder at</th>
          <th scope="col" class="num">On order</th><th scope="col" class="num">On hand + on order</th><th scope="col">Status</th></tr></thead>
        <tbody>${low.map((i) => html`<tr data-sku="${i.sku}">
          <th scope="row"><a href="/i/${encodeURIComponent(i.sku)}">${i.name}</a></th><td>${i.sku}</td><td>${i.supplier_name || '—'}</td>
          <td class="num">${qtyUnit(i.on_hand, i.unit)}</td><td class="num">${i.reorder_point}</td><td class="num" data-on-order="${i.on_order}">${i.on_order}</td>
          <td class="num">${i.on_hand + i.on_order}</td>
          <td>${i.covered ? 'Covered by open orders' : html`<a href="/reorder">Reorder needed</a>`}</td>
        </tr>`)}</tbody>
      </table>
      </div>`}

      <h2 id="usage">Usage by item</h2>
      <form method="get" action="/reports#usage" class="filters" aria-label="Usage period">
        <div class="field">
          <label for="days">Period</label>
          <select id="days" name="days">${windows.map((d) => html`<option value="${d}" ${d === usage.days ? raw('selected') : ''}>Last ${d} days</option>`)}</select>
        </div>
        <div class="field actions"><button type="submit">Show usage</button></div>
      </form>
      <p class="hint">"Use" movements from ${formatDateTime(usage.from)} to ${formatDateTime(usage.to)}. Moves, adjustments and count corrections are not usage.</p>
      ${usage.rows.length === 0 ? html`<p>Nothing was used in the last ${usage.days} days.</p>` : html`
      <div class="table-wrap">
      <table class="report-usage">
        <caption class="visually-hidden">Usage by item, last ${usage.days} days</caption>
        <thead><tr><th scope="col">Item</th><th scope="col">SKU</th><th scope="col" class="num">Used</th><th scope="col" class="num">Times used</th><th scope="col" class="num">Value at current cost</th></tr></thead>
        <tbody>${usage.rows.map((r) => html`<tr data-sku="${r.sku}">
          <th scope="row"><a href="/i/${encodeURIComponent(r.sku)}">${r.name}</a></th><td>${r.sku}</td>
          <td class="num" data-used="${r.used}">${qtyUnit(r.used, r.unit)}</td><td class="num">${r.uses}</td><td class="num">${formatMoney(r.value_cents)}</td>
        </tr>`)}</tbody>
        <tfoot><tr><th scope="row" colspan="4">Total</th><td class="num">${formatMoney(usage.value_cents)}</td></tr></tfoot>
      </table>
      </div>`}

      <h2 id="export">Movement export</h2>
      <p>A CSV file of every movement (${movementCount} now): date and time, SKU, item, location, type, quantity, person, reason, purchase order number and count number.
        A move appears as two rows, one for each location.</p>
      <p><a class="button" href="/reports/movements.csv" download>Download movements (CSV)</a></p>`,
  });
}

export { plural };

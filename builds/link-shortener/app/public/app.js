// Progressive enhancement: copy buttons, confirmations, dev switcher, and the
// live preview on New link / Edit link. Every rule is checked on the server.
(function () {
  'use strict';

  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-copy]');
    if (!btn) return;
    var text = btn.getAttribute('data-copy');
    var done = function () { var t = btn.textContent; btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = t; }, 1200); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { window.prompt('Copy this link:', text); });
    } else {
      window.prompt('Copy this link:', text);
    }
  });

  document.addEventListener('submit', function (e) {
    var msg = e.target.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) e.preventDefault();
  });

  document.querySelectorAll('[data-autosubmit]').forEach(function (el) {
    el.addEventListener('change', function () { if (el.value) el.form.submit(); });
  });

  var form = document.querySelector('[data-link-form]');
  if (!form) return;
  var slug = form.querySelector('[data-slug]');
  var title = form.querySelector('[data-title]');
  var preset = form.querySelector('[data-preset]');
  var outUrl = document.querySelector('aside [data-preview-url]');
  var outShort = document.querySelector('[data-preview-short]');
  var outWarn = document.querySelector('[data-preview-warnings]');
  var outErr = document.querySelector('[data-preview-errors]');
  var outQr = document.querySelector('[data-preview-qr]');
  var outQrEmpty = document.querySelector('[data-preview-qr-empty]');
  var outQrTarget = document.querySelector('[data-preview-qr-target]');
  var csrf = form.querySelector('input[name=_csrf]');
  var timer = null;
  var seq = 0;

  slug.addEventListener('input', function () { slug.setAttribute('data-touched', slug.value ? '1' : ''); });

  if (preset) {
    preset.addEventListener('change', function () {
      var opt = preset.options[preset.selectedIndex];
      if (!opt || !opt.value) return;
      form.elements.utm_source.value = opt.getAttribute('data-source') || '';
      form.elements.utm_medium.value = opt.getAttribute('data-medium') || '';
      var c = opt.getAttribute('data-content');
      if (c) form.elements.utm_content.value = c;
      schedule();
    });
  }

  function para(cls, text) { var p = document.createElement('p'); p.className = cls; p.textContent = text; return p; }

  function render(data) {
    if (data.suggested_slug !== undefined && !slug.getAttribute('data-touched') && !slug.readOnly) {
      slug.value = data.suggested_slug || '';
    }
    outUrl.textContent = data.destination || '—';
    outShort.textContent = data.short || '—';
    if (outQr) {
      if (data.qr_url) {
        if (outQr.getAttribute('src') !== data.qr_url) outQr.setAttribute('src', data.qr_url);
        outQr.hidden = false;
        outQrEmpty.hidden = true;
      } else {
        outQr.hidden = true;
        outQrEmpty.hidden = false;
      }
      outQrTarget.textContent = data.qr || 'the short link with ?qr=1';
    }
    outWarn.replaceChildren.apply(outWarn, (data.warnings || []).map(function (w) { return para('warning', w); }));
    // Only show problems for fields the person has filled in (empty fields are reported on save).
    var errs = [];
    Object.keys(data.errors || {}).forEach(function (field) {
      var el = form.elements[field];
      if (field === 'slug' || (el && el.value && el.value.trim())) errs.push(data.errors[field]);
    });
    outErr.replaceChildren.apply(outErr, errs.map(function (m) { return para('error', m); }));
  }

  function update() {
    var data = {};
    new FormData(form).forEach(function (v, k) { data[k] = v; });
    if (!slug.getAttribute('data-touched') && !slug.readOnly) data.slug = '';
    var linkId = form.getAttribute('data-link-id');
    if (linkId) data.link_id = linkId;
    var mine = ++seq;
    fetch(form.getAttribute('data-preview-url'), {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf ? csrf.value : '' },
      body: JSON.stringify(data),
    }).then(function (r) { return r.json(); }).then(function (d) { if (mine === seq) render(d); }).catch(function () {});
  }

  function schedule() { clearTimeout(timer); timer = setTimeout(update, 200); }
  form.addEventListener('input', schedule);
  form.addEventListener('change', schedule);
  if (title && title.value || form.elements.base_url.value) schedule();
})();

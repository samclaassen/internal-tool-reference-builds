'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');

function rowFor(text, slug) {
  const m = new RegExp(`<tr data-slug="${slug}">([\\s\\S]*?)</tr>`).exec(text);
  assert.ok(m, `row for ${slug}`);
  const num = (attr) => Number(new RegExp(`<td class="num" ${attr}>(\\d+)</td>`).exec(m[1])[1]);
  return { html: m[1], clicks: num('data-clicks'), scans: num('data-scans') };
}

test('HTTP: Phase 1 acceptance checks', async (t) => {
  const srv = await startServer();
  t.after(srv.close);
  const c = srv.client();

  await t.test('signed-out /admin goes to sign-in; public paths need no sign-in', async () => {
    const r = await c.get('/admin/links');
    assert.equal(r.status, 302);
    assert.equal(r.location, '/admin/sign-in');
    assert.equal((await c.get('/spring')).status, 302);
    assert.equal((await c.get('/nothing-here')).status, 404);
    assert.equal((await c.get('/health')).text, 'ok');
  });

  await t.test('reset to seed data via the dev control', async () => {
    const r = await c.post('/admin/dev/reset', { return_to: '/admin/links' });
    assert.equal(r.status, 303);
  });

  await t.test('Links shows the five seed links; /spring 342 clicks, /flyer 57 scans', async () => {
    await c.signInAs('usr_maya');
    const r = await c.get('/admin/links');
    assert.equal(r.status, 200);
    for (const slug of ['spring', 'spring-li', 'flyer', 'q4-podcast', 'webinar-may']) rowFor(r.text, slug);
    assert.equal(rowFor(r.text, 'spring').clicks, 342);
    assert.equal(rowFor(r.text, 'flyer').scans, 57);
    assert.match(r.text, /data-copy="https:\/\/go\.northwind\.example\/spring"/);
    assert.match(r.text, /data-devbar/);
    const filtered = await c.get('/admin/links?campaign=cmp_q4_launch');
    assert.equal((filtered.text.match(/<tr data-slug=/g) || []).length, 2);
  });

  await t.test('live preview builds the second section 6 URL exactly', async () => {
    const csrf = await c.csrf();
    const r = await c.request('POST', '/admin/links/preview', {
      headers: { 'x-csrf-token': csrf },
      json: { title: 'Demo', base_url: 'https://northwind.example/demo?ref=partner#form', utm_source: 'linkedin', utm_medium: 'paid-social',
        campaign_id: 'cmp_spring_sale_2026', utm_content: 'Carousel A' },
    });
    const d = JSON.parse(r.text);
    assert.equal(d.destination, 'https://northwind.example/demo?ref=partner&utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a#form');
    assert.equal(d.suggested_slug, 'demo');
    // Without the CSRF header the preview is refused.
    const noCsrf = await c.request('POST', '/admin/links/preview', { json: { title: 'x' } });
    assert.equal(noCsrf.status, 403);
  });

  await t.test('no-JS Preview button renders the same URL', async () => {
    const csrf = await c.csrf();
    const r = await c.post('/admin/links', { _csrf: csrf, intent: 'preview', title: 'Demo', base_url: 'https://northwind.example/demo?ref=partner#form',
      utm_source: 'linkedin', utm_medium: 'paid-social', campaign_id: 'cmp_spring_sale_2026', utm_content: 'Carousel A' });
    assert.equal(r.status, 200);
    assert.ok(decode(r.text).includes('<code data-preview-url>https://northwind.example/demo?ref=partner&utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a#form</code>'));
  });

  await t.test('fb, spring, admin and javascript:alert(1) are refused with the spec messages', async () => {
    const csrf = await c.csrf();
    const good = { _csrf: csrf, title: 'Test', base_url: 'https://northwind.example/x', utm_source: 'newsletter', utm_medium: 'email', campaign_id: 'cmp_spring_sale_2026' };
    const cases = [
      [{ utm_source: 'fb' }, "fb isn't an allowed source. Allowed: facebook, google, linkedin, newsletter, partner, podcast, print."],
      [{ slug: 'spring' }, 'go.northwind.example/spring is taken. Try spring-2.'],
      [{ slug: 'admin' }, 'admin is a reserved word. Choose another slug.'],
      [{ base_url: 'javascript:alert(1)' }, 'Links must start with http:// or https://.'],
    ];
    for (const [change, msg] of cases) {
      const r = await c.post('/admin/links', { ...good, ...change });
      assert.equal(r.status, 422, msg);
      assert.ok(decode(r.text).includes(msg), msg);
    }
    const list = await c.get('/admin/links');
    assert.equal((list.text.match(/<tr data-slug=/g) || []).length, 5);
  });

  let newId;
  await t.test('changing /spring slug is refused; a new link with no clicks can change slug', async () => {
    const csrf = await c.csrf();
    const edit = await c.get('/admin/links/lnk_spring/edit');
    assert.equal(edit.status, 200);
    assert.match(edit.text, /readonly/);
    const r = await c.post('/admin/links/lnk_spring', { _csrf: csrf, title: 'Spring sale pricing (newsletter)', slug: 'spring-sale',
      base_url: 'https://northwind.example/pricing', utm_source: 'newsletter', utm_medium: 'email', campaign_id: 'cmp_spring_sale_2026', owner_id: 'usr_maya' });
    assert.equal(r.status, 422);
    assert.match(r.text, /This slug is permanent/);
    const created = await c.post('/admin/links', { _csrf: csrf, title: 'Brand new', slug: 'brand-new', base_url: 'https://northwind.example/new',
      utm_source: 'newsletter', utm_medium: 'email', campaign_id: 'cmp_spring_sale_2026' });
    assert.equal(created.status, 303);
    const list = await c.get('/admin/links');
    newId = /<tr data-slug="brand-new">[\s\S]*?href="\/admin\/links\/([^/]+)\/edit"/.exec(list.text)[1];
    const changed = await c.post(`/admin/links/${newId}`, { _csrf: csrf, title: 'Brand new', slug: 'brand-newer', base_url: 'https://northwind.example/new',
      utm_source: 'newsletter', utm_medium: 'email', campaign_id: 'cmp_spring_sale_2026', owner_id: 'usr_maya' });
    assert.equal(changed.status, 303);
    assert.match((await c.get('/admin/links')).text, /data-slug="brand-newer"/);
  });

  await t.test('signed in as Chris: edit /flyer yes, /spring no (also by direct request)', async () => {
    const chris = srv.client();
    await chris.signInAs('usr_chris');
    const list = await chris.get('/admin/links');
    assert.match(rowFor(list.text, 'flyer').html, /\/admin\/links\/lnk_flyer\/edit/);
    assert.doesNotMatch(rowFor(list.text, 'spring').html, /\/edit/);
    assert.equal((await chris.get('/admin/links/lnk_flyer/edit')).status, 200);
    const getSpring = await chris.get('/admin/links/lnk_spring/edit');
    assert.equal(getSpring.status, 403);
    assert.match(getSpring.text, /You can only edit your own links\./);
    const csrf = await chris.csrf();
    const postSpring = await chris.post('/admin/links/lnk_spring', { _csrf: csrf, title: 'hijacked', slug: 'spring', base_url: 'https://evil.example/',
      utm_source: 'newsletter', utm_medium: 'email', campaign_id: 'cmp_spring_sale_2026' });
    assert.equal(postSpring.status, 403);
    const previewSpring = await chris.request('POST', '/admin/links/preview', { headers: { 'x-csrf-token': csrf }, json: { link_id: 'lnk_spring' } });
    assert.equal(previewSpring.status, 403);
    const saveFlyer = await chris.post('/admin/links/lnk_flyer', { _csrf: csrf, title: 'Q4 launch flyer', slug: 'flyer', base_url: 'https://northwind.example/demo',
      utm_source: 'print', utm_medium: 'qr', campaign_id: 'cmp_q4_launch', notes: 'Printed run 1' });
    assert.equal(saveFlyer.status, 303);
    // Members don't get admin screens, on the page or by direct request.
    assert.doesNotMatch(list.text, /href="\/admin\/users"/);
    for (const p of ['/admin/users', '/admin/settings', '/admin/presets', '/admin/utm']) assert.equal((await chris.get(p)).status, 403, p);
    assert.equal((await chris.post('/admin/users', { _csrf: csrf, name: 'X', email: 'x@northwind.example', role: 'admin' })).status, 403);
    assert.equal((await chris.post('/admin/utm', { _csrf: csrf, kind: 'source', value: 'fb' })).status, 403);
  });

  await t.test('admin screens load for Maya', async () => {
    for (const p of ['/admin/users', '/admin/settings', '/admin/presets', '/admin/utm', '/admin/outbox', '/admin/campaigns']) {
      assert.equal((await c.get(p)).status, 200, p);
    }
  });

  await t.test('an inactive user sees "Ask an admin to add you."', async () => {
    const csrf = await c.csrf();
    const r = await c.post('/admin/users/usr_sana', { _csrf: csrf, name: 'Sana Iqbal', email: 'sana@northwind.example', role: 'member' });
    assert.equal(r.status, 303);
    const sana = srv.client();
    await sana.signInAs('usr_sana');
    const page = await sana.get('/admin/links');
    assert.equal(page.status, 403);
    assert.match(page.text, /Ask an admin to add you\./);
  });

  await t.test('email sign-in: unknown address refused; known address gets a one-time link in the outbox', async () => {
    const anon = srv.client();
    const no = await anon.post('/admin/sign-in', { email: 'stranger@example.com' });
    assert.equal(no.status, 403);
    assert.match(no.text, /Ask an admin to add you\./);
    const yes = await anon.post('/admin/sign-in', { email: 'chris@northwind.example' });
    assert.match(yes.text, /Check your email/);
    const outbox = await anon.get('/admin/outbox'); // dev: visible without sign-in
    const token = /\/admin\/sign-in\/verify\?token=([A-Za-z0-9_-]+)/.exec(outbox.text)[1];
    assert.equal((await anon.get(`/admin/sign-in/verify?token=${token}`)).status, 200); // GET does not consume
    const v = await anon.post('/admin/sign-in/verify', { token });
    assert.equal(v.status, 303);
    assert.match((await anon.get('/admin/links')).text, /Chris Doyle · member/);
    assert.equal((await srv.client().post('/admin/sign-in/verify', { token })).status, 400);
  });

  await t.test('dev clock moves forward and can be set', async () => {
    await c.post('/admin/dev/clock', { action: 'forward', amount: '1d', return_to: '/admin/links' });
    await c.post('/admin/dev/clock', { action: 'set', at: '2027-03-01T10:30', return_to: '/admin/links' });
    const page = await c.get('/admin/links');
    assert.match(page.text, /Mar 1, 2027, 10:30/);
  });
});

test('HTTP: development tools are hidden and refused in production', async (t) => {
  const srv = await startServer({ env: 'production' });
  t.after(srv.close);
  const c = srv.client();
  const signIn = await c.get('/admin/sign-in');
  assert.doesNotMatch(signIn.text, /data-devbar/);
  assert.equal((await c.post('/admin/dev/sign-in-as', { user_id: 'usr_maya' })).status, 404);
  assert.equal((await c.post('/admin/dev/reset', {})).status, 404);
  assert.equal((await c.post('/admin/dev/clock', { action: 'forward', amount: '1d' })).status, 404);
  assert.equal((await c.get('/admin/outbox')).status, 302); // needs sign-in in production
  // Secure session cookie in production.
  const r = await c.post('/admin/sign-in', { email: 'maya@northwind.example' });
  assert.equal(r.status, 200);
  const token = srv.app.db.prepare("SELECT body FROM notifications WHERE kind = 'sign_in'").get().body.match(/token=([A-Za-z0-9_-]+)/)[1];
  const v = await fetch(`${srv.base}/admin/sign-in/verify`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `token=${token}` });
  assert.match(v.headers.getSetCookie().join(';'), /HttpOnly; SameSite=Lax; Secure/);
  assert.match(srv.app.db.prepare("SELECT body FROM notifications WHERE kind = 'sign_in'").get().body, /https:\/\/go\.northwind\.example\/admin\/sign-in\/verify/);
});

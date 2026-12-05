'use strict';
const { createApp } = require('../src/server');

/** A fresh in-memory app. Development mode auto-loads the seed data. */
function freshApp(options = {}) {
  return createApp({ dbPath: ':memory:', production: false, timeZone: 'America/New_York', notificationLog: () => {}, ...options });
}

function personByName(ctx, name) {
  return ctx.db.prepare('SELECT * FROM person WHERE name = ?').get(name);
}

function skillByName(ctx, name) {
  return ctx.db.prepare('SELECT * FROM skill WHERE name = ?').get(name);
}

/** Start the HTTP server on a free port; returns a small client with a cookie jar. */
async function startServer(options = {}) {
  const app = freshApp(options);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  function client() {
    let cookie = '';
    async function request(method, path, body) {
      const headers = {};
      if (cookie) headers.cookie = cookie;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) {
        const pair = setCookie.split(';')[0];
        cookie = pair.endsWith('=') ? '' : pair;
      }
      const type = res.headers.get('content-type') || '';
      const data = type.includes('json') ? await res.json() : await res.text();
      return { status: res.status, data, headers: res.headers };
    }
    return {
      request,
      get: (p) => request('GET', p),
      post: (p, b = {}) => request('POST', p, b),
      patch: (p, b) => request('PATCH', p, b),
      del: (p) => request('DELETE', p),
      async signInAs(name) {
        const p = personByName(app.ctx, name);
        return request('POST', '/api/dev/sign-in-as', { person_id: p.id });
      },
    };
  }

  return {
    app,
    base,
    client,
    close: () => new Promise((resolve) => app.server.close(resolve)),
  };
}

module.exports = { freshApp, personByName, skillByName, startServer };

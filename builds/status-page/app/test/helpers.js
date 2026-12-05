import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';

export function tempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-page-test-'));
  return path.join(dir, 'test.db');
}

export async function startTestServer(env = {}) {
  const databasePath = tempDbPath();
  const fullEnv = { NODE_ENV: 'test', ALLOWED_EMAIL_DOMAIN: 'larkspur.example', ...env };
  const { server, db } = createServer({ databasePath, env: fullEnv });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    db,
    databasePath,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export function cookieFrom(res, name) {
  const all = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of all) {
    const [pair] = c.split(';');
    const [k, v] = pair.split('=');
    if (k === name) return v;
  }
  return null;
}

export async function post(base, p, data = {}, cookie = null) {
  return fetch(base + p, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(cookie ? { cookie: `sp_session=${cookie}` } : {}),
    },
    body: new URLSearchParams(data).toString(),
  });
}

export async function get(base, p, cookie = null) {
  return fetch(base + p, { redirect: 'manual', headers: cookie ? { cookie: `sp_session=${cookie}` } : {} });
}

// Dev "sign in as" switcher; returns the session cookie value.
export async function signInAs(base, memberId) {
  const res = await post(base, '/dev/sign-in', { member_id: memberId, return_to: '/admin' });
  return cookieFrom(res, 'sp_session');
}

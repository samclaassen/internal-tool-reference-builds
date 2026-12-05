// Development-only controls. These routes are not registered at all when
// NODE_ENV is production (they 404), and the bar is not rendered.

import { logEvent, setDevState } from '../db.js';
import { getOffsetMs, setOffsetMs } from '../clock.js';
import { loadSeed } from '../seed.js';
import { retryFailed } from '../notify.js';

function safeBack(v) {
  const s = String(v || '/');
  return s.startsWith('/') && !s.startsWith('//') ? s : '/';
}

const UNIT_MS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 7 * 86_400_000 };

export function register({ route, seedDate }) {
  route('POST', '/dev/sign-in-as', 'public', (ctx) => {
    const p = ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(String(ctx.form.get('person_id') || ''));
    if (!p) return ctx.redirect('/signin', { type: 'error', msg: 'Ask your manager to add you.' });
    ctx.endSession();
    if (!p.active) return ctx.redirect('/signin', { type: 'error', msg: 'Ask your manager to add you.' });
    ctx.startSession(p.id);
    ctx.redirect(safeBack(ctx.form.get('back')), { type: 'ok', msg: `Signed in as ${p.name}.` });
  });

  route('POST', '/dev/clock', 'public', (ctx) => {
    const amount = Number(ctx.form.get('amount'));
    const unit = UNIT_MS[ctx.form.get('unit')] ? ctx.form.get('unit') : 'hours';
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10000) {
      return ctx.redirect(safeBack(ctx.form.get('back')), { type: 'error', msg: 'The clock only moves forward: enter a positive amount.' });
    }
    const add = Math.round(amount * UNIT_MS[unit]);
    const offset = getOffsetMs() + add;
    setOffsetMs(offset);
    setDevState(ctx.db, 'clock_offset_ms', offset);
    logEvent(ctx.db, { actor_id: ctx.person?.id || null, type: 'dev.clock_moved', data: { amount, unit, offset_ms: offset } });
    ctx.redirect(safeBack(ctx.form.get('back')), { type: 'ok', msg: `Clock moved forward ${amount} ${unit}.` });
  });

  route('POST', '/dev/reset', 'public', (ctx) => {
    loadSeed(ctx.db, seedDate());
    // Sessions survive the reset; a session whose person no longer exists is dropped on the next request.
    ctx.redirect(safeBack(ctx.form.get('back')), { type: 'ok', msg: 'Data reset to the seed. Clock set to 09:00 on Thursday of the current week.' });
  });

  route('POST', '/dev/run-job', 'public', async (ctx) => {
    const result = await retryFailed(ctx.db);
    ctx.redirect(safeBack(ctx.form.get('back')), { type: 'ok', msg: `Retry emails job ran: ${result.tried} to retry, ${result.sent} sent, ${result.logged} logged, ${result.failed} failed.` });
  });
}

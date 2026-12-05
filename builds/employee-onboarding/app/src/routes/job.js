import crypto from 'node:crypto';
import { HttpError, notFound } from '../errors.js';
import { sendJson, redirect } from '../app.js';
import { runJob, describeRun } from '../services/job.js';

export const CRON_MISSING = 'Send the CRON_SECRET in an "Authorization: Bearer <secret>" or "X-Cron-Secret" header.';
export const CRON_WRONG = 'Wrong CRON_SECRET.';
export const CRON_UNSET = 'The scheduled job is turned off: set CRON_SECRET on the server.';

function presentedSecret(req) {
  const auth = String(req.headers.authorization ?? '');
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (m) return m[1].trim();
  const h = req.headers['x-cron-secret'];
  return h ? String(Array.isArray(h) ? h[0] : h).trim() : null;
}

function sameSecret(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/** Section 11: the hourly job endpoint (for a real scheduler) and the development "Run scheduled job now" button. */
export function jobRoutes(app) {
  const { config } = app;
  const scheduled = async (ctx) => {
    if (!config.cronSecret) throw new HttpError(503, CRON_UNSET);
    const secret = presentedSecret(ctx.req);
    if (!secret) throw new HttpError(401, CRON_MISSING);
    if (!sameSecret(secret, config.cronSecret)) throw new HttpError(401, CRON_WRONG);
    const summary = await runJob(app, { trigger: 'scheduler' });
    return sendJson(ctx, 200, summary);
  };
  return [
    // POST is the normal call; GET is accepted too because some schedulers (e.g. Vercel Cron) only send GET.
    { method: 'POST', pattern: /^\/api\/jobs\/hourly$/, public: true, handler: scheduled },
    { method: 'GET', pattern: /^\/api\/jobs\/hourly$/, public: true, handler: scheduled },
    { method: 'POST', pattern: /^\/dev\/run-job$/, public: true, handler: async (ctx) => {
      if (config.production) throw notFound();
      const summary = await runJob(app, { trigger: 'development' });
      return redirect(ctx, backPath(ctx), describeRun(summary));
    } },
  ];
}

function backPath(ctx) {
  try {
    const ref = new URL(ctx.req.headers.referer);
    if (ref.host === ctx.req.headers.host && !ref.pathname.startsWith('/dev/')) return ref.pathname + ref.search;
  } catch { /* no referer */ }
  return '/';
}

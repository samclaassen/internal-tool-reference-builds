import { now } from './clock.js';

// Phase 4: rolling-window limits, read through the single clock (section 11).
//
// R5:         at most posts_per_day_limit new posts per customer per day (rolling 24 hours).
// Section 13: at most 5 sign-in links per email per hour (rolling 60 minutes).
//
// Both are "sliding window" limits: a slot frees up exactly one window after the
// oldest counted item, so the refusal can say how long to wait.

export const POST_WINDOW_MS = 24 * 3600_000;
export const SIGNIN_WINDOW_MS = 3600_000;
export const SIGNIN_LINKS_PER_HOUR = 5;

// "1 minute", "52 minutes", "3 hours", "3 hours 12 minutes" (always rounded up, at least 1 minute).
export function formatWait(ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const part = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (!h) return part(m, 'minute');
  return m ? `${part(h, 'hour')} ${part(m, 'minute')}` : part(h, 'hour');
}

// Pure core: given the timestamps (ISO strings) already used inside or before the window,
// decides whether one more is allowed now and, if not, how long until a slot frees up.
export function slidingWindow(timestamps, { limit, windowMs, at = now() }) {
  const nowMs = at.getTime();
  const inWindow = timestamps
    .map((t) => Date.parse(t))
    .filter((t) => Number.isFinite(t) && t > nowMs - windowMs)
    .sort((a, b) => a - b);
  const used = inWindow.length;
  if (limit <= 0) return { allowed: false, used, limit, remaining: 0, retryAfterMs: null };
  if (used < limit) return { allowed: true, used, limit, remaining: limit - used, retryAfterMs: 0 };
  // The (used - limit + 1) oldest items must leave the window before another is allowed.
  const freesAt = inWindow[used - limit] + windowMs;
  return { allowed: false, used, limit, remaining: 0, retryAfterMs: Math.max(0, freesAt - nowMs) };
}

// R5. Counts every post the customer created in the last 24 hours, including ones
// later merged or hidden (they were still new posts that day).
export function dailyPostAllowance(db, customerId, limit, at = now()) {
  const since = new Date(at.getTime() - POST_WINDOW_MS).toISOString();
  const rows = db.prepare('SELECT created_at FROM Post WHERE author_customer_id = ? AND created_at > ?').all(customerId, since);
  return slidingWindow(rows.map((r) => r.created_at), { limit, windowMs: POST_WINDOW_MS, at });
}

// Section 13. Counts every link issued for the email in the last hour, used or not.
// Refused requests issue no link, so they don't count.
export function signInAllowance(db, email, at = now()) {
  const since = new Date(at.getTime() - SIGNIN_WINDOW_MS).toISOString();
  const rows = db.prepare('SELECT created_at FROM SignInToken WHERE email = ? AND created_at > ?').all(email, since);
  return slidingWindow(rows.map((r) => r.created_at), { limit: SIGNIN_LINKS_PER_HOUR, windowMs: SIGNIN_WINDOW_MS, at });
}

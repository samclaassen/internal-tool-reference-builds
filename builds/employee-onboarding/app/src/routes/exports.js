import { send } from '../app.js';
import { onboardingsCsv, tasksCsv } from '../services/exports.js';

const STATUSES = ['upcoming', 'in_progress', 'completed', 'cancelled'];

function sendCsv(ctx, name, body) {
  const today = ctx.app.clock.today();
  return send(ctx, 200, body, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${name}-${today}.csv"`,
  });
}

/** Section 12: CSV exports, people team only. `?status=` narrows them like the Onboardings filter. */
export function exportRoutes(app) {
  const status = (ctx) => (STATUSES.includes(ctx.url.searchParams.get('status')) ? ctx.url.searchParams.get('status') : null);
  return [
    { method: 'GET', pattern: /^\/exports\/onboardings\.csv$/, peopleTeam: true, handler: (ctx) =>
      sendCsv(ctx, 'onboardings', onboardingsCsv(app.db, ctx.person, app.clock.today(), status(ctx))) },
    { method: 'GET', pattern: /^\/exports\/tasks\.csv$/, peopleTeam: true, handler: (ctx) =>
      sendCsv(ctx, 'tasks', tasksCsv(app.db, ctx.person, app.clock.timeZone(), status(ctx))) },
  ];
}

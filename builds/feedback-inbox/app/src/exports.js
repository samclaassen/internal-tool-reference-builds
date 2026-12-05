// Phase 4: CSV export (any member, section 4). Metrics are computed from current rows, exactly as on the Themes screen.
// The feedback export has exactly the columns the build plan lists. It never includes from_email (or the sender's name).
import { STATUS_LABELS, SOURCE_LABELS, toCsv, centsToDecimal, dateInZone } from './rules.js';

export const THEMES_CSV_HEADER = ['name', 'status', 'owner', 'evidence', 'accounts', 'mrr', 'votes'];
export const FEEDBACK_CSV_HEADER = ['customer', 'source', 'received_date', 'theme', 'state'];
const STATE_LABELS = { inbox: 'Inbox', linked: 'Linked', dismissed: 'Dismissed' };

export function createExportServices(db, clock, core) {
  const { requireSignedIn, listThemesRanked, getSettings } = core;

  // Rows in the Themes screen order for the chosen sort (default Evidence). MRR in dollars with two decimals.
  function exportThemesCsv(actor, { sort = 'evidence' } = {}) {
    requireSignedIn(actor);
    const { themes } = listThemesRanked({ sort });
    return toCsv(THEMES_CSV_HEADER, themes.map((t) => [
      t.name, t.status ? STATUS_LABELS[t.status] : '', t.owner_name ?? '', t.evidence, t.accounts, centsToDecimal(t.mrr_cents), t.votes,
    ]));
  }

  // Every piece of feedback, newest received first. The received date is the calendar day in the team time zone.
  function exportFeedbackCsv(actor) {
    requireSignedIn(actor);
    const tz = getSettings().time_zone;
    const rows = db.prepare(`SELECT c.name AS customer_name, f.source, f.received_at, t.name AS theme_name, f.state
      FROM feedback f LEFT JOIN customer c ON c.id = f.customer_id LEFT JOIN theme t ON t.id = f.theme_id
      ORDER BY f.received_at DESC, f.created_at DESC, f.id`).all();
    return toCsv(FEEDBACK_CSV_HEADER, rows.map((r) => [
      r.customer_name ?? '', SOURCE_LABELS[r.source] ?? r.source, dateInZone(new Date(r.received_at), tz),
      r.theme_name ?? '', STATE_LABELS[r.state] ?? r.state,
    ]));
  }

  const exportFileDate = () => dateInZone(clock.now(), getSettings().time_zone);

  return { exportThemesCsv, exportFeedbackCsv, exportFileDate };
}

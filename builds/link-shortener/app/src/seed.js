'use strict';
// Section 14 seed data. All dates are relative to `seedNow` (09:00 team time
// on the seed day). The spec's examples assume the seed day is Thu Oct 15, 2026.
const crypto = require('node:crypto');
const { tx, recreateDomainTables } = require('./db');
const { buildDestination } = require('./rules');
const { writeEvent } = require('./store');
const { DAY_MS, nineAmOnDayOf } = require('./time');

const TEAM_TZ = 'America/New_York';
// Oct 15 -> Jun 1 is 136 days ("expired Jun 1" in the examples).
const WEBINAR_EXPIRED_DAYS_AGO = 136;

const USERS = [
  { id: 'usr_maya', name: 'Maya Lopez', email: 'maya@northwind.example', role: 'admin' },
  { id: 'usr_chris', name: 'Chris Doyle', email: 'chris@northwind.example', role: 'member' },
  { id: 'usr_sana', name: 'Sana Iqbal', email: 'sana@northwind.example', role: 'member' },
];
const SOURCES = ['facebook', 'google', 'linkedin', 'newsletter', 'partner', 'podcast', 'print'];
const MEDIUMS = ['email', 'social', 'paid-social', 'cpc', 'referral', 'qr', 'audio'];
const PRESETS = [
  { id: 'pre_newsletter', name: 'Newsletter', source: 'newsletter', medium: 'email' },
  { id: 'pre_linkedin_post', name: 'LinkedIn post', source: 'linkedin', medium: 'social' },
  { id: 'pre_linkedin_ads', name: 'LinkedIn ads', source: 'linkedin', medium: 'paid-social' },
  { id: 'pre_print', name: 'Print', source: 'print', medium: 'qr' },
];
const CAMPAIGNS = [
  { id: 'cmp_spring_sale_2026', value: 'spring-sale-2026', name: 'Spring sale 2026', owner_id: 'usr_maya' },
  { id: 'cmp_webinar_may_2026', value: 'webinar-may-2026', name: 'Webinar May 2026', owner_id: 'usr_sana' },
  { id: 'cmp_q4_launch', value: 'q4-launch', name: 'Q4 launch', owner_id: 'usr_chris' },
];

// Interleave labels by weight so they are spread evenly (largest deficit first).
function interleave(counts) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const assigned = Object.fromEntries(Object.keys(counts).map((k) => [k, 0]));
  const out = [];
  for (let i = 1; i <= total; i++) {
    let best = null;
    let bestDeficit = -Infinity;
    for (const [k, c] of Object.entries(counts)) {
      if (assigned[k] >= c) continue;
      const deficit = (c * i) / total - assigned[k];
      if (deficit > bestDeficit) { best = k; bestDeficit = deficit; }
    }
    assigned[best]++;
    out.push(best);
  }
  return out;
}

function seedLinks(seedNow) {
  const t = seedNow.getTime();
  const iso = (ms) => new Date(ms).toISOString();
  const mk = (l) => {
    const campaign = CAMPAIGNS.find((c) => c.id === l.campaign_id).value;
    const { destination } = buildDestination(l.base_url, {
      source: l.utm_source, medium: l.utm_medium, campaign, term: l.utm_term, content: l.utm_content,
    });
    return { utm_term: null, utm_content: null, expires_at: null, status: 'active', notes: '', ...l, destination_url: destination };
  };
  return [
    mk({ id: 'lnk_spring', slug: 'spring', title: 'Spring sale pricing (newsletter)', base_url: 'https://northwind.example/pricing',
      utm_source: 'newsletter', utm_medium: 'email', campaign_id: 'cmp_spring_sale_2026', owner_id: 'usr_maya', created_at: iso(t - 40 * DAY_MS) }),
    mk({ id: 'lnk_spring_li', slug: 'spring-li', title: 'Spring sale pricing (LinkedIn ads)', base_url: 'https://northwind.example/pricing',
      utm_source: 'linkedin', utm_medium: 'paid-social', campaign_id: 'cmp_spring_sale_2026', utm_content: 'carousel-a', owner_id: 'usr_maya', created_at: iso(t - 39 * DAY_MS) }),
    mk({ id: 'lnk_flyer', slug: 'flyer', title: 'Q4 launch flyer', base_url: 'https://northwind.example/demo',
      utm_source: 'print', utm_medium: 'qr', campaign_id: 'cmp_q4_launch', owner_id: 'usr_chris', created_at: iso(t - 35 * DAY_MS) }),
    mk({ id: 'lnk_q4_podcast', slug: 'q4-podcast', title: 'Q4 launch podcast ad', base_url: 'https://northwind.example/launch',
      utm_source: 'podcast', utm_medium: 'audio', campaign_id: 'cmp_q4_launch', owner_id: 'usr_chris', created_at: iso(t - 34 * DAY_MS),
      expires_at: iso(t + 3 * DAY_MS) }),
    mk({ id: 'lnk_webinar_may', slug: 'webinar-may', title: 'May webinar registration', base_url: 'https://northwind.example/webinars/may',
      utm_source: 'newsletter', utm_medium: 'email', campaign_id: 'cmp_webinar_may_2026', owner_id: 'usr_sana',
      created_at: iso(t - (WEBINAR_EXPIRED_DAYS_AGO + 45) * DAY_MS), expires_at: iso(t - WEBINAR_EXPIRED_DAYS_AGO * DAY_MS), status: 'expired' }),
  ];
}

// Clicks: { link_id, kind, counted, country } spread evenly over a window that
// ends at `end` (ms) and lasts `windowMs`.
function spread(linkId, items, end, windowMs) {
  const n = items.length;
  return items.map((it, i) => ({
    link_id: linkId,
    at: new Date(Math.round(end - ((i + 0.5) * windowMs) / n)).toISOString(),
    kind: it.kind, counted: it.counted, country: it.country || '', referrer_domain: '',
  }));
}

function seedClicks(seedNow) {
  const t = seedNow.getTime();
  const W = 28 * DAY_MS; // section 14: evenly over the last 28 days
  const click = (country = '') => ({ kind: 'click', counted: 1, country });
  const rows = [];
  const springCountries = interleave({ US: 210, GB: 61, CA: 40, DE: 31 });
  rows.push(...spread('lnk_spring', springCountries.map((c) => click(c)), t, W));
  rows.push(...spread('lnk_spring', Array.from({ length: 25 }, () => ({ kind: 'preview', counted: 0 })), t, W));
  rows.push(...spread('lnk_spring_li', Array.from({ length: 128 }, () => click()), t, W));
  const flyer = interleave({ scan: 57, click: 3 }).map((k) => ({ kind: k, counted: 1 }));
  rows.push(...spread('lnk_flyer', flyer, t, W));
  rows.push(...spread('lnk_q4_podcast', Array.from({ length: 19 }, () => click()), t, W));
  // /webinar-may: 88 clicks in the 30 days before it expired (all > 30 days ago).
  const webinarEnd = t - WEBINAR_EXPIRED_DAYS_AGO * DAY_MS;
  rows.push(...spread('lnk_webinar_may', Array.from({ length: 88 }, () => click()), webinarEnd, 30 * DAY_MS));
  return rows;
}

function seed(db, seedNow) {
  return tx(db, () => {
    db.prepare(`INSERT INTO settings (id, short_domain, main_site_url, expired_fallback_url, allowed_destination_domains, time_zone)
      VALUES ('settings', ?, ?, ?, ?, ?)`).run('go.northwind.example', 'https://northwind.example', 'https://northwind.example', '[]', TEAM_TZ);
    const insUser = db.prepare('INSERT INTO users (id, name, email, role, active) VALUES (?, ?, ?, ?, 1)');
    for (const u of USERS) insUser.run(u.id, u.name, u.email, u.role);
    const insUtm = db.prepare('INSERT INTO utm_values (id, kind, value, active) VALUES (?, ?, ?, 1)');
    for (const v of SOURCES) insUtm.run(`src_${v.replace(/-/g, '_')}`, 'source', v);
    for (const v of MEDIUMS) insUtm.run(`med_${v.replace(/-/g, '_')}`, 'medium', v);
    const insPreset = db.prepare('INSERT INTO presets (id, name, source, medium, content) VALUES (?, ?, ?, ?, ?)');
    for (const p of PRESETS) insPreset.run(p.id, p.name, p.source, p.medium, p.content ?? null);
    const insCampaign = db.prepare('INSERT INTO campaigns (id, value, name, owner_id, archived) VALUES (?, ?, ?, ?, 0)');
    for (const c of CAMPAIGNS) insCampaign.run(c.id, c.value, c.name, c.owner_id);
    const insLink = db.prepare(`INSERT INTO links (id, slug, title, base_url, utm_source, utm_medium, campaign_id, utm_term, utm_content,
      destination_url, owner_id, created_at, expires_at, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const l of seedLinks(seedNow)) {
      insLink.run(l.id, l.slug, l.title, l.base_url, l.utm_source, l.utm_medium, l.campaign_id, l.utm_term, l.utm_content,
        l.destination_url, l.owner_id, l.created_at, l.expires_at, l.status, l.notes);
    }
    const insClick = db.prepare(`INSERT INTO clicks (id, link_id, at, kind, counted, country, referrer_domain, visitor_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    seedClicks(seedNow).forEach((c, i) => {
      const hash = crypto.createHash('sha256').update(`seed-visitor-${c.link_id}-${i}`).digest('hex');
      insClick.run(`clk_seed_${String(i + 1).padStart(4, '0')}`, c.link_id, c.at, c.kind, c.counted, c.country, c.referrer_domain, hash);
    });
    writeEvent(db, seedNow.toISOString(), 'system', 'seed_loaded', { seed_day: seedNow.toISOString() });
  });
}

// Development "reset to seed data": wipe the domain tables, reload the seed
// with dates relative to today, and set the clock to 09:00 on the seed day.
function resetToSeed(app, realNow = new Date()) {
  const seedNow = nineAmOnDayOf(realNow, TEAM_TZ);
  tx(app.db, () => {
    recreateDomainTables(app.db);
    seed(app.db, seedNow);
  });
  app.db.prepare('DELETE FROM sign_in_tokens').run();
  if (app.clock.enabled) app.clock.setTo(seedNow);
  return seedNow;
}

module.exports = { seed, resetToSeed, interleave, TEAM_TZ, USERS, SOURCES, MEDIUMS, WEBINAR_EXPIRED_DAYS_AGO };

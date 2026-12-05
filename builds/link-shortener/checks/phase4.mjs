import { go, text, mainText, assert, submitAndWait, signInAs, linkRow, apiAs, BASE } from './lib.mjs';
import { save } from './common.mjs';
import { visitorPage, openShort, q, sleep } from './visitor.mjs';
const P = 4;
const TZ = 'America/New_York';
const devbar = (page) => page.locator('[data-devbar]');
async function runJob(page) { await go(page, '/admin/links'); await submitAndWait(page, devbar(page).getByRole('button', { name: 'Run daily job now' })); }
async function outboxRows(page) {
  await go(page, '/admin/outbox');
  const rows = [];
  for (const r of await page.locator('main table.outbox tbody tr').all()) {
    const c = (await r.locator('td').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
    if (c.length >= 5) rows.push({ kind: c[1], to: c[2], subject: c[3], status: c[4] });
  }
  return rows;
}
const clockIso = async (page) => (await devbar(page).locator('input[name=at]').inputValue());
function tzParts(d) { const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }); const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, wd: p.weekday }; }
function addDays(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function tzMidnightUtc(isoDate) { // UTC instant of 00:00 team time on isoDate
  for (const off of [4, 5]) { const d = new Date(`${isoDate}T0${off}:00:00Z`); const p = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(d); if (p === '00') return d.toISOString(); }
  throw new Error('tz');
}
export const checks = [
  { phase: P, text: 'After a reset, running the daily job emails Chris once that /q4-podcast expires in 3 days ("expires on Oct 18" in the examples); running it again sends nothing more.', fn: async ({ page }) => {
    await signInAs(page, 'Maya');
    const seed = (await clockIso(page)).slice(0, 10);
    const exp = new Date(addDays(seed, 3) + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const want = `go.northwind.example/q4-podcast expires on ${exp}`;
    await runJob(page);
    const a = await outboxRows(page);
    const rem = a.filter((r) => r.subject.startsWith(want));
    assert(rem.length === 1 && rem[0].to.includes('chris@northwind.example'), 'reminders ' + JSON.stringify(a));
    const n1 = a.length;
    await runJob(page);
    const b = await outboxRows(page);
    assert(b.length === n1 && b.filter((r) => r.subject.startsWith(want)).length === 1, 'after 2nd run ' + JSON.stringify(b));
    return `Seed day ${seed} 09:00 ${TZ}; Run daily job now -> Outbox has 1 email to ${rem[0].to}: "${rem[0].subject.slice(0, want.length)}" (${rem[0].status}); outbox total ${n1}. Second run -> still ${b.length} emails, 1 reminder.`;
  } },
  { phase: P, text: "Moving the clock to the next Monday at 08:00 or later (team time) and running the job puts a digest for Maya and Chris in the outbox with each of their links' counted clicks and scans for the previous week, and none for Sana.", fn: async ({ page }) => {
    const seed = (await clockIso(page)).slice(0, 10);
    let mon = addDays(seed, 1); while (tzParts(new Date(mon + 'T12:00:00Z')).wd !== 'Mon') mon = addDays(mon, 1);
    const f = devbar(page).locator('form').filter({ has: page.locator('input[name=at]') });
    await f.locator('input[name=at]').fill(`${mon}T08:00`);
    await submitAndWait(page, f.getByRole('button', { name: 'Set clock' }));
    assert((await clockIso(page)).startsWith(`${mon}T08:00`), 'clock ' + (await clockIso(page)));
    await runJob(page);
    // expected counts from the click log: previous Monday 00:00 to Sunday 24:00, team time
    const from = tzMidnightUtc(addDays(mon, -7)), to = tzMidnightUtc(mon);
    const rows = q(`select l.slug, u.name, sum(case when c.kind='click' and c.counted then 1 else 0 end) clicks, sum(case when c.kind='scan' and c.counted then 1 else 0 end) scans
      from clicks c join links l on l.id=c.link_id join users u on u.id=l.owner_id where c.at >= ? and c.at < ? group by l.slug, u.name having clicks+scans>0`, from, to);
    await go(page, '/admin/outbox');
    const digests = page.locator('main table.outbox tbody tr').filter({ hasText: /Your links last week/ });
    const n = await digests.count();
    const found = {};
    for (let i = 0; i < n; i++) {
      const r = digests.nth(i);
      const t = (await r.innerText()).replace(/\s+/g, ' ');
      const who = ['Maya', 'Chris', 'Sana'].find((x) => t.toLowerCase().includes(x.toLowerCase() + '@northwind.example'));
      // open the body if it is collapsed
      const det = r.locator('details'); if (await det.count()) await det.first().locator('summary').click();
      found[who] = (await r.innerText()).replace(/\s+/g, ' ');
    }
    assert(found.Maya && found.Chris && !found.Sana && n === 2, 'digests for ' + Object.keys(found) + ' n=' + n);
    const ev = [];
    for (const r of rows) {
      const first = r.name.split(' ')[0];
      const body = found[first];
      const re = new RegExp(`/${r.slug}\\b[^/]*?${r.clicks} click`);
      assert(body.includes('/' + r.slug) && re.test(body), `${first}'s digest should list /${r.slug} with ${r.clicks} clicks, ${r.scans} scans: ${body.slice(0, 600)}`);
      if (r.scans) assert(new RegExp(`/${r.slug}\\b[^/]*?${r.scans} scan`).test(body), 'scans for ' + r.slug);
      ev.push(`/${r.slug} (${first}) ${r.clicks} clicks, ${r.scans} scans`);
    }
    return `Clock set to ${mon} 08:00 ${TZ} (next Monday); Run daily job now -> 2 digests in Outbox: Maya "${found.Maya.match(/Your links last week[^)]*?clicks(, \d+ scans)?/)[0]}", Chris "${found.Chris.match(/Your links last week[^)]*?clicks(, \d+ scans)?/)[0]}"; none for Sana. Each body lists the link counts from the click log for ${addDays(mon, -7)} to ${addDays(mon, -1)}: ${ev.join('; ')}.`;
  } },
  { phase: P, text: "Changing /flyer's destination to another domain asks for confirmation because it was scanned in the last 30 days.", fn: async ({ page }) => {
    await signInAs(page, 'Chris');
    await go(page, '/admin/links/lnk_flyer/edit');
    await page.locator('form[data-link-form] input[name=base_url]').fill('https://events.example.org/q4-demo');
    await save(page);
    const t = await mainText(page);
    const m = t.match(/This link is in a QR code that was scanned (\d+) times in the last 30 days\./);
    assert(m, 'no confirmation: ' + t.slice(0, 500));
    const scans = q("select count(*) n from clicks where link_id='lnk_flyer' and kind='scan' and counted and at >= ?", new Date(Date.now() - 40 * 864e5).toISOString())[0].n;
    // not changed yet
    const before = q("select destination_url from links where id='lnk_flyer'")[0].destination_url;
    assert(before.startsWith('https://northwind.example/demo'), 'changed without confirmation: ' + before);
    await submitAndWait(page, page.getByRole('button', { name: 'Yes, change the destination' }));
    const after = q("select destination_url from links where id='lnk_flyer'")[0].destination_url;
    assert(after.startsWith('https://events.example.org/q4-demo'), 'after confirm ' + after);
    return `As Chris, saving /flyer with base URL https://events.example.org/q4-demo showed "${m[0]}" and left the destination at ${before}; pressing "Yes, change the destination" saved ${after}.`;
  } },
  { phase: P, text: 'Archiving /flyer makes it return the 404 page; links with counted clicks have no Delete action, and a direct delete request is refused.', fn: async ({ page, browser }) => {
    await go(page, '/admin/links/lnk_flyer');
    await submitAndWait(page, page.getByRole('button', { name: 'Archive link' }));
    const v = await visitorPage(browser);
    const o = await openShort(v, '/flyer');
    const s = await openShort(v, '/flyer?qr=1');
    assert(o.first.status === 404 && o.text.includes("This link doesn't exist.") && s.first.status === 404, '404 ' + JSON.stringify(o.first) + o.text);
    await signInAs(page, 'Maya');
    const used = ['lnk_spring', 'lnk_spring_li', 'lnk_flyer', 'lnk_q4_podcast', 'lnk_webinar_may'];
    const del = [];
    for (const id of used) {
      await go(page, '/admin/links/' + id);
      const n = await page.getByRole('button', { name: /^Delete/ }).count() + await page.getByRole('link', { name: /^Delete/ }).count();
      del.push(n);
    }
    await go(page, '/admin/links');
    const listDel = await page.locator('main table').getByText(/^Delete$/).count();
    assert(del.every((n) => n === 0) && listDel === 0, 'delete actions ' + del + ' list ' + listDel);
    const csrf = await page.locator('input[name=_csrf]').first().inputValue();
    const r1 = await apiAs(page, 'POST', '/admin/links/lnk_spring/delete', { form: { _csrf: csrf } });
    const r2 = await apiAs(page, 'DELETE', '/admin/links/lnk_spring', { headers: { 'x-csrf-token': csrf } });
    const still = q("select status from links where id='lnk_spring'");
    assert(r1.status >= 400 && r2.status >= 400 && still.length === 1, `delete ${r1.status} ${r2.status} rows ${still.length}`);
    return `Chris archived /flyer; a visitor opening /flyer and /flyer?qr=1 got 404 "${o.text.slice(0, 40)}". As Maya (admin), the Link pages of the five seed links and the Links list show no Delete action. Direct POST /admin/links/lnk_spring/delete returned ${r1.status} ("${(r1.raw.match(/role="alert"[^>]*>([^<]*)</) || [, r1.body.slice(0, 80)])[1].trim()}") and DELETE returned ${r2.status}; /spring is still in the database (${still[0].status}).`;
  } },
];

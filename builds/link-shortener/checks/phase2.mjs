import { go, text, mainText, assert, submitAndWait, signInAs, linkRow, apiAs, BASE } from './lib.mjs';
import { linksCounts, save } from './common.mjs';
import { visitorPage, openShort, rawGet, q, decodeQr, sleep, DB } from './visitor.mjs';
import fs from 'node:fs';
const P = 2;
const SPRING = 'https://northwind.example/pricing?utm_source=newsletter&utm_medium=email&utm_campaign=spring-sale-2026';
let vis; // the same visitor across checks 1-2
export const checks = [
  { phase: P, text: "Opening /spring returns a 302 to the full pricing URL with its UTM parameters, and /spring's count goes from 342 to 343.", fn: async ({ page, browser }) => {
    await signInAs(page, 'Maya');
    const before = (await linksCounts(page, 'spring')).clicks;
    vis = await visitorPage(browser);
    const o = await openShort(vis, '/spring');
    assert(o.first.status === 302 && o.first.location === SPRING, 'redirect ' + JSON.stringify(o.first));
    assert(o.finalUrl === SPRING, 'landed ' + o.finalUrl);
    const after = (await linksCounts(page, 'spring')).clicks;
    assert(before === 342 && after === 343, `count ${before} -> ${after}`);
    return `A visitor browser opened ${BASE}/spring: ${o.first.status} with Location ${o.first.location}, and the browser went on to load that URL; Maya's Links row for /spring went from ${before} to ${after} clicks.`;
  } },
  { phase: P, text: 'Opening it again within 30 seconds still redirects, but the count stays at 343; a request with the user agent "Slackbot-LinkExpanding 1.0" is recorded as a preview and not counted.', fn: async ({ page, browser }) => {
    const t0 = Date.now();
    const o = await openShort(vis, '/spring');
    assert(o.first.status === 302 && o.finalUrl === SPRING, 'second open redirect ' + JSON.stringify(o.first));
    const c1 = (await linksCounts(page, 'spring')).clicks;
    assert(c1 === 343, 'count after repeat ' + c1);
    const slack = await visitorPage(browser, 'Slackbot-LinkExpanding 1.0');
    const r = await rawGet(slack.context(), '/spring', { 'user-agent': 'Slackbot-LinkExpanding 1.0' });
    assert(r.status === 302 && r.location === SPRING, 'slack redirect ' + r.status);
    const c2 = (await linksCounts(page, 'spring')).clicks;
    assert(c2 === 343, 'count after slackbot ' + c2);
    const rows = q("select kind, counted from clicks where link_id=(select id from links where slug='spring') order by at desc, rowid desc limit 3");
    assert(rows[0].kind === 'preview' && !rows[0].counted, 'latest row ' + JSON.stringify(rows));
    assert(rows[1].kind === 'click' && !rows[1].counted && rows[2].kind === 'click' && rows[2].counted, 'repeat rows ' + JSON.stringify(rows));
    return `Same visitor reopened /spring ${Math.round((Date.now() - t0) / 1000)} s later: 302 to the pricing URL, Links still 343. Slackbot-LinkExpanding 1.0 got 302; Links still 343. Latest click rows for /spring: ${rows.map((x) => `${x.kind}/${x.counted ? 'counted' : 'not counted'}`).join(', ')}.`;
  } },
  { phase: P, text: "/flyer's QR code downloads as SVG and PNG and encodes the short link with ?qr=1; opening that address redirects without qr=1 and takes the scans from 57 to 58.", fn: async ({ page, browser }) => {
    await go(page, '/admin/links');
    await linkRow(page, 'flyer').locator('a').first().click().catch(() => {});
    await go(page, '/admin/links/lnk_flyer');
    const dl = async (name) => {
      const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name }).click()]);
      const f = '/tmp/ls-' + d.suggestedFilename(); await d.saveAs(f); return f;
    };
    const svgF = await dl('Download SVG'); const pngF = await dl(/Download PNG/);
    const png = fs.readFileSync(pngF);
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    assert(w === 1024 && h === 1024, 'png size ' + w + 'x' + h);
    const vPng = decodeQr(pngF);
    // render the SVG in the browser and decode a screenshot of it
    const sp = await browser.newPage({ viewport: { width: 700, height: 700 } });
    await sp.setContent(`<body style="margin:0;background:#fff"><img src="data:image/svg+xml;base64,${fs.readFileSync(svgF).toString('base64')}" style="width:600px;height:600px;margin:50px"></body>`);
    await sp.screenshot({ path: '/tmp/ls-svg-render.png' }); await sp.close();
    const vSvg = decodeQr('/tmp/ls-svg-render.png');
    const target = 'https://go.northwind.example/flyer?qr=1';
    assert(vPng === target && vSvg === target, `decoded png "${vPng}" svg "${vSvg}"`);
    const before = (await linksCounts(page, 'flyer')).scans;
    const v = await visitorPage(browser);
    const o = await openShort(v, '/flyer?qr=1');
    const want = 'https://northwind.example/demo?utm_source=print&utm_medium=qr&utm_campaign=q4-launch';
    assert(o.first.status === 302 && o.first.location === want && !o.finalUrl.includes('qr=1'), 'scan redirect ' + JSON.stringify(o.first));
    const after = (await linksCounts(page, 'flyer')).scans;
    assert(before === 57 && after === 58, `scans ${before} -> ${after}`);
    return `Link page downloads ${svgF.split('/').pop()} and ${pngF.split('/').pop()} (${w}x${h}); OpenCV decodes both to ${target}. Opening /flyer?qr=1 gave 302 to ${o.first.location} (no qr=1) and /flyer scans went ${before} -> ${after}.`;
  } },
  { phase: P, text: '/webinar-may redirects to https://northwind.example and is recorded as expired; /nothing-here returns a 404 page with a link to the main site; / redirects to the main site.', fn: async ({ page, browser }) => {
    const v = await visitorPage(browser);
    const w = await openShort(v, '/webinar-may');
    assert(w.first.status === 302 && /^https:\/\/northwind\.example\/?$/.test(w.first.location), 'webinar ' + JSON.stringify(w.first));
    const row = q("select kind, counted from clicks where link_id=(select id from links where slug='webinar-may') order by at desc, rowid desc limit 1")[0];
    assert(row.kind === 'expired' && !row.counted, 'webinar row ' + JSON.stringify(row));
    const n = await openShort(v, '/nothing-here');
    assert(n.first.status === 404 && n.text.includes("This link doesn't exist."), '404 ' + n.first.status + ' ' + n.text);
    const href = await v.locator('a[href^="https://northwind.example"]').first().getAttribute('href');
    const r = await openShort(v, '/');
    assert(r.first.status === 302 && /^https:\/\/northwind\.example\/?$/.test(r.first.location), 'root ' + JSON.stringify(r.first));
    return `/webinar-may: 302 to ${w.first.location}, newest click row kind=${row.kind}, not counted. /nothing-here: 404 page "${n.text.slice(0, 80)}" linking to ${href}. /: 302 to ${r.first.location}.`;
  } },
  { phase: P, text: "Changing /spring-li's destination records the old and new URLs in its history, and the next click goes to the new destination.", fn: async ({ page, browser }) => {
    await go(page, '/admin/links/lnk_spring_li/edit');
    const oldDest = 'https://northwind.example/pricing?utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a';
    await page.locator('form[data-link-form] input[name=base_url]').fill('https://northwind.example/pricing/teams');
    await save(page);
    await go(page, '/admin/links/lnk_spring_li');
    const hist = (await page.locator('main section', { hasText: 'Change history' }).innerText()).replace(/\s+/g, ' ');
    const newDest = 'https://northwind.example/pricing/teams?utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a';
    assert(hist.includes(oldDest) && hist.includes(newDest), 'history: ' + hist);
    const v = await visitorPage(browser);
    const o = await openShort(v, '/spring-li');
    assert(o.first.status === 302 && o.first.location === newDest, 'next click ' + JSON.stringify(o.first));
    return `Maya changed /spring-li's base URL to /pricing/teams. Its change history now shows: "${hist.slice(0, 400)}". The next click got 302 to ${o.first.location}.`;
  } },
  { phase: P, text: 'No IP address is stored anywhere in the database.', fn: async ({ page, browser }) => {
    const v = await visitorPage(browser);
    const fake = '203.0.113.77';
    await rawGet(v.context(), '/spring', { 'x-forwarded-for': fake, 'x-real-ip': fake, 'user-agent': 'Mozilla/5.0 IPcheck' });
    await rawGet(v.context(), '/flyer?qr=1', { 'x-forwarded-for': fake, 'user-agent': 'Mozilla/5.0 IPcheck' });
    await sleep(500);
    const ipRe = /\b(?:\d{1,3}\.){3}\d{1,3}\b|::1\b|::ffff:/;
    const tables = q("select name from sqlite_master where type='table'").map((t) => t.name);
    const hits = [];
    let cells = 0;
    for (const t of tables) for (const row of q(`select * from "${t}"`)) for (const [k, val] of Object.entries(row)) {
      cells++;
      if (typeof val === 'string' && (ipRe.test(val) || val.includes(fake))) hits.push(`${t}.${k}=${val.slice(0, 60)}`);
    }
    const files = [DB, DB + '-wal', DB + '-journal'].filter((f) => fs.existsSync(f));
    const raw = files.map((f) => fs.readFileSync(f).toString('latin1')).join('');
    const rawHits = ['127.0.0.1', fake, '::ffff:127'].filter((s) => raw.includes(s));
    const ignorable = hits.filter((h) => !/^(events|links|link_changes|notifications|settings)\./.test(h));
    assert(hits.length === 0 && rawHits.length === 0, 'IP-like values: ' + hits.join('; ') + ' raw: ' + rawHits.join(','));
    const cols = q('pragma table_info(clicks)').map((c) => c.name).join(', ');
    return `After visits from 127.0.0.1 with X-Forwarded-For ${fake}, scanned ${tables.length} tables (${cells} cells) and the raw database files: no IP-address-shaped value. Click columns: ${cols}.`;
  } },
];

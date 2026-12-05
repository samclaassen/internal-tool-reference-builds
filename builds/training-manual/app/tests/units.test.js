'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { addDays, daysBetween, fmtDate, localDate, isYmd } = require('../src/dates');
const { dueDateFor } = require('../src/model');
const { renderMarkdown, videoEmbed } = require('../src/markdown');

test('R1 due date: assignment date + due_days, or start date + due_days for later starters', () => {
  assert.equal(dueDateFor('2026-10-12', '2026-10-12', 14), '2026-10-26'); // Eli, Espresso basics
  assert.equal(dueDateFor('2026-10-12', '2026-10-12', 7), '2026-10-19'); // Eli, Opening checklist
  assert.equal(dueDateFor('2026-10-15', '2025-01-01', 14), '2026-10-29'); // Dev gains Roaster today
  assert.equal(dueDateFor('2026-10-15', '2026-11-02', 7), '2026-11-09'); // starts later
});

test('date helpers', () => {
  assert.equal(addDays('2026-10-15', 11), '2026-10-26');
  assert.equal(addDays('2026-10-15', -44), '2026-09-01');
  assert.equal(daysBetween('2026-10-15', '2026-10-24'), 9);
  assert.equal(fmtDate('2026-10-26', '2026-10-15'), 'Oct 26');
  assert.equal(fmtDate('2025-12-01', '2026-10-15'), 'Dec 1, 2025');
  assert.equal(localDate(new Date('2026-10-16T02:00:00Z'), 'America/New_York'), '2026-10-15');
  assert.ok(isYmd('2026-02-28'));
  assert.ok(!isYmd('2026-02-30'));
});

test('markdown escapes HTML and renders the supported subset', () => {
  const html = renderMarkdown('# Title\n\nSome **bold** and *italic* <script>alert(1)</script>\n\n- one\n- two\n\n1. first\n2. second');
  assert.ok(html.includes('<h3>Title</h3>'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<em>italic</em>'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<ul><li>one</li><li>two</li></ul>'));
  assert.ok(html.includes('<ol><li>first</li><li>second</li></ol>'));
});

test('markdown images and links allow only safe URLs', () => {
  const html = renderMarkdown('![machine](/uploads/a_b_c.png) [guide](https://example.com/x_y) [bad](javascript:alert(1))');
  assert.ok(html.includes('<img src="/uploads/a_b_c.png" alt="machine"'));
  assert.ok(html.includes('<a href="https://example.com/x_y"'));
  assert.ok(!html.includes('href="javascript'));
});

test('video links on their own line become embeds (YouTube, Vimeo, Loom)', () => {
  assert.equal(videoEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  assert.equal(videoEmbed('https://youtu.be/dQw4w9WgXcQ'), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  assert.equal(videoEmbed('https://vimeo.com/123456789'), 'https://player.vimeo.com/video/123456789');
  assert.equal(videoEmbed('https://www.loom.com/share/abc123def'), 'https://www.loom.com/embed/abc123def');
  assert.equal(videoEmbed('https://example.com/video'), null);
  assert.ok(renderMarkdown('Watch:\n\nhttps://youtu.be/dQw4w9WgXcQ').includes('<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"'));
});

test('signature names match ignoring case and extra spaces', () => {
  const { namesMatch, WRONG_NAME } = require('../src/policy');
  assert.equal(namesMatch('ben ortiz', 'Ben Ortiz'), true);
  assert.equal(namesMatch('  BEN   ORTIZ ', 'Ben Ortiz'), true);
  assert.equal(namesMatch('Ben O.', 'Ben Ortiz'), false);
  assert.equal(namesMatch('BenOrtiz', 'Ben Ortiz'), false);
  assert.equal(WRONG_NAME('Ben Ortiz'), 'Type your full name as it appears in the app: Ben Ortiz.');
});

test('email texts match section 10', () => {
  const emails = require('../src/emails');
  const a = emails.assigned({ person: { name: 'Eli Moss' }, subject: { id: 's_espresso', title: 'Espresso basics', kind: 'process' }, dueOn: '2026-10-26', today: '2026-10-12', company: 'Harbor Coffee Roasters', baseUrl: 'http://x' });
  assert.equal(a.subject, 'New training: Espresso basics (due Oct 26)');
  assert.ok(a.body.includes('http://x/subjects/s_espresso'));
  const r = emails.resign({ person: { name: 'Ben Ortiz' }, subject: { id: 's_cash', title: 'Cash handling policy' }, version: 3, changeNote: 'Refunds.', dueOn: '2026-10-21', today: '2026-10-14', company: 'Harbor', baseUrl: 'http://x' });
  assert.equal(r.subject, 'Please read and sign: Cash handling policy, version 3');
  assert.ok(r.body.includes('What changed: Refunds.'));
});

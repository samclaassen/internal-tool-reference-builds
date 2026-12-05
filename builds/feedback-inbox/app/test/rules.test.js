import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDollarsToCents, formatCents, centsToDollarInput, normalizeDomains, validateCustomerFields, parseCsv,
  previewCustomerImport, validatePersonFields, validateSettingsFields, renderTemplate, isValidEmail, AppError,
} from '../src/rules.js';
import { SEED_TEMPLATE } from '../src/seed.js';

const noExisting = { customers: [], domainOwner: new Map() };

test('parseDollarsToCents converts dollars to integer cents', () => {
  assert.equal(parseDollarsToCents('2400'), 240000);
  assert.equal(parseDollarsToCents('$2,400'), 240000);
  assert.equal(parseDollarsToCents('75'), 7500);
  assert.equal(parseDollarsToCents('75.5'), 7550);
  assert.equal(parseDollarsToCents('0.99'), 99);
  assert.equal(parseDollarsToCents(''), 0);
  assert.equal(parseDollarsToCents('0'), 0);
});

test('parseDollarsToCents refuses negatives, words and more than two decimals', () => {
  for (const bad of ['-5', 'abc', '1.234', '1e3', '$', '12 34']) {
    assert.throws(() => parseDollarsToCents(bad), AppError, bad);
  }
});

test('formatCents shows whole dollars without cents', () => {
  assert.equal(formatCents(240000), '$2,400');
  assert.equal(formatCents(392900), '$3,929');
  assert.equal(formatCents(7500), '$75');
  assert.equal(formatCents(7550), '$75.50');
  assert.equal(formatCents(0), '$0');
  assert.equal(centsToDollarInput(7550), '75.50');
  assert.equal(centsToDollarInput(120000), '1200');
});

test('normalizeDomains lowercases, strips "@", dedupes and rejects invalid entries', () => {
  assert.deepEqual(normalizeDomains('Acme.Example; @acme.io ;acme.example').domains, ['acme.example', 'acme.io']);
  assert.deepEqual(normalizeDomains(['bluebird.example', 'bluebird.io']).domains, ['bluebird.example', 'bluebird.io']);
  assert.deepEqual(normalizeDomains('').domains, []);
  assert.equal(normalizeDomains('lee@acme.example').errors.length, 1);
  assert.equal(normalizeDomains('not a domain!').errors.length, 3);
  assert.equal(normalizeDomains('localhost').errors.length, 1);
});

test('validateCustomerFields enforces name length 1 to 80 and MRR of 0 or more', () => {
  assert.deepEqual(validateCustomerFields({ name: '  Kestrel ', domains: 'kestrel.example', mrr: '1200' }),
    { name: 'Kestrel', domains: ['kestrel.example'], mrr_cents: 120000 });
  assert.throws(() => validateCustomerFields({ name: '   ', domains: '', mrr: '1' }), /Enter a customer name/);
  assert.throws(() => validateCustomerFields({ name: 'x'.repeat(81), domains: '', mrr: '1' }), /at most 80/);
  assert.throws(() => validateCustomerFields({ name: 'Ok', domains: '', mrr: '-1' }), /0 or more/);
});

test('parseCsv handles quotes, embedded commas, CRLF and blank lines', () => {
  const rows = parseCsv('name,domains,mrr\r\n"Olsen, & Co","olsen.example",149\r\n\r\n"Say ""hi""",,0\n');
  assert.deepEqual(rows, [['name', 'domains', 'mrr'], ['Olsen, & Co', 'olsen.example', '149'], ['Say "hi"', '', '0']]);
  assert.throws(() => parseCsv('name\n"open'), /never closed/);
});

test('import preview: the acceptance-check CSV shows both rows as ready', () => {
  const csv = 'name,domains,mrr\nKestrel,kestrel.example,1200\nBluebird,bluebird.example;bluebird.io,75';
  const p = previewCustomerImport(csv, noExisting);
  assert.equal(p.readyCount, 2);
  assert.equal(p.errorCount, 0);
  assert.deepEqual(p.rows.map((r) => [r.name, r.domains, r.mrr_cents, r.status]), [
    ['Kestrel', ['kestrel.example'], 120000, 'ready'],
    ['Bluebird', ['bluebird.example', 'bluebird.io'], 7500, 'ready'],
  ]);
});

test('import preview flags existing names, owned domains, duplicates within the file and bad values', () => {
  const existing = { customers: [{ id: 'c1', name: 'Acme Corp' }], domainOwner: new Map([['acme.example', 'Acme Corp']]) };
  const csv = [
    'Name,Domains,MRR',
    'acme corp,new.example,10',
    'Newco,acme.example,10',
    'Twin,twin.example,10',
    'Twin2,twin.example,10',
    'twin,other.example,10',
    'Money,money.example,lots',
    'Short,short.example',
  ].join('\n');
  const p = previewCustomerImport(csv, existing);
  const byLine = Object.fromEntries(p.rows.map((r) => [r.line, r]));
  assert.match(byLine[2].errors.join(), /A customer called Acme Corp already exists/);
  assert.match(byLine[3].errors.join(), /acme\.example already belongs to Acme Corp\./);
  assert.equal(byLine[4].status, 'ready');
  assert.match(byLine[5].errors.join(), /twin\.example is also on line 4/);
  assert.match(byLine[6].errors.join(), /twin is also on line 4/);
  assert.match(byLine[7].errors.join(), /MRR must be a dollar amount/);
  assert.match(byLine[8].errors.join(), /Expected 3 columns/);
  assert.equal(p.readyCount, 1);
});

test('import preview requires the header name,domains,mrr and at least one row', () => {
  assert.throws(() => previewCustomerImport('customer,domain,mrr\nA,a.example,1', noExisting), /header "name,domains,mrr"/);
  assert.throws(() => previewCustomerImport('name,domains,mrr\n', noExisting), /no customer rows/);
  assert.throws(() => previewCustomerImport('', noExisting), /empty/);
});

test('email validation and person fields', () => {
  assert.ok(isValidEmail('Priya@Acme.example'));
  assert.ok(!isValidEmail('priya@'));
  assert.ok(!isValidEmail('priya acme.example'));
  assert.deepEqual(validatePersonFields({ name: ' Lee  Ng ', email: 'LEE@Northwind.Example ' }), { name: 'Lee Ng', email: 'lee@northwind.example' });
  assert.throws(() => validatePersonFields({ name: '', email: 'a@b.example' }), /Enter a name/);
  assert.throws(() => validatePersonFields({ name: 'A', email: 'nope' }), /not a valid email/);
});

test('settings validation: company max 60, IANA time zone, template max 2,000 with known placeholders', () => {
  const ok = validateSettingsFields({ company_name: 'Northwind', time_zone: 'Europe/London', follow_up_template: SEED_TEMPLATE });
  assert.equal(ok.time_zone, 'Europe/London');
  assert.equal(validateSettingsFields({ company_name: 'N', time_zone: '', follow_up_template: 'Hi' }).time_zone, 'America/New_York');
  assert.throws(() => validateSettingsFields({ company_name: 'x'.repeat(61), time_zone: 'UTC', follow_up_template: 'Hi' }), /at most 60/);
  assert.throws(() => validateSettingsFields({ company_name: 'N', time_zone: 'Mars/Olympus', follow_up_template: 'Hi' }), /not a time zone/);
  assert.throws(() => validateSettingsFields({ company_name: 'N', time_zone: 'UTC', follow_up_template: ' ' }), /Enter the follow-up template/);
  assert.throws(() => validateSettingsFields({ company_name: 'N', time_zone: 'UTC', follow_up_template: 'x'.repeat(2001) }), /at most 2,000/);
  assert.throws(() => validateSettingsFields({ company_name: 'N', time_zone: 'UTC', follow_up_template: 'Hi {first_name}' }), /\{first_name\} is not a placeholder/);
});

test('renderTemplate fills the three placeholders', () => {
  assert.equal(
    renderTemplate(SEED_TEMPLATE, { contact_first_name: 'Ella', theme_name: 'CSV export', company_name: 'Northwind' }),
    "Hi Ella, you asked us about CSV export. It's now live. Thanks for telling us, it helped us decide. The Northwind team",
  );
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/rules');

const utm = { source: 'newsletter', medium: 'email', campaign: 'spring-sale-2026' };

test('section 6 example 1: Newsletter preset on /pricing', () => {
  const { destination, warnings } = R.buildDestination('https://northwind.example/pricing', utm);
  assert.equal(destination, 'https://northwind.example/pricing?utm_source=newsletter&utm_medium=email&utm_campaign=spring-sale-2026');
  assert.deepEqual(warnings, []);
});

test('section 6 example 2: other params stay, fragment stays at the end, content lowercased', () => {
  const base = R.normalizeBaseUrl('https://northwind.example/demo?ref=partner#form').url;
  const { destination } = R.buildDestination(base, { source: 'linkedin', medium: 'paid-social', campaign: 'spring-sale-2026', content: 'Carousel A' });
  assert.equal(destination, 'https://northwind.example/demo?ref=partner&utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a#form');
});

test('UTM order is source, medium, campaign, term, content', () => {
  const { destination } = R.buildDestination('https://x.example/a?b=1', { ...utm, term: 'Cloud CRM', content: 'Hero Image' });
  assert.equal(destination, 'https://x.example/a?b=1&utm_source=newsletter&utm_medium=email&utm_campaign=spring-sale-2026&utm_term=cloud-crm&utm_content=hero-image');
});

test('existing UTM parameters are replaced with a warning; others keep their place', () => {
  const { destination, warnings } = R.buildDestination('https://x.example/p?a=1&utm_source=twitter&b=2&UTM_Medium=x', utm);
  assert.equal(destination, 'https://x.example/p?a=1&b=2&utm_source=newsletter&utm_medium=email&utm_campaign=spring-sale-2026');
  assert.deepEqual(warnings, ['This URL already has UTM tags; they will be replaced.']);
});

test('values are lowercased and spaces become hyphens', () => {
  assert.equal(R.normalizeUtmValue('  Carousel   A '), 'carousel-a');
  assert.equal(R.normalizeUtmValue('LinkedIn'), 'linkedin');
});

test('R2: javascript: and other schemes are refused', () => {
  assert.deepEqual(R.normalizeBaseUrl('javascript:alert(1)'), { error: 'Links must start with http:// or https://.' });
  assert.equal(R.normalizeBaseUrl('ftp://files.example/x').error, 'Links must start with http:// or https://.');
  assert.equal(R.normalizeBaseUrl('mailto:a@b.example').error, 'Links must start with http:// or https://.');
  assert.equal(R.normalizeBaseUrl('data:text/html,hi').error, 'Links must start with http:// or https://.');
});

test('section 13: no scheme gets https://, spaces are encoded, unparseable is refused', () => {
  assert.equal(R.normalizeBaseUrl('northwind.example/pricing').url, 'https://northwind.example/pricing');
  assert.equal(R.normalizeBaseUrl('  northwind.example/my page ').url, 'https://northwind.example/my%20page');
  assert.equal(R.normalizeBaseUrl('localhost:3000/x').url, 'https://localhost:3000/x');
  assert.equal(R.normalizeBaseUrl('//northwind.example/a').url, 'https://northwind.example/a');
  assert.equal(R.normalizeBaseUrl('http://northwind.example').url, 'http://northwind.example/');
  assert.ok(R.normalizeBaseUrl('hello world').error);
  assert.ok(R.normalizeBaseUrl('https://').error);
  assert.ok(R.normalizeBaseUrl('').error);
});

test('R1: slug format and reserved words', () => {
  assert.equal(R.slugFormatError('spring'), null);
  assert.equal(R.slugFormatError('admin'), 'admin is a reserved word. Choose another slug.');
  for (const w of R.RESERVED_SLUGS) assert.match(R.slugFormatError(w), /reserved/);
  assert.equal(R.slugFormatError('ab'), 'Slugs must be 3 to 50 characters.');
  assert.equal(R.slugFormatError('a'.repeat(51)), 'Slugs must be 3 to 50 characters.');
  assert.equal(R.slugFormatError('a'.repeat(50)), null);
  assert.equal(R.slugFormatError('with_underscore'), 'Slugs can use only lowercase letters, digits and hyphens.');
  assert.equal(R.normalizeSlug('/Spring/'), 'spring');
});

test('slug suggested from the title and next free suggestion', () => {
  assert.equal(R.slugFromTitle('Spring Sale – Pricing!'), 'spring-sale-pricing');
  assert.equal(R.slugFromTitle('Café Démo'), 'cafe-demo');
  assert.equal(R.slugFromTitle('!!'), '');
  assert.equal(R.slugFromTitle('x'.repeat(80)).length, 50);
  const taken = new Set(['spring', 'spring-2']);
  assert.equal(R.nextFreeSlug('spring', (s) => taken.has(s)), 'spring-3');
  assert.equal(R.nextFreeSlug('a'.repeat(50), () => false), 'a'.repeat(48) + '-2');
});

test('R2: allowed destination domains include subdomains', () => {
  assert.equal(R.hostAllowed('northwind.example', []), true);
  assert.equal(R.hostAllowed('northwind.example', ['northwind.example']), true);
  assert.equal(R.hostAllowed('docs.northwind.example', ['northwind.example']), true);
  assert.equal(R.hostAllowed('evilnorthwind.example', ['northwind.example']), false);
  assert.equal(R.hostAllowed('other.example', ['northwind.example']), false);
});

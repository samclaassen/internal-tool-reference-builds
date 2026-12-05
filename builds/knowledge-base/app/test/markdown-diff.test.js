// R16 Markdown display and the Compare diff (section 7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/markdown.js';
import { diffLines } from '../src/diff.js';

test('paragraphs and line breaks', () => {
  assert.equal(renderMarkdown('One\nTwo\n\nThree'), '<p>One<br>\nTwo</p>\n<p>Three</p>');
});

test('bold, italics and inline code', () => {
  assert.equal(renderMarkdown('**Bold** and *it* and _also_ and `a <b> *c*`'),
    '<p><strong>Bold</strong> and <em>it</em> and <em>also</em> and <code>a &lt;b&gt; *c*</code></p>');
  assert.equal(renderMarkdown('snake_case_name stays'), '<p>snake_case_name stays</p>');
});

test('bulleted and numbered lists', () => {
  assert.equal(renderMarkdown('Steps:\n- one\n- **two**\n\n1. first\n2. second'),
    '<p>Steps:</p>\n<ul><li>one</li><li><strong>two</strong></li></ul>\n<ol><li>first</li><li>second</li></ol>');
});

test('http and https links only', () => {
  assert.equal(renderMarkdown('[Tailscale](https://tailscale.com/download) or https://example.com/a.'),
    '<p><a href="https://tailscale.com/download" rel="noopener noreferrer">Tailscale</a> or <a href="https://example.com/a" rel="noopener noreferrer">https://example.com/a</a>.</p>');
  assert.equal(renderMarkdown('[bad](javascript:alert(1))'), '<p>[bad](javascript:alert(1))</p>');
  assert.equal(renderMarkdown('tailscale.com/download'), '<p>tailscale.com/download</p>');
});

test('raw HTML is shown as text', () => {
  const out = renderMarkdown('<script>alert("x")</script>\n<b onclick="x">hi</b> [x](https://e.com/"onmouseover=")');
  assert.doesNotMatch(out, /<script|<b |onclick="/);
  assert.match(out, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.doesNotMatch(out, /href="[^"]*"onmouseover/);
});

test('diff: removed lines "-", added lines "+", unchanged " "', () => {
  const v1 = 'Install Cisco AnyConnect from the Self Service app.\nSign in with your company email and password.';
  const v2 = "Install Tailscale from tailscale.com/download.\nSign in with your company Google account.\nIf your laptop isn't listed, message Ben Cho.";
  assert.deepEqual(diffLines(v1, v2).map((l) => l.op + l.line), [
    '-Install Cisco AnyConnect from the Self Service app.',
    '-Sign in with your company email and password.',
    '+Install Tailscale from tailscale.com/download.',
    '+Sign in with your company Google account.',
    "+If your laptop isn't listed, message Ben Cho.",
  ]);
  assert.deepEqual(diffLines('a\nb\nc', 'a\nx\nc\nd').map((l) => l.op + l.line), [' a', '-b', '+x', ' c', '+d']);
  assert.deepEqual(diffLines('', 'a').map((l) => l.op + l.line), ['+a']);
});

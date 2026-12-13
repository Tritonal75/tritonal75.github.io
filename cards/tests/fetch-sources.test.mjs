import test from 'node:test';
import assert from 'node:assert/strict';
import { embeddedText, looksLikeErrorPage, pageText } from '../tools/fetch-sources.mjs';

test('pageText keeps visible text and drops scripts, styles and repeats', () => {
  const html = `
    <style>.a { color: red }</style>
    <script>var hidden = "do not show";</script>
    <h1>Blue Cash &amp; More&reg;</h1>
    <p>Earn 6% Cash Back at U.S. supermarkets</p>
    <p>Earn 6% Cash Back at U.S. supermarkets</p>
    <ul><li>Annual fee &#36;95</li><li>Second&nbsp;item here</li></ul>`;
  assert.equal(
    pageText(html),
    ['Blue Cash & More®', 'Earn 6% Cash Back at U.S. supermarkets', 'Annual fee $95', 'Second item here'].join('\n'),
  );
});

test('embeddedText pulls sentences out of script data and drops machine values', () => {
  const html = `<script>window.__DATA__ = {"id":"abc123","url":"https://example.com/x",
    "title":"Earn 5X points on flights booked directly","body":"\\u003cp\\u003eUp to $500,000 per calendar year\\u003c/p\\u003e"};</script>`;
  const lines = embeddedText(html).split('\n');
  assert.ok(lines.includes('Earn 5X points on flights booked directly'));
  assert.ok(lines.includes('Up to $500,000 per calendar year'));
  assert.ok(!lines.some((line) => line.includes('abc123') || line.includes('example.com')));
});

test('looksLikeErrorPage reads the title and headings only', () => {
  assert.equal(looksLikeErrorPage('<title>Page Not Found | Bank</title><p>Hello</p>'), true);
  assert.equal(looksLikeErrorPage('<title>Card</title><h1>Sorry, we couldn&#39;t find what you&#39;re looking for.</h1>'), true);
  // Card terms use the same words in their fine print; that must not count.
  assert.equal(
    looksLikeErrorPage('<title>Travel Card</title><h1>Travel Card</h1><p>Old benefits are no longer available.</p>'),
    false,
  );
});

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

import { emptyState, exportBackup, parseBackup } from '../js/store.js';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const readJson = (path) => JSON.parse(read(path));
const catalog = {
  categories: readJson('data/categories.json').categories,
  currencies: readJson('data/currencies.json').currencies,
  cards: readJson('data/index.json').cards.map((id) => readJson(`data/cards/${id}.json`)),
};

const shell = [...read('sw.js').match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

test('the offline list names every script and stylesheet, and nothing that is missing', () => {
  for (const dir of ['js', 'css']) {
    for (const file of readdirSync(new URL(dir, root))) {
      assert.ok(shell.includes(`${dir}/${file}`), `${dir}/${file} is not in the service worker's SHELL list`);
    }
  }
  for (const path of shell.filter((p) => p !== './')) {
    assert.ok(existsSync(new URL(path, root)), `SHELL lists ${path}, which does not exist`);
  }
});

test('the manifest and page point at files that exist', () => {
  const manifest = readJson('manifest.webmanifest');
  assert.equal(manifest.display, 'standalone');
  // Relative, so the app installs correctly from the /cards/ folder.
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  for (const icon of manifest.icons) assert.ok(existsSync(new URL(icon.src, root)), icon.src);
  assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512' && !icon.purpose));
  for (const [, href] of read('index.html').matchAll(/(?:href|src)="([^"#]+)"/g)) {
    assert.ok(existsSync(new URL(href, root)), `index.html links to ${href}, which does not exist`);
  }
});

test('a backup restores exactly what was saved', () => {
  const state = {
    ...emptyState(),
    wallet: ['amex-platinum', 'td-cash'],
    openDates: { 'td-cash': '2024-03-15' },
    selections: { 'td-cash': ['gas', 'dining'] },
    valuations: { amex_mr: 1.6 },
    creditUse: { 'amex-platinum': { resy: { '2026-Q04': true } } },
  };
  assert.deepEqual(parseBackup(exportBackup(state, '2026-12-13'), catalog), state);
});

test('a backup is cleaned against the catalogue when restored', () => {
  const text = JSON.stringify({ app: 'card-picker', version: 1, state: { wallet: ['td-cash', 'removed-card'] } });
  assert.deepEqual(parseBackup(text, catalog).wallet, ['td-cash']);
});

test('files that are not backups are refused with a plain message', () => {
  for (const text of ['', 'hello', '[]', '{}', '{"app":"other","version":1,"state":{}}', '{"app":"card-picker","version":1}']) {
    assert.throws(() => parseBackup(text, catalog), /not a Card Picker backup/, text);
  }
  assert.throws(() => parseBackup('{"app":"card-picker","version":2,"state":{}}', catalog), /newer version/);
});

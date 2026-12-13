import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { describeEarnRates, describeEarned, describeFees, explainResult, formatDollars } from '../js/explain.js';
import { evaluateCard } from '../js/engine.js';
import { STORAGE_KEY, emptyState, loadState, normalizeState, saveState } from '../js/store.js';

const readJson = (path) => JSON.parse(readFileSync(new URL(`../data/${path}`, import.meta.url), 'utf8'));
const catalog = {
  categories: readJson('categories.json').categories,
  currencies: readJson('currencies.json').currencies,
  cards: readJson('index.json').cards.map((id) => readJson(`cards/${id}.json`)),
};
const card = (id) => catalog.cards.find((c) => c.id === id);

function fakeStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
}

test('state survives a save and load', () => {
  const state = {
    wallet: ['td-cash', 'amex-blue-cash-preferred'],
    openDates: { 'td-cash': '2024-03-15' },
    selections: { 'td-cash': ['gas', 'dining'] },
    capSpend: { 'amex-blue-cash-preferred': { groceries: 1200 } },
    valuations: { amex_mr: 1.6 },
    creditUse: { 'amex-platinum': { resy: { '2026-Q04': true }, 'global-entry': { last: '2026-12-13' } } },
  };
  const storage = fakeStorage();
  assert.equal(saveState(storage, state), true);
  assert.deepEqual(loadState(storage, catalog), state);
});

test('missing, corrupt or blocked storage gives a fresh state', () => {
  assert.deepEqual(loadState(fakeStorage(), catalog), emptyState());
  assert.deepEqual(loadState(fakeStorage({ [STORAGE_KEY]: '{not json' }), catalog), emptyState());
  assert.deepEqual(loadState(fakeStorage({ [STORAGE_KEY]: '[1,2]' }), catalog), emptyState());
  const blocked = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  };
  assert.deepEqual(loadState(blocked, catalog), emptyState());
  assert.equal(saveState(blocked, emptyState()), false);
});

test('saved data that no longer matches the catalogue is dropped', () => {
  const state = normalizeState(
    {
      wallet: ['td-cash', 'td-cash', 'a-card-that-was-removed', 42],
      openDates: { 'td-cash': 'yesterday', 'amex-platinum': '2023-13-45', 'chase-united-explorer': '2022-06-01' },
      selections: { 'td-cash': ['gas', 'not-an-option'], 'amex-platinum': ['dining'] },
      capSpend: {
        'amex-blue-cash-preferred': { groceries: -5, streaming: 100, gone: 10 },
        'amex-blue-cash-everyday': { gas: 250, groceries: '300' },
      },
      valuations: { amex_mr: 0, delta_skymiles: 1.1, usd_cashback: 5, made_up: 2 },
      creditUse: {
        'amex-platinum': { resy: { '2026-Q04': true, '2026-Q03': 'yes' }, 'global-entry': { last: 'soon' }, gone: { x: true } },
        'not-a-card': { resy: { '2026-Q04': true } },
      },
    },
    catalog,
  );
  assert.deepEqual(state, {
    wallet: ['td-cash'],
    openDates: { 'chase-united-explorer': '2022-06-01' },
    selections: { 'td-cash': ['gas', null] },
    capSpend: { 'amex-blue-cash-everyday': { gas: 250 } },
    valuations: { delta_skymiles: 1.1 },
    creditUse: { 'amex-platinum': { resy: { '2026-Q04': true } } },
  });
});

test('explanations say how the return was reached', () => {
  const data = catalog;
  const platinum = evaluateCard(card('amex-platinum'), { categories: ['flights_direct'] }, data, { valuations: { amex_mr: 2 } });
  assert.deepEqual(explainResult(platinum, data), ['5X points at 2¢ each', '$500,000 left of the $500,000 a calendar year cap']);

  const used = evaluateCard(card('amex-blue-cash-preferred'), { categories: ['groceries'], abroad: true }, data);
  assert.deepEqual(explainResult(used, data), ['1% (base rate)', 'Less 2.7% foreign transaction fee']);

  const crossed = evaluateCard(card('amex-blue-cash-preferred'), { categories: ['groceries'], amount: 200 }, data, {
    capSpend: { 'amex-blue-cash-preferred': { groceries: 5900 } },
  });
  assert.deepEqual(explainResult(crossed, data), [
    '3.5%',
    'Crosses the $6,000 a year cap: $100 left at the full rate, the rest at 1%',
  ]);

  const exhausted = evaluateCard(card('amex-blue-cash-preferred'), { categories: ['groceries'] }, data, {
    capSpend: { 'amex-blue-cash-preferred': { groceries: 6000 } },
  });
  assert.deepEqual(explainResult(exhausted, data), ['1%', '$6,000 a year cap used up, now earning 1%']);

  const td = evaluateCard(card('td-cash'), { categories: ['dining'] }, data);
  assert.deepEqual(explainResult(td, data), ['3%', 'Your pick: Restaurants and dining']);
});

test('money is written the usual way', () => {
  assert.equal(formatDollars(6000), '$6,000');
  assert.equal(formatDollars(4.2), '$4.20');
  assert.equal(formatDollars(12.95), '$12.95');
  assert.equal(describeEarned(2.1, 200), 'About $4.20 back on $200');
  assert.equal(describeEarned(2, 200), 'About $4 back on $200');
  assert.equal(describeEarned(-1.7, 200), 'Costs about $3.40 on $200');
});

test('card summaries read correctly', () => {
  assert.equal(describeFees(card('amex-delta-skymiles-gold')), '$150 a year ($0 the first year), no foreign fee');
  assert.equal(describeFees(card('td-cash')), 'No annual fee, 3% foreign fee');
  assert.deepEqual(describeEarnRates(card('chase-marriott-bonvoy-boundless'), catalog), [
    '6X points on Marriott Bonvoy hotels',
    '3X points on Supermarkets and grocery stores, Gas stations, Restaurants and dining, up to $6,000 a year, then 2X points',
    '2X points on everything else',
  ]);
  assert.deepEqual(describeEarnRates(card('td-cash'), catalog), [
    '3% on a category you choose',
    '2% on a category you choose',
    '1% on everything else',
  ]);
});

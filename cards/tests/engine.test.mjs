import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { evaluateCard, expandCategories, rankCards, resolveSelections } from '../js/engine.js';

const readJson = (path) => JSON.parse(readFileSync(new URL(`../data/${path}`, import.meta.url), 'utf8'));

const data = {
  categories: readJson('categories.json').categories,
  currencies: readJson('currencies.json').currencies,
};
const wallet = readJson('index.json').cards.map((id) => readJson(`cards/${id}.json`));
const card = (id) => wallet.find((c) => c.id === id);

// Fixed valuations so the tests do not move when the default estimates change.
const valuations = { amex_mr: 2, delta_skymiles: 1.2, marriott_bonvoy: 0.7, united_mileageplus: 1.2 };
const state = (extra = {}) => ({ valuations, ...extra });

const rank = (purchase, extra) => rankCards(wallet, purchase, data, state(extra));
const resultFor = (results, id) => results.find((r) => r.cardId === id);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test('US groceries: Blue Cash Preferred wins at 6%', () => {
  const results = rank({ categories: ['groceries'] });
  assert.equal(results[0].cardId, 'amex-blue-cash-preferred');
  near(results[0].netReturnPct, 6);
  near(resultFor(results, 'amex-blue-cash-everyday').netReturnPct, 3);
  near(resultFor(results, 'amex-delta-skymiles-gold').netReturnPct, 2.4);
  near(resultFor(results, 'chase-marriott-bonvoy-boundless').netReturnPct, 2.1);
  near(resultFor(results, 'amex-platinum').netReturnPct, 2);
});

test('points are compared by value, not by multiplier', () => {
  // Boundless earns 3X on dining and Explorer 2X, but a United mile is worth more.
  const results = rank({ categories: ['dining'] });
  const boundless = resultFor(results, 'chase-marriott-bonvoy-boundless');
  const explorer = resultFor(results, 'chase-united-explorer');
  assert.equal(boundless.rate, 3);
  assert.equal(explorer.rate, 2);
  assert.ok(explorer.netReturnPct > boundless.netReturnPct);
});

test('a valuation override changes the ranking', () => {
  const results = rankCards(wallet, { categories: ['dining'] }, data, {
    valuations: { ...valuations, marriott_bonvoy: 1.5 },
  });
  assert.equal(results[0].cardId, 'chase-marriott-bonvoy-boundless');
  near(results[0].netReturnPct, 4.5);
});

test('default valuations apply when the user has set none', () => {
  const result = evaluateCard(card('amex-platinum'), { categories: ['dining'] }, data);
  const mr = data.currencies.find((c) => c.id === 'amex_mr');
  near(result.netReturnPct, mr.centsPerUnit);
});

test('a brand purchase also earns the category it implies', () => {
  assert.deepEqual([...expandCategories(['delta'], data.categories)].sort(), ['delta', 'flights_direct']);
  const results = rank({ categories: ['delta'] });
  // Platinum's 5X on direct flights beats Delta Gold's 2X on Delta purchases.
  assert.equal(results[0].cardId, 'amex-platinum');
  near(results[0].netReturnPct, 10);
  assert.equal(resultFor(results, 'amex-delta-skymiles-gold').rateId, 'delta');
});

test('a card takes its best matching rate when several apply', () => {
  const explorer = evaluateCard(card('chase-united-explorer'), { categories: ['united'] }, data, state());
  assert.equal(explorer.rateId, 'united');
  assert.equal(explorer.rate, 3);
});

test('headline loyalty multipliers are not counted', () => {
  const boundless = evaluateCard(card('chase-marriott-bonvoy-boundless'), { categories: ['marriott'] }, data, state());
  assert.equal(boundless.rate, 6);
});

test('abroad: US-only rates fall away and the foreign fee is subtracted', () => {
  const results = rank({ categories: ['groceries'], abroad: true });
  const preferred = resultFor(results, 'amex-blue-cash-preferred');
  assert.equal(preferred.rateId, 'base');
  near(preferred.netReturnPct, 1 - 2.7);
  // Delta Gold's supermarket rate is US-only too, but it has no foreign fee.
  const gold = resultFor(results, 'amex-delta-skymiles-gold');
  assert.equal(gold.rateId, 'base');
  near(gold.netReturnPct, 1.2);
  assert.equal(results[0].cardId, 'chase-marriott-bonvoy-boundless');
  // TD Cash's 2% grocery pick still applies abroad, less its 3% fee.
  near(resultFor(results, 'td-cash').netReturnPct, 2 - 3);
  assert.equal(results.at(-1).cardId, 'amex-blue-cash-everyday');
});

test('abroad: a rate that is not US-only still applies', () => {
  const gold = evaluateCard(card('amex-delta-skymiles-gold'), { categories: ['dining'], abroad: true }, data, state());
  assert.equal(gold.rateId, 'dining');
  assert.equal(gold.foreignFeePct, 0);
});

test('a spend cap that is used up drops the card to its fallback rate', () => {
  const results = rank(
    { categories: ['groceries'] },
    { capSpend: { 'amex-blue-cash-preferred': { groceries: 6000 } } },
  );
  const preferred = resultFor(results, 'amex-blue-cash-preferred');
  assert.equal(preferred.rate, 1);
  assert.equal(preferred.cap.status, 'exhausted');
  assert.equal(results[0].cardId, 'amex-blue-cash-everyday');
});

test('a purchase that crosses a cap is blended', () => {
  const preferred = evaluateCard(
    card('amex-blue-cash-preferred'),
    { categories: ['groceries'], amount: 200 },
    data,
    state({ capSpend: { 'amex-blue-cash-preferred': { groceries: 5900 } } }),
  );
  // $100 at 6% and $100 at 1%.
  near(preferred.rate, 3.5);
  assert.equal(preferred.cap.status, 'crossed');
  assert.equal(preferred.cap.remaining, 100);
});

test('a purchase inside the cap earns the full rate', () => {
  const preferred = evaluateCard(card('amex-blue-cash-preferred'), { categories: ['groceries'], amount: 200 }, data, state());
  assert.equal(preferred.rate, 6);
  assert.equal(preferred.cap.status, 'within');
});

test('a cap with no stated fallback uses the base rate', () => {
  const platinum = evaluateCard(
    card('amex-platinum'),
    { categories: ['flights_direct'] },
    data,
    state({ capSpend: { 'amex-platinum': { flights: 500000 } } }),
  );
  assert.equal(platinum.rate, 1);
});

test('one cap is shared across every category in the rule', () => {
  // Boundless: $6,000 combined across groceries, gas and dining, then 2X.
  const spent = state({ capSpend: { 'chase-marriott-bonvoy-boundless': { everyday: 6000 } } });
  for (const category of ['groceries', 'gas', 'dining']) {
    const boundless = evaluateCard(card('chase-marriott-bonvoy-boundless'), { categories: [category] }, data, spent);
    assert.equal(boundless.rate, 2, category);
  }
});

test('TD Cash pays on its default picks until the user chooses', () => {
  const dining = evaluateCard(card('td-cash'), { categories: ['dining'] }, data, state());
  assert.equal(dining.rate, 3);
  assert.equal(dining.selectedCategory, 'dining');
  const groceries = evaluateCard(card('td-cash'), { categories: ['groceries'] }, data, state());
  assert.equal(groceries.rate, 2);
  const gas = evaluateCard(card('td-cash'), { categories: ['gas'] }, data, state());
  assert.equal(gas.rateId, 'base');
});

test('TD Cash follows the categories the user picked', () => {
  const picked = state({ selections: { 'td-cash': ['gas', 'entertainment'] } });
  assert.equal(evaluateCard(card('td-cash'), { categories: ['gas'] }, data, picked).rate, 3);
  assert.equal(evaluateCard(card('td-cash'), { categories: ['entertainment'] }, data, picked).rate, 2);
  assert.equal(evaluateCard(card('td-cash'), { categories: ['dining'] }, data, picked).rate, 1);
});

test("TD Cash's Travel pick covers flights and hotels", () => {
  const picked = state({ selections: { 'td-cash': ['travel_other', 'dining'] } });
  for (const category of ['flights_direct', 'hotels_direct', 'amex_travel_hotels', 'travel_other', 'united']) {
    assert.equal(evaluateCard(card('td-cash'), { categories: [category] }, data, picked).rate, 3, category);
  }
  assert.equal(evaluateCard(card('td-cash'), { categories: ['transit'] }, data, picked).rate, 1);
});

test('selections: invalid or repeated picks fall back sensibly', () => {
  const td = card('td-cash');
  assert.deepEqual(resolveSelections(td), ['dining', 'groceries']);
  assert.deepEqual(resolveSelections(td, ['not-an-option', 'gas']), ['dining', 'gas']);
  // The same category in both tiers keeps the 3% and the 2% tier reverts to its default.
  assert.deepEqual(resolveSelections(td, ['gas', 'gas']), ['gas', 'groceries']);
  // If the default is already taken by the higher tier, the lower tier earns nothing extra.
  assert.deepEqual(resolveSelections(td, ['groceries', 'groceries']), ['groceries', null]);
});

test('a category no card rewards ranks every card at its base rate', () => {
  const results = rank({ categories: ['entertainment'] });
  assert.equal(results.length, wallet.length);
  assert.ok(results.every((r) => r.rateId === 'base'));
  // Boundless's 2X base is worth 1.4%, behind the 2% of an Amex point.
  assert.equal(results[0].cardId, 'amex-platinum');
});

test('ties keep the order of the wallet', () => {
  const results = rank({ categories: ['streaming'], abroad: true });
  const tied = results.filter((r) => r.netReturnPct === resultFor(results, 'amex-blue-cash-preferred').netReturnPct);
  assert.deepEqual(tied.map((r) => r.cardId), ['amex-blue-cash-preferred', 'amex-blue-cash-everyday']);
});

test('bad input is rejected', () => {
  assert.throws(() => rank({ categories: ['no-such-category'] }), /Unknown category/);
  assert.throws(() => rank({ categories: ['dining'], amount: 0 }), /positive number/);
  assert.throws(() => rank({ categories: ['dining'], amount: -5 }), /positive number/);
});

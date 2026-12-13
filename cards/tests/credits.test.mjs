import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { creditStatus, listCredits, localToday, needsSpend, setCreditUsed, summarizeCredits } from '../js/credits.js';
import { describeCreditAmount, describeDeadline } from '../js/explain.js';

const readJson = (path) => JSON.parse(readFileSync(new URL(`../data/${path}`, import.meta.url), 'utf8'));
const cards = readJson('index.json').cards.map((id) => readJson(`cards/${id}.json`));
const card = (id) => cards.find((c) => c.id === id);
const credit = (cardId, creditId) => card(cardId).credits.find((c) => c.id === creditId);
const status = (cardId, creditId, today, userState) => creditStatus(card(cardId), credit(cardId, creditId), today, userState);

test('monthly, quarterly, half-year and calendar-year credits end with their period', () => {
  const day = '2026-11-10';
  const monthly = status('amex-platinum', 'digital-entertainment', day);
  assert.deepEqual([monthly.periodKey, monthly.periodEnd, monthly.daysLeft], ['2026-M11', '2026-11-30', 20]);
  const quarterly = status('amex-platinum', 'resy', day);
  assert.deepEqual([quarterly.periodKey, quarterly.periodEnd], ['2026-Q04', '2026-12-31']);
  const half = status('amex-platinum', 'saks', '2026-03-01');
  assert.deepEqual([half.periodKey, half.periodEnd], ['2026-H01', '2026-06-30']);
  const yearly = status('amex-platinum', 'airline-fee', day);
  assert.deepEqual([yearly.periodKey, yearly.periodEnd, yearly.daysLeft], ['2026-Y', '2026-12-31', 51]);
});

test('February ends on the right day in leap and common years', () => {
  assert.equal(status('amex-platinum', 'uber-cash', '2028-02-10').periodEnd, '2028-02-29');
  assert.equal(status('amex-platinum', 'uber-cash', '2027-02-10').periodEnd, '2027-02-28');
});

test('the last day of a period has zero days left', () => {
  assert.equal(status('amex-platinum', 'resy', '2026-12-31').daysLeft, 0);
});

test('Uber Cash is $15 a month and $35 in December', () => {
  assert.equal(status('amex-platinum', 'uber-cash', '2026-11-10').amount, 15);
  assert.equal(status('amex-platinum', 'uber-cash', '2026-12-10').amount, 35);
});

test('a card-year credit runs from the anniversary of the open date', () => {
  const opened = { openDates: { 'chase-united-explorer': '2024-03-15' } };
  const before = status('chase-united-explorer', 'united-hotels', '2026-03-14', opened);
  assert.deepEqual([before.periodKey, before.periodEnd, before.daysLeft], ['card-2025', '2026-03-14', 0]);
  const after = status('chase-united-explorer', 'united-hotels', '2026-03-15', opened);
  assert.deepEqual([after.periodKey, after.periodEnd], ['card-2026', '2027-03-14']);
});

test('a card opened on 29 February renews on 28 February in common years', () => {
  const opened = { openDates: { 'chase-united-explorer': '2024-02-29' } };
  const item = status('chase-united-explorer', 'jsx', '2026-06-01', opened);
  assert.deepEqual([item.periodKey, item.periodEnd], ['card-2026', '2027-02-27']);
});

test('a card-year credit cannot be placed without the open date', () => {
  assert.equal(status('chase-united-explorer', 'united-hotels', '2026-06-01').status, 'needs_open_date');
});

test('a credit that starts after the first renewal waits a year', () => {
  const opened = (date) => ({ openDates: { 'amex-delta-skymiles-gold': date } });
  const early = status('amex-delta-skymiles-gold', 'rideshare', '2026-12-13', opened('2026-05-01'));
  assert.deepEqual([early.status, early.availableFrom], ['not_yet', '2027-05-01']);
  assert.equal(status('amex-delta-skymiles-gold', 'rideshare', '2026-12-13', opened('2025-05-01')).status, 'available');
  assert.equal(status('amex-delta-skymiles-gold', 'rideshare', '2026-12-13').status, 'needs_open_date');
});

test('a fixed-window credit is pending, live, then gone', () => {
  const id = 'airline-credit-2027-h1';
  const pending = status('chase-marriott-bonvoy-boundless', id, '2026-12-13');
  assert.deepEqual([pending.status, pending.availableFrom], ['not_yet', '2027-01-01']);
  const live = status('chase-marriott-bonvoy-boundless', id, '2027-06-20');
  assert.deepEqual([live.status, live.periodEnd, live.daysLeft], ['available', '2027-06-30', 10]);
  assert.equal(status('chase-marriott-bonvoy-boundless', id, '2027-07-01').status, 'ended');
});

test('a recurring credit with an end date stops on that date', () => {
  const last = status('chase-united-explorer', 'instacart', '2027-12-10');
  assert.deepEqual([last.status, last.periodEnd], ['available', '2027-12-31']);
  assert.equal(status('chase-united-explorer', 'instacart', '2028-01-01').status, 'ended');
});

test('a year the issuer did not define is treated as a calendar year and flagged', () => {
  const item = status('amex-delta-skymiles-gold', 'delta-stays', '2026-12-13');
  assert.deepEqual([item.periodKey, item.periodAssumed], ['2026-Y', true]);
  assert.equal(status('amex-platinum', 'airline-fee', '2026-12-13').periodAssumed, false);
});

test('ticking a credit marks it used for this period only', () => {
  const day = '2026-12-13';
  const item = status('amex-platinum', 'resy', day);
  const creditUse = setCreditUsed({}, item, true, day);
  assert.deepEqual(creditUse, { 'amex-platinum': { resy: { '2026-Q04': true } } });
  assert.equal(status('amex-platinum', 'resy', day, { creditUse }).status, 'used');
  // The next quarter it is available again.
  assert.equal(status('amex-platinum', 'resy', '2027-01-02', { creditUse }).status, 'available');
  // Unticking restores it and leaves the original object alone.
  const undone = setCreditUsed(creditUse, item, false, day);
  assert.equal(status('amex-platinum', 'resy', day, { creditUse: undone }).status, 'available');
  assert.equal(creditUse['amex-platinum'].resy['2026-Q04'], true);
});

test('a four-year credit comes back four years after it was used', () => {
  const day = '2026-12-13';
  const item = status('amex-platinum', 'global-entry', day);
  assert.deepEqual([item.status, item.periodEnd], ['available', null]);
  const creditUse = setCreditUsed({}, item, true, day);
  const used = status('amex-platinum', 'global-entry', '2028-01-01', { creditUse });
  assert.deepEqual([used.status, used.availableFrom], ['used', '2030-12-13']);
  assert.equal(status('amex-platinum', 'global-entry', '2030-12-13', { creditUse }).status, 'available');
});

test('the list puts what expires soonest first and hides ended offers', () => {
  const day = '2026-12-13';
  const items = listCredits(cards, day, { openDates: { 'chase-united-explorer': '2024-03-15' } });
  assert.ok(items.every((item) => item.status !== 'ended'));
  const statuses = items.map((item) => item.status);
  assert.deepEqual(statuses, [...statuses].sort((a, b) => ['available', 'needs_open_date', 'used', 'not_yet'].indexOf(a) - ['available', 'needs_open_date', 'used', 'not_yet'].indexOf(b)));
  const available = items.filter((item) => item.status === 'available');
  // Everything ending on 31 December comes before the card-year credits ending in March.
  assert.equal(available[0].periodEnd, '2026-12-31');
  const days = available.map((item) => item.daysLeft ?? Infinity);
  assert.deepEqual(days, [...days].sort((a, b) => a - b));
  // The Boundless credit for the second half of 2026 is live; the 2027 one is not yet.
  assert.equal(items.find((item) => item.creditId === 'airline-credit-2026-h2').status, 'available');
  assert.equal(items.find((item) => item.creditId === 'airline-credit-2027-h1').status, 'not_yet');
});

test('the summary counts dollars only for credits paid in dollars', () => {
  const day = '2026-12-13';
  const platinum = [card('amex-platinum')];
  const summary = summarizeCredits(listCredits(platinum, day));
  // 300 hotel + 35 Uber + 120 Uber One + 200 airline + 219 CLEAR + 100 Resy + 25 digital
  // + 75 lululemon + 12.95 Walmart + 200 Oura + 50 Saks + 300 Equinox + 120 Global Entry
  assert.equal(summary.count, 13);
  assert.ok(Math.abs(summary.dollars - 1756.95) < 1e-9);
  // 31 December is 18 days away: outside the default two weeks, inside a month.
  assert.equal(summary.endingSoon, 0);
  // Global Entry has no deadline, so 12 of the 13 end on 31 December.
  assert.equal(summarizeCredits(listCredits(platinum, day), 30).endingSoon, 12);

  const explorer = listCredits([card('chase-united-explorer')], day, { openDates: { 'chase-united-explorer': '2024-03-15' } });
  const miles = explorer.find((item) => item.creditId === 'award-flight-discount');
  assert.equal(miles.amount, 10000);
  // The $100 travel credit and the award discount need $10,000 and $20,000 of spend first, so they are not counted.
  assert.deepEqual(explorer.filter(needsSpend).map((item) => item.creditId).sort(), ['award-flight-discount', 'united-travel-credit']);
  const explorerSummary = summarizeCredits(explorer);
  assert.equal(explorerSummary.count, 6);
  assert.ok(Math.abs(explorerSummary.dollars - (100 + 5 + 50 + 100 + 10 + 120)) < 1e-9);
});

test('amounts and deadlines read naturally', () => {
  const day = '2026-12-13';
  assert.equal(describeCreditAmount(status('amex-platinum', 'uber-cash', day)), '$35');
  assert.equal(describeCreditAmount(status('amex-platinum', 'walmart-plus', day)), '$12.95');
  assert.equal(describeCreditAmount(status('chase-united-explorer', 'award-flight-discount', day)), '10,000 miles off');
  assert.equal(describeCreditAmount(status('chase-marriott-bonvoy-boundless', 'dashpass', day)), 'Membership');
  const opened = { openDates: { 'chase-marriott-bonvoy-boundless': '2020-01-10' } };
  assert.equal(describeCreditAmount(status('chase-marriott-bonvoy-boundless', 'anniversary-free-night', day, opened)), '1 free night');

  assert.equal(describeDeadline(status('amex-platinum', 'resy', day)), '18 days left, until 31 Dec 2026');
  assert.equal(describeDeadline(status('amex-platinum', 'resy', '2026-12-30')), '1 day left, until 31 Dec 2026');
  assert.equal(describeDeadline(status('amex-platinum', 'resy', '2026-12-31')), 'Ends today');
  assert.equal(describeDeadline(status('amex-platinum', 'global-entry', day)), 'No deadline');
  assert.equal(describeDeadline(status('chase-marriott-bonvoy-boundless', 'airline-credit-2027-h1', day)), 'Starts 1 Jan 2027');
});

test('today is taken from the device clock, not UTC', () => {
  assert.equal(localToday(new Date(2026, 11, 31, 23, 30)), '2026-12-31');
  assert.equal(localToday(new Date(2027, 0, 1, 0, 30)), '2027-01-01');
});

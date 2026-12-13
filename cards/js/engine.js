// Ranking engine: given a purchase, works out what each card in the wallet
// returns and orders them best first. Pure functions with no I/O, so the same
// module runs in the browser and under Node tests.
//
// Units: a card's rate is reward units per $1 (for cash back, 3 means 3%).
// A currency's centsPerUnit turns that into cents of value per $1 spent, which
// is the same number as a percentage return.

/**
 * @typedef {object} Purchase
 * @property {string[]} categories  Category or brand ids the purchase falls under.
 * @property {boolean} [abroad]     Made outside the US: US-only rates do not apply and the card's foreign fee is charged.
 * @property {number} [amount]      Dollar amount. When given, a purchase that crosses a spend cap is blended.
 *
 * @typedef {object} UserState
 * @property {Record<string, number>} [valuations]                  centsPerUnit overrides, by currency id.
 * @property {Record<string, string[]>} [selections]                Chosen category per selectable tier, by card id.
 * @property {Record<string, Record<string, number>>} [capSpend]    Dollars already spent against a cap this period, by card id then earn rate id.
 */

/** Adds the categories that brand purchases also count as (a Delta ticket is also a direct flight). */
export function expandCategories(categoryIds, categories) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const expanded = new Set();
  for (const id of categoryIds) {
    const category = byId.get(id);
    if (!category) throw new Error(`Unknown category "${id}"`);
    expanded.add(id);
    for (const implied of category.implies ?? []) expanded.add(implied);
  }
  return expanded;
}

/** The category each selectable tier currently pays on, falling back to the card's defaults. */
export function resolveSelections(card, chosen = []) {
  const { tiers, options } = card.selectableRates;
  const taken = new Set();
  // Highest tier first, so a category picked twice keeps its better rate.
  const order = tiers.map((tier, index) => ({ tier, index })).sort((a, b) => b.tier.rate - a.tier.rate);
  const resolved = new Array(tiers.length).fill(null);
  for (const { tier, index } of order) {
    const pick = [chosen[index], tier.defaultCategory].find((id) => options.includes(id) && !taken.has(id));
    if (pick) {
      taken.add(pick);
      resolved[index] = pick;
    }
  }
  return resolved;
}

function fixedRateCandidates(card, purchase, matched, state) {
  const candidates = [];
  for (const rule of card.earnRates) {
    if (purchase.abroad && rule.usOnly) continue;
    if (!rule.categories.some((id) => matched.has(id))) continue;
    candidates.push(applyCap(card, rule, purchase, state));
  }
  return candidates;
}

function applyCap(card, rule, purchase, state) {
  const candidate = { rate: rule.rate, rateId: rule.id, note: rule.note ?? null, cap: null };
  if (!rule.cap) return candidate;

  const afterCap = rule.cap.rateAfterCap ?? card.baseRate;
  const spent = state.capSpend?.[card.id]?.[rule.id] ?? 0;
  const remaining = Math.max(0, rule.cap.amount - spent);
  candidate.cap = { amount: rule.cap.amount, period: rule.cap.period, remaining, rateAfterCap: afterCap };

  if (remaining === 0) {
    candidate.rate = afterCap;
    candidate.cap.status = 'exhausted';
  } else if (purchase.amount > remaining) {
    // Part of the purchase earns the bonus rate and the rest the fallback.
    candidate.rate = (remaining * rule.rate + (purchase.amount - remaining) * afterCap) / purchase.amount;
    candidate.cap.status = 'crossed';
  } else {
    candidate.cap.status = 'within';
  }
  return candidate;
}

function selectableCandidates(card, matched, state) {
  if (!card.selectableRates) return [];
  const { tiers, optionCoverage = {} } = card.selectableRates;
  const picks = resolveSelections(card, state.selections?.[card.id]);
  const candidates = [];
  tiers.forEach((tier, index) => {
    const pick = picks[index];
    if (!pick) return;
    const covered = optionCoverage[pick] ?? [pick];
    if (covered.some((id) => matched.has(id))) {
      candidates.push({ rate: tier.rate, rateId: `selectable-${index}`, note: null, cap: null, selectedCategory: pick });
    }
  });
  return candidates;
}

/** What one card returns on a purchase. */
export function evaluateCard(card, purchase, data, state = {}) {
  const matched = expandCategories(purchase.categories, data.categories);
  const currency = data.currencies.find((c) => c.id === card.rewardCurrency);
  if (!currency) throw new Error(`Card "${card.id}" uses unknown currency "${card.rewardCurrency}"`);
  const centsPerUnit = state.valuations?.[currency.id] ?? currency.centsPerUnit;

  const base = { rate: card.baseRate, rateId: 'base', note: null, cap: null };
  const best = [...fixedRateCandidates(card, purchase, matched, state), ...selectableCandidates(card, matched, state)]
    // On a tie the matching rule wins over the base rate, so a used-up cap is still reported.
    .reduce((top, candidate) => (candidate.rate >= top.rate ? candidate : top), base);

  const grossReturnPct = best.rate * centsPerUnit;
  const foreignFeePct = purchase.abroad ? card.foreignTransactionFeePct : 0;
  return {
    cardId: card.id,
    cardName: card.name,
    rate: best.rate,
    rateId: best.rateId,
    currencyId: currency.id,
    centsPerUnit,
    grossReturnPct,
    foreignFeePct,
    netReturnPct: grossReturnPct - foreignFeePct,
    cap: best.cap,
    selectedCategory: best.selectedCategory ?? null,
    note: best.note,
  };
}

/** Every card's return on a purchase, best first. Ties keep the wallet's order. */
export function rankCards(cards, purchase, data, state = {}) {
  if (purchase.amount !== undefined && !(purchase.amount > 0)) {
    throw new Error('Purchase amount must be a positive number when given');
  }
  return cards
    .map((card, index) => ({ result: evaluateCard(card, purchase, data, state), index }))
    .sort((a, b) => b.result.netReturnPct - a.result.netReturnPct || a.index - b.index)
    .map(({ result }) => result);
}

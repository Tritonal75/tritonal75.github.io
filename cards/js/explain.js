// Turns engine results and card data into the words shown on screen.

const trim = (number, digits) => String(Number(number.toFixed(digits)));

export const formatPct = (value) => `${value.toFixed(1)}%`;
export function formatDollars(value) {
  const digits = Number.isInteger(value) ? 0 : 2;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** "About $4.20 back on $200", or what the purchase costs when fees outweigh rewards. */
export function describeEarned(netReturnPct, amount) {
  const dollars = Math.round(netReturnPct * amount) / 100;
  if (dollars < 0) return `Costs about ${formatDollars(-dollars)} on ${formatDollars(amount)}`;
  return `About ${formatDollars(dollars)} back on ${formatDollars(amount)}`;
}

const CAP_PERIODS = { calendar_year: 'a calendar year', card_year: 'a card year', year_unspecified: 'a year' };

/** "6%" for cash back, "5X points" for a points or miles currency. */
export function formatRate(rate, currency) {
  if (currency.id === 'usd_cashback') return `${trim(rate, 2)}%`;
  return `${trim(rate, 2)}X ${currency.unitName}s`;
}

const categoryName = (id, categories) => categories.find((c) => c.id === id)?.name ?? id;

/** Why a card earns what it does on a purchase, as short lines for the results list. */
export function explainResult(result, data) {
  const currency = data.currencies.find((c) => c.id === result.currencyId);
  const lines = [];

  let earn = formatRate(result.rate, currency);
  if (currency.id !== 'usd_cashback') earn += ` at ${trim(result.centsPerUnit, 2)}¢ each`;
  if (result.rateId === 'base') earn += ' (base rate)';
  lines.push(earn);

  if (result.selectedCategory) {
    lines.push(`Your pick: ${categoryName(result.selectedCategory, data.categories)}`);
  }
  if (result.cap) {
    const cap = `${formatDollars(result.cap.amount)} ${CAP_PERIODS[result.cap.period]} cap`;
    const fallback = formatRate(result.cap.rateAfterCap, currency);
    if (result.cap.status === 'exhausted') lines.push(`${cap} used up, now earning ${fallback}`);
    else if (result.cap.status === 'crossed') {
      lines.push(`Crosses the ${cap}: ${formatDollars(result.cap.remaining)} left at the full rate, the rest at ${fallback}`);
    } else lines.push(`${formatDollars(result.cap.remaining)} left of the ${cap}`);
  }
  if (result.foreignFeePct > 0) lines.push(`Less ${trim(result.foreignFeePct, 2)}% foreign transaction fee`);
  return lines;
}

/** One line per earn rate, for the wallet's card details. */
export function describeEarnRates(card, data) {
  const currency = data.currencies.find((c) => c.id === card.rewardCurrency);
  const lines = card.earnRates.map((rule) => {
    const where = rule.categories.map((id) => categoryName(id, data.categories)).join(', ');
    let line = `${formatRate(rule.rate, currency)} on ${where}`;
    if (rule.usOnly) line += ' (US only)';
    if (rule.cap) {
      const after = formatRate(rule.cap.rateAfterCap ?? card.baseRate, currency);
      line += `, up to ${formatDollars(rule.cap.amount)} ${CAP_PERIODS[rule.cap.period]}, then ${after}`;
    }
    return line;
  });
  for (const tier of card.selectableRates?.tiers ?? []) {
    lines.push(`${formatRate(tier.rate, currency)} on a category you choose`);
  }
  lines.push(`${formatRate(card.baseRate, currency)} on everything else`);
  return lines;
}

/** "$150 a year ($0 the first year)" */
export function describeFees(card) {
  const fee = card.annualFee;
  let annual = fee.amount === 0 ? 'No annual fee' : `${formatDollars(fee.amount)} a year`;
  if (fee.firstYearAmount !== undefined && fee.firstYearAmount !== fee.amount) {
    annual += ` (${formatDollars(fee.firstYearAmount)} the first year)`;
  }
  const foreign =
    card.foreignTransactionFeePct === 0 ? 'no foreign fee' : `${trim(card.foreignTransactionFeePct, 2)}% foreign fee`;
  return `${annual}, ${foreign}`;
}

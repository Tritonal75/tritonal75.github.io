// Credits tracker: works out, for a given day, which period each credit is in,
// when that period ends, and whether the user has used it. Pure functions.
//
// Dates are 'YYYY-MM-DD' strings throughout and all arithmetic is done in UTC,
// so results do not shift with the device's time zone.

const DAY_MS = 86400000;
const pad = (n) => String(n).padStart(2, '0');
const toUtc = (date) => Date.parse(`${date}T00:00:00Z`);
const fromParts = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`;
const lastDayOfMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const dayBefore = (date) => new Date(toUtc(date) - DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((toUtc(to) - toUtc(from)) / DAY_MS);

/** The same month and day in another year; 29 February becomes 28 February in a common year. */
function anniversary(openDate, year) {
  const [, month, day] = openDate.split('-').map(Number);
  return fromParts(year, month, Math.min(day, lastDayOfMonth(year, month)));
}

function addYears(date, years) {
  return anniversary(date, Number(date.slice(0, 4)) + years);
}

/** The calendar window of a given length (in months) that contains today. */
function calendarWindow(today, months, label) {
  const [year, month] = today.split('-').map(Number);
  const index = Math.floor((month - 1) / months);
  const startMonth = index * months + 1;
  const endMonth = startMonth + months - 1;
  return {
    key: `${year}-${label}${months === 12 ? '' : pad(index + 1)}`,
    start: fromParts(year, startMonth, 1),
    end: fromParts(year, endMonth, lastDayOfMonth(year, endMonth)),
  };
}

/** The card year containing today, counted from the day the card was opened. */
function cardYearWindow(today, openDate) {
  let year = Number(today.slice(0, 4));
  if (anniversary(openDate, year) > today) year -= 1;
  const start = anniversary(openDate, year);
  return { key: `card-${year}`, start, end: dayBefore(anniversary(openDate, year + 1)) };
}

function periodWindow(credit, today, openDate) {
  switch (credit.period) {
    case 'monthly':
      return calendarWindow(today, 1, 'M');
    case 'quarterly':
      return calendarWindow(today, 3, 'Q');
    case 'semiannual':
      return calendarWindow(today, 6, 'H');
    case 'calendar_year':
      return calendarWindow(today, 12, 'Y');
    case 'year_unspecified':
      // The issuer did not say which kind of year; a calendar year is assumed and flagged.
      return { ...calendarWindow(today, 12, 'Y'), assumed: true };
    case 'card_year':
      return openDate ? cardYearWindow(today, openDate) : null;
    case 'fixed_window':
      return { key: 'window', start: credit.startsOn ?? null, end: credit.endsOn };
    default:
      // every_4_years and ongoing have no fixed period.
      return { key: 'open', start: null, end: null };
  }
}

function amountFor(credit, today) {
  if (credit.amount === null) return null;
  const month = Number(today.slice(5, 7));
  const extra = (credit.extraByMonth ?? []).filter((e) => e.month === month).reduce((sum, e) => sum + e.amount, 0);
  return credit.amount + extra;
}

/**
 * The state of one credit on a given day.
 *
 * status is one of:
 *   available       can be used now
 *   used            ticked off for the current period
 *   not_yet         starts later (availableFrom says when)
 *   ended           the offer is over
 *   needs_open_date cannot be placed without the card's open date
 */
export function creditStatus(card, credit, today, userState = {}) {
  const openDate = userState.openDates?.[card.id] ?? null;
  const used = userState.creditUse?.[card.id]?.[credit.id] ?? {};
  const item = {
    cardId: card.id,
    creditId: credit.id,
    credit,
    amount: amountFor(credit, today),
    periodKey: null,
    periodEnd: null,
    daysLeft: null,
    periodAssumed: false,
    availableFrom: null,
    status: 'available',
  };

  if (credit.endsOn && today > credit.endsOn) return { ...item, status: 'ended' };
  if (credit.startsOn && today < credit.startsOn) {
    return { ...item, status: 'not_yet', availableFrom: credit.startsOn };
  }
  const needsOpenDate = credit.period === 'card_year' || credit.startsAfterFirstRenewal;
  if (needsOpenDate && !openDate) return { ...item, status: 'needs_open_date' };
  if (credit.startsAfterFirstRenewal) {
    const firstRenewal = addYears(openDate, 1);
    if (today < firstRenewal) return { ...item, status: 'not_yet', availableFrom: firstRenewal };
  }

  if (credit.period === 'every_4_years') {
    item.periodKey = 'last';
    if (typeof used.last === 'string') {
      const again = addYears(used.last, 4);
      if (today < again) return { ...item, status: 'used', availableFrom: again };
    }
    return item;
  }

  const window = periodWindow(credit, today, openDate);
  item.periodKey = window.key;
  item.periodAssumed = Boolean(window.assumed);
  // A recurring credit that is being withdrawn ends on its end date, not at the period's end.
  item.periodEnd = credit.endsOn && (!window.end || credit.endsOn < window.end) ? credit.endsOn : window.end;
  item.daysLeft = item.periodEnd ? daysBetween(today, item.periodEnd) : null;
  if (used[window.key]) item.status = 'used';
  return item;
}

const STATUS_ORDER = ['available', 'needs_open_date', 'used', 'not_yet', 'ended'];

/** Every credit on the given cards, most urgent first. Ended offers are left out. */
export function listCredits(cards, today, userState = {}) {
  return cards
    .flatMap((card) => card.credits.map((credit) => creditStatus(card, credit, today, userState)))
    .filter((item) => item.status !== 'ended')
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        STATUS_ORDER.indexOf(a.item.status) - STATUS_ORDER.indexOf(b.item.status) ||
        (a.item.daysLeft ?? Infinity) - (b.item.daysLeft ?? Infinity) ||
        a.index - b.index,
    )
    .map(({ item }) => item);
}

/** True for a credit that only exists once the user has spent a set amount on the card. */
export const needsSpend = (item) => Boolean(item.credit.spendRequirement);

/**
 * Dollar value of the credits that can be used now, and how many end within the given days.
 * Credits that must first be unlocked by spending are left out: they are not yet the user's to use.
 */
export function summarizeCredits(items, soonDays = 14) {
  const available = items.filter((item) => item.status === 'available' && !needsSpend(item));
  return {
    count: available.length,
    dollars: available.reduce((sum, item) => sum + (item.credit.unit === 'usd' ? item.amount : 0), 0),
    endingSoon: available.filter((item) => item.daysLeft !== null && item.daysLeft <= soonDays).length,
  };
}

/** Records a credit as used (or not) for its current period. Returns the new creditUse object. */
export function setCreditUsed(creditUse, item, isUsed, today) {
  const next = structuredClone(creditUse ?? {});
  const forCredit = ((next[item.cardId] ??= {})[item.creditId] ??= {});
  if (isUsed) forCredit[item.periodKey] = item.periodKey === 'last' ? today : true;
  else delete forCredit[item.periodKey];
  return next;
}

/** Today's date in the device's own time zone. */
export function localToday(now = new Date()) {
  return fromParts(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

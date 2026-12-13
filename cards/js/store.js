// The user's own data: which cards they hold and what they have told the app
// about them. It lives only in this browser's localStorage.

export const STORAGE_KEY = 'cards.state.v1';

export function emptyState() {
  return { wallet: [], openDates: {}, selections: {}, capSpend: {}, valuations: {}, creditUse: {} };
}

const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

/**
 * Rebuilds a state object from untrusted input (old saves, hand-edited
 * storage, imported backups), keeping only what still matches the catalogue.
 */
export function normalizeState(raw, catalog) {
  const state = emptyState();
  if (!isPlainObject(raw)) return state;
  const cardsById = new Map(catalog.cards.map((card) => [card.id, card]));

  if (Array.isArray(raw.wallet)) {
    state.wallet = [...new Set(raw.wallet)].filter((id) => cardsById.has(id));
  }

  for (const [id, date] of Object.entries(isPlainObject(raw.openDates) ? raw.openDates : {})) {
    if (cardsById.has(id) && isDate(date)) state.openDates[id] = date;
  }

  for (const [id, picks] of Object.entries(isPlainObject(raw.selections) ? raw.selections : {})) {
    const selectable = cardsById.get(id)?.selectableRates;
    if (!selectable || !Array.isArray(picks)) continue;
    state.selections[id] = selectable.tiers.map((_, index) =>
      selectable.options.includes(picks[index]) ? picks[index] : null,
    );
  }

  for (const [id, byRule] of Object.entries(isPlainObject(raw.capSpend) ? raw.capSpend : {})) {
    const card = cardsById.get(id);
    if (!card || !isPlainObject(byRule)) continue;
    for (const rule of card.earnRates) {
      const spent = byRule[rule.id];
      if (rule.cap && Number.isFinite(spent) && spent > 0) {
        (state.capSpend[id] ??= {})[rule.id] = spent;
      }
    }
  }

  for (const [id, byCredit] of Object.entries(isPlainObject(raw.creditUse) ? raw.creditUse : {})) {
    const card = cardsById.get(id);
    if (!card || !isPlainObject(byCredit)) continue;
    for (const credit of card.credits) {
      const periods = byCredit[credit.id];
      if (!isPlainObject(periods)) continue;
      for (const [key, value] of Object.entries(periods)) {
        // 'last' holds the date a multi-year credit was used; every other key is a period that was ticked off.
        const valid = key === 'last' ? isDate(value) : /^[\w-]+$/.test(key) && value === true;
        if (valid) ((state.creditUse[id] ??= {})[credit.id] ??= {})[key] = value;
      }
    }
  }

  for (const currency of catalog.currencies) {
    const value = isPlainObject(raw.valuations) ? raw.valuations[currency.id] : undefined;
    // Cash back is worth exactly its face value, so only estimates can be overridden.
    if (currency.estimate && Number.isFinite(value) && value > 0) state.valuations[currency.id] = value;
  }

  return state;
}

/** Reads saved state. Storage can be missing or blocked, so every failure yields a fresh state. */
export function loadState(storage, catalog) {
  try {
    return normalizeState(JSON.parse(storage.getItem(STORAGE_KEY)), catalog);
  } catch {
    return emptyState();
  }
}

/** Saves state and reports whether it worked, so the app can warn when nothing will persist. */
export function saveState(storage, state) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

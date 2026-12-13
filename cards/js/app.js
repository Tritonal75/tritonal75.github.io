import { listCredits, localToday, needsSpend, setCreditUsed, summarizeCredits } from './credits.js';
import { rankCards, resolveSelections } from './engine.js';
import {
  describeCreditAmount,
  describeDeadline,
  describeEarnRates,
  describeEarned,
  describeFees,
  explainResult,
  formatDollars,
  formatPct,
} from './explain.js';
import { exportBackup, loadState, parseBackup, saveState } from './store.js';

const root = document.getElementById('app');

/** Builds a DOM element. Text always goes in as text nodes, never as HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return el;
}

async function fetchJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

async function loadCatalog() {
  const [index, categories, currencies] = await Promise.all([
    fetchJson('data/index.json'),
    fetchJson('data/categories.json'),
    fetchJson('data/currencies.json'),
  ]);
  const cards = await Promise.all(index.cards.map((id) => fetchJson(`data/cards/${id}.json`)));
  return { cards, categories: categories.categories, currencies: currencies.currencies };
}

let catalog;
let state;
let storageWorks = true;
// Result of the last backup or restore, shown once in the Wallet.
let backupMessage = null;
// The purchase being looked up. Not saved: it starts fresh on each visit.
const purchase = { category: null, abroad: false, amount: '' };

function update(mutate) {
  mutate(state);
  storageWorks = saveState(localStorage, state);
  render();
}

const walletCards = () => catalog.cards.filter((card) => state.wallet.includes(card.id));
const VIEWS = ['best', 'credits', 'wallet'];
const currentView = () => VIEWS.find((name) => location.hash === `#${name}`) ?? 'best';

// ---------- Best card ----------

function categoryChips(kind) {
  return catalog.categories
    .filter((category) => category.kind === kind)
    .map((category) =>
      h(
        'button',
        {
          type: 'button',
          class: 'chip',
          title: category.name,
          'aria-pressed': String(purchase.category === category.id),
          onclick: () => {
            purchase.category = category.id;
            render();
          },
        },
        category.shortName,
      ),
    );
}

function renderResults() {
  if (!purchase.category) return h('p', { class: 'hint' }, 'Choose what you are buying to see your cards ranked.');

  const amount = Number(purchase.amount);
  const results = rankCards(
    walletCards(),
    { categories: [purchase.category], abroad: purchase.abroad, ...(amount > 0 ? { amount } : {}) },
    catalog,
    state,
  );
  const best = results[0].netReturnPct;

  return h(
    'ol',
    { class: 'results' },
    results.map((result, index) => {
      const card = catalog.cards.find((c) => c.id === result.cardId);
      const isBest = result.netReturnPct === best;
      return h(
        'li',
        { class: `result${isBest ? ' best' : ''}${result.netReturnPct < 0 ? ' losing' : ''}` },
        h(
          'div',
          { class: 'result-head' },
          h('span', { class: 'result-name' }, card.shortName),
          h('span', { class: 'result-value' }, formatPct(result.netReturnPct)),
        ),
        isBest && index === 0 ? h('span', { class: 'badge' }, 'Best choice') : null,
        amount > 0
          ? h('p', { class: 'result-earned' }, describeEarned(result.netReturnPct, amount))
          : null,
        h('ul', { class: 'result-why' }, explainResult(result, catalog).map((line) => h('li', {}, line))),
      );
    }),
  );
}

function renderBest() {
  if (state.wallet.length === 0) {
    return h(
      'section',
      { class: 'empty' },
      h('h1', {}, 'Which card should I use?'),
      h('p', {}, 'Tell the app which cards you hold and it will rank them for each purchase.'),
      h('a', { class: 'button', href: '#wallet' }, 'Set up your wallet'),
    );
  }

  const results = h('div', { id: 'results', 'aria-live': 'polite' }, renderResults());
  const refreshResults = () => results.replaceChildren(renderResults());

  return h(
    'section',
    {},
    h('h1', {}, 'Which card should I use?'),
    h('h2', {}, 'What are you buying?'),
    h('div', { class: 'chips' }, categoryChips('category'), categoryChips('brand')),
    purchase.category
      ? h('p', { class: 'hint picked' }, catalog.categories.find((c) => c.id === purchase.category).name)
      : null,
    h(
      'div',
      { class: 'options' },
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: purchase.abroad,
          onchange: (event) => {
            purchase.abroad = event.target.checked;
            refreshResults();
          },
        }),
        'Outside the US',
      ),
      h(
        'label',
        { class: 'field inline' },
        h('span', {}, 'Amount (optional)'),
        h('input', {
          type: 'number',
          min: '0',
          step: '0.01',
          inputMode: 'decimal',
          placeholder: '$',
          value: purchase.amount,
          oninput: (event) => {
            purchase.amount = event.target.value;
            refreshResults();
          },
        }),
      ),
    ),
    h('h2', {}, 'Your cards, best first'),
    results,
  );
}

// ---------- Credits ----------

const SPEND_PERIODS = {
  calendar_year: 'in a calendar year',
  card_year: 'in a card year',
  fixed_window: 'in the same dates',
};
const URGENT_DAYS = 14;
const SOON_DAYS = 30;

function creditTags(item) {
  const { credit } = item;
  const tags = [];
  if (credit.spendRequirement) {
    const { amount, period } = credit.spendRequirement;
    tags.push(`Earned after ${formatDollars(amount)} of spend ${SPEND_PERIODS[period] ?? ''}`.trim());
  }
  if (credit.enrollmentRequired) tags.push('Needs enrolment');
  if (item.periodAssumed) tags.push('Reset date assumed: the issuer only says "per year"');
  return tags;
}

function creditRow(item, today) {
  const card = catalog.cards.find((c) => c.id === item.cardId);
  const tickable = item.status === 'available' || item.status === 'used';
  const urgent = item.status === 'available' && item.daysLeft !== null && item.daysLeft <= URGENT_DAYS;
  const title = h('span', { class: 'credit-title' }, h('strong', {}, item.credit.name), h('small', {}, card.shortName));
  return h(
    'li',
    { class: `credit ${item.status}${urgent ? ' urgent' : ''}` },
    h(
      'div',
      { class: 'credit-head' },
      tickable
        ? h(
            'label',
            { class: 'check' },
            h('input', {
              type: 'checkbox',
              checked: item.status === 'used',
              'aria-label': `${item.credit.name} used`,
              onchange: (event) =>
                update((s) => {
                  s.creditUse = setCreditUsed(s.creditUse, item, event.target.checked, today);
                }),
            }),
            title,
          )
        : title,
      h('span', { class: 'credit-amount' }, describeCreditAmount(item)),
    ),
    h('p', { class: 'credit-deadline' }, describeDeadline(item)),
    creditTags(item).map((tag) => h('p', { class: 'credit-tag' }, tag)),
    h(
      'details',
      {},
      h('summary', {}, 'What counts'),
      h('p', {}, item.credit.eligible),
      item.credit.note ? h('p', {}, item.credit.note) : null,
    ),
  );
}

function renderCredits() {
  if (state.wallet.length === 0) {
    return h(
      'section',
      { class: 'empty' },
      h('h1', {}, 'Your credits'),
      h('p', {}, 'Add your cards to see the credits that come with them and when each one resets.'),
      h('a', { class: 'button', href: '#wallet' }, 'Set up your wallet'),
    );
  }

  const today = localToday();
  const items = listCredits(walletCards(), today, state);
  const summary = summarizeCredits(items, SOON_DAYS);
  const group = (matches, heading, intro) => {
    const rows = items.filter(matches);
    if (rows.length === 0) return null;
    return [h('h2', {}, `${heading} (${rows.length})`), intro, h('ul', { class: 'credits' }, rows.map((item) => creditRow(item, today)))];
  };

  return h(
    'section',
    {},
    h('h1', {}, 'Your credits'),
    items.length === 0
      ? h('p', { class: 'hint' }, 'None of the cards in your wallet come with credits.')
      : h(
          'p',
          { class: 'summary' },
          h('strong', {}, `${summary.count} to use, worth about ${formatDollars(Math.round(summary.dollars))}.`),
          summary.endingSoon > 0 ? ` ${summary.endingSoon} of them end within ${SOON_DAYS} days.` : null,
        ),
    group(
      (item) => item.status === 'available' && !needsSpend(item),
      'To use',
      h('p', { class: 'hint' }, 'Soonest deadline first. Tick each one when you have used it.'),
    ),
    group(
      (item) => item.status === 'available' && needsSpend(item),
      'Unlocked by spending',
      h('p', { class: 'hint' }, 'You only get these after putting enough spend on the card. They are not counted in the total above.'),
    ),
    group(
      (item) => item.status === 'needs_open_date',
      'Needs your card open date',
      h('p', { class: 'hint' }, 'These reset on your card anniversary. ', h('a', { href: '#wallet' }, 'Add the open date in Wallet'), '.'),
    ),
    group((item) => item.status === 'used', 'Used', null),
    group((item) => item.status === 'not_yet', 'Coming up', null),
  );
}

// ---------- Wallet ----------

function selectionControls(card) {
  const picks = resolveSelections(card, state.selections[card.id]);
  const names = new Map(catalog.categories.map((category) => [category.id, category.name]));
  return card.selectableRates.tiers.map((tier, index) =>
    h(
      'label',
      { class: 'field' },
      h('span', {}, `Your ${tier.rate}% category this quarter`),
      h(
        'select',
        {
          onchange: (event) =>
            update((s) => {
              const next = resolveSelections(card, s.selections[card.id]);
              next[index] = event.target.value;
              s.selections[card.id] = next;
            }),
        },
        card.selectableRates.options.map((option) =>
          h('option', { value: option, selected: option === picks[index] }, names.get(option)),
        ),
      ),
    ),
  );
}

function capControls(card) {
  return card.earnRates
    .filter((rule) => rule.cap)
    .map((rule) =>
      h(
        'label',
        { class: 'field' },
        h('span', {}, `Spent so far toward the ${formatDollars(rule.cap.amount)} cap (${rule.note ?? rule.id})`),
        h('input', {
          type: 'number',
          min: '0',
          step: '1',
          inputMode: 'decimal',
          placeholder: '$0',
          value: state.capSpend[card.id]?.[rule.id] ?? '',
          onchange: (event) =>
            update((s) => {
              const spent = Number(event.target.value);
              const byRule = (s.capSpend[card.id] ??= {});
              if (spent > 0) byRule[rule.id] = spent;
              else delete byRule[rule.id];
            }),
        }),
      ),
    );
}

function walletCard(card) {
  const held = state.wallet.includes(card.id);
  return h(
    'li',
    { class: `wallet-card${held ? ' held' : ''}` },
    h(
      'label',
      { class: 'check wallet-toggle' },
      h('input', {
        type: 'checkbox',
        checked: held,
        onchange: (event) =>
          update((s) => {
            s.wallet = event.target.checked ? [...s.wallet, card.id] : s.wallet.filter((id) => id !== card.id);
          }),
      }),
      h('span', {}, h('strong', {}, card.shortName), h('small', {}, card.name)),
    ),
    held
      ? h(
          'div',
          { class: 'wallet-details' },
          h('p', { class: 'fees' }, describeFees(card)),
          h('ul', { class: 'rates' }, describeEarnRates(card, catalog).map((line) => h('li', {}, line))),
          card.selectableRates ? selectionControls(card) : null,
          capControls(card),
          h(
            'label',
            { class: 'field' },
            h('span', {}, 'Date you opened this card (optional)'),
            h('input', {
              type: 'date',
              value: state.openDates[card.id] ?? '',
              onchange: (event) =>
                update((s) => {
                  if (event.target.value) s.openDates[card.id] = event.target.value;
                  else delete s.openDates[card.id];
                }),
            }),
          ),
        )
      : null,
  );
}

function valuationControls() {
  return catalog.currencies
    .filter((currency) => currency.estimate)
    .map((currency) =>
      h(
        'label',
        { class: 'field inline' },
        h('span', {}, `${currency.name} (cents per ${currency.unitName})`),
        h('input', {
          type: 'number',
          min: '0',
          step: '0.05',
          inputMode: 'decimal',
          placeholder: String(currency.centsPerUnit),
          value: state.valuations[currency.id] ?? '',
          onchange: (event) =>
            update((s) => {
              const value = Number(event.target.value);
              if (value > 0) s.valuations[currency.id] = value;
              else delete s.valuations[currency.id];
            }),
        }),
      ),
    );
}

function downloadBackup() {
  const today = localToday();
  const url = URL.createObjectURL(new Blob([exportBackup(state, today)], { type: 'application/json' }));
  const link = h('a', { href: url, download: `card-picker-backup-${today}.json` });
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  backupMessage = { ok: true, text: 'Backup downloaded. Keep the file somewhere safe.' };
  render();
}

async function restoreBackup(file) {
  try {
    const restored = parseBackup(await file.text(), catalog);
    const count = restored.wallet.length;
    const question = `Replace everything in this browser with the backup (${count} card${count === 1 ? '' : 's'})?`;
    if (!window.confirm(question)) return;
    state = restored;
    storageWorks = saveState(localStorage, state);
    backupMessage = { ok: true, text: `Backup restored: ${count} card${count === 1 ? '' : 's'} in your wallet.` };
  } catch (error) {
    backupMessage = { ok: false, text: error.message };
  }
  render();
}

function backupControls() {
  const message = backupMessage;
  backupMessage = null;
  return [
    h('h2', {}, 'Backup'),
    h(
      'p',
      { class: 'hint' },
      'Your wallet, ticks and settings live only in this browser. Download a backup to keep a copy or to move them to another device.',
    ),
    h(
      'div',
      { class: 'backup-actions' },
      h('button', { type: 'button', class: 'button secondary', onclick: downloadBackup }, 'Download backup'),
      h(
        'label',
        { class: 'button secondary' },
        'Restore from backup',
        h('input', {
          type: 'file',
          accept: 'application/json,.json',
          class: 'visually-hidden',
          onchange: (event) => {
            const [file] = event.target.files;
            if (file) restoreBackup(file);
          },
        }),
      ),
    ),
    message ? h('p', { class: message.ok ? 'notice' : 'warning', role: 'status' }, message.text) : null,
  ];
}

function renderWallet() {
  const allHeld = state.wallet.length === catalog.cards.length;
  return h(
    'section',
    {},
    h('h1', {}, 'Your wallet'),
    h('p', { class: 'hint' }, 'Tick the cards you hold. Everything you enter stays in this browser.'),
    allHeld
      ? null
      : h(
          'button',
          {
            type: 'button',
            class: 'button secondary',
            onclick: () => update((s) => (s.wallet = catalog.cards.map((card) => card.id))),
          },
          `Add all ${catalog.cards.length} cards`,
        ),
    h('ul', { class: 'wallet' }, catalog.cards.map(walletCard)),
    h('h2', {}, 'What your points are worth'),
    h(
      'p',
      { class: 'hint' },
      'These decide how points and miles compare with cash back. The greyed numbers are rough starting estimates; enter your own to override them.',
    ),
    valuationControls(),
    backupControls(),
  );
}

// ---------- Shell ----------

function render() {
  const view = currentView();
  const tab = (name, href, label) =>
    h('a', { href, class: 'tab', 'aria-current': view === name ? 'page' : undefined }, label);
  root.replaceChildren(
    h(
      'main',
      {},
      storageWorks
        ? null
        : h('p', { class: 'warning', role: 'alert' }, 'This browser is not saving your changes, so they will be lost when you close the page.'),
      { best: renderBest, credits: renderCredits, wallet: renderWallet }[view](),
    ),
    h('nav', { class: 'tabs', 'aria-label': 'Sections' }, tab('best', '#best', 'Best card'),
      tab('credits', '#credits', 'Credits'),
      tab('wallet', '#wallet', 'Wallet'),
    ),
  );
}

async function start() {
  try {
    catalog = await loadCatalog();
  } catch (error) {
    root.replaceChildren(
      h('main', {}, h('p', { class: 'warning', role: 'alert' }, 'The card data could not be loaded. Check your connection and reload the page.')),
    );
    console.error(error);
    return;
  }
  state = loadState(localStorage, catalog);
  // Offline support is a bonus: the app works without it, so a failure here is not shown to the user.
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
  window.addEventListener('hashchange', () => {
    render();
    window.scrollTo(0, 0);
  });
  render();
}

start();

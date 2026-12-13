import { rankCards, resolveSelections } from './engine.js';
import { describeEarnRates, describeEarned, describeFees, explainResult, formatDollars, formatPct } from './explain.js';
import { loadState, saveState } from './store.js';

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
// The purchase being looked up. Not saved: it starts fresh on each visit.
const purchase = { category: null, abroad: false, amount: '' };

function update(mutate) {
  mutate(state);
  storageWorks = saveState(localStorage, state);
  render();
}

const walletCards = () => catalog.cards.filter((card) => state.wallet.includes(card.id));
const currentView = () => (location.hash === '#wallet' ? 'wallet' : 'best');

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
      view === 'wallet' ? renderWallet() : renderBest(),
    ),
    h('nav', { class: 'tabs', 'aria-label': 'Sections' }, tab('best', '#best', 'Best card'), tab('wallet', '#wallet', 'Wallet')),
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
  window.addEventListener('hashchange', () => {
    render();
    window.scrollTo(0, 0);
  });
  render();
}

start();

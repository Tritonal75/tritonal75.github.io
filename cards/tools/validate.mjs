#!/usr/bin/env node
// Validates the card catalogue: every file in data/cards/ against
// data/card.schema.json, plus the cross-file rules a schema cannot express.
// Run with: node cards/tools/validate.mjs

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dataDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const readJson = (...parts) => JSON.parse(readFileSync(join(dataDir, ...parts), 'utf8'));

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

// Supports the JSON Schema subset used by card.schema.json: type, enum,
// pattern, minimum, required, properties, additionalProperties: false,
// items, minItems, anyOf and local $ref.
// additionalProperties may also be a schema applied to every unlisted key.
function check(value, schema, root, path, errors) {
  if (schema.$ref) {
    const target = schema.$ref.replace(/^#\//, '').split('/').reduce((node, key) => node?.[key], root);
    if (!target) throw new Error(`Unresolved $ref ${schema.$ref}`);
    return check(value, target, root, path, errors);
  }
  if (schema.anyOf) {
    const matches = schema.anyOf.some((option) => {
      const trial = [];
      check(value, option, root, path, trial);
      return trial.length === 0;
    });
    if (!matches) errors.push(`${path}: matches none of the allowed shapes`);
    return;
  }
  const actual = typeOf(value);
  if (schema.type) {
    const allowed = [].concat(schema.type);
    if (!allowed.includes(actual)) {
      errors.push(`${path}: expected ${allowed.join(' or ')}, got ${actual}`);
      return;
    }
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: "${value}" is not one of ${schema.enum.join(', ')}`);
  }
  if (schema.pattern && actual === 'string' && !new RegExp(schema.pattern).test(value)) {
    errors.push(`${path}: "${value}" does not match ${schema.pattern}`);
  }
  if (schema.minimum !== undefined && actual === 'number' && value < schema.minimum) {
    errors.push(`${path}: ${value} is below the minimum ${schema.minimum}`);
  }
  if (actual === 'array') {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${path}: needs at least ${schema.minItems} item(s)`);
    }
    if (schema.items) value.forEach((item, i) => check(item, schema.items, root, `${path}[${i}]`, errors));
  }
  if (actual === 'object') {
    for (const key of schema.required ?? []) {
      if (!(key in value)) errors.push(`${path}: missing "${key}"`);
    }
    for (const [key, child] of Object.entries(value)) {
      const childSchema = schema.properties?.[key];
      if (childSchema) check(child, childSchema, root, `${path}.${key}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${path}: unknown property "${key}"`);
      else if (typeOf(schema.additionalProperties) === 'object') {
        check(child, schema.additionalProperties, root, `${path}.${key}`, errors);
      }
    }
  }
}

function duplicates(values) {
  return [...new Set(values.filter((v, i) => values.indexOf(v) !== i))];
}

function crossChecks(card, fileId, categoryIds, currencyIds, errors) {
  const at = (msg) => errors.push(`${fileId}: ${msg}`);
  if (card.id !== fileId) at(`id "${card.id}" does not match the file name`);
  if (!currencyIds.has(card.rewardCurrency)) at(`unknown rewardCurrency "${card.rewardCurrency}"`);

  const usedCategories = [
    ...(card.earnRates ?? []).flatMap((r) => r.categories ?? []),
    ...(card.selectableRates?.options ?? []),
    ...(card.selectableRates?.tiers ?? []).map((t) => t.defaultCategory).filter(Boolean),
    ...Object.values(card.selectableRates?.optionCoverage ?? {}).flat(),
  ];
  for (const id of usedCategories) {
    if (!categoryIds.has(id)) at(`unknown category "${id}"`);
  }

  // A category in two fixed rules would make the card's rate for it ambiguous.
  for (const id of duplicates((card.earnRates ?? []).flatMap((r) => r.categories ?? []))) {
    at(`category "${id}" appears in more than one earn rate`);
  }
  for (const list of ['earnRates', 'credits', 'perks']) {
    for (const id of duplicates((card[list] ?? []).map((item) => item.id))) {
      at(`duplicate id "${id}" in ${list}`);
    }
  }
  for (const type of duplicates((card.protections ?? []).map((p) => p.type))) {
    if (type !== 'other') at(`protection type "${type}" is listed twice`);
  }

  const firstYear = card.annualFee?.firstYearAmount;
  if (firstYear !== undefined && firstYear > card.annualFee.amount) {
    at('firstYearAmount is higher than the regular annual fee');
  }
  for (const rate of card.earnRates ?? []) {
    if (rate.rate <= card.baseRate) at(`earn rate "${rate.id}" is not above the base rate`);
    if (rate.cap?.rateAfterCap !== undefined && rate.cap.rateAfterCap >= rate.rate) {
      at(`earn rate "${rate.id}" does not drop after its cap`);
    }
  }
  const selectable = card.selectableRates;
  if (selectable) {
    if (selectable.tiers.length > selectable.options.length) at('more selectable tiers than options');
    for (const option of Object.keys(selectable.optionCoverage ?? {})) {
      if (!selectable.options.includes(option)) at(`optionCoverage names "${option}", which is not a selectable option`);
    }
    for (const tier of selectable.tiers) {
      if (tier.defaultCategory && !selectable.options.includes(tier.defaultCategory)) {
        at(`default category "${tier.defaultCategory}" is not one of the selectable options`);
      }
    }
  }
  for (const credit of card.credits ?? []) {
    if (credit.period === 'fixed_window' && !credit.endsOn) at(`credit "${credit.id}" is a fixed window with no endsOn`);
    if (credit.startsOn && credit.endsOn && credit.startsOn > credit.endsOn) {
      at(`credit "${credit.id}" ends before it starts`);
    }
    if (credit.amount === null && credit.unit !== 'membership') at(`credit "${credit.id}" has no amount`);
  }
}

const errors = [];
const schema = readJson('card.schema.json');
const categoryList = readJson('categories.json').categories;
const currencyList = readJson('currencies.json').currencies;
const index = readJson('index.json').cards;

for (const [name, list] of [['categories.json', categoryList], ['currencies.json', currencyList]]) {
  for (const id of duplicates(list.map((item) => item.id))) errors.push(`${name}: duplicate id "${id}"`);
}
for (const currency of currencyList) {
  if (!(currency.centsPerUnit > 0)) errors.push(`currencies.json: "${currency.id}" needs a positive centsPerUnit`);
}

const categoryIds = new Set(categoryList.map((c) => c.id));
for (const category of categoryList) {
  if (!category.name || !category.shortName) errors.push(`categories.json: "${category.id}" needs a name and a shortName`);
  for (const implied of category.implies ?? []) {
    if (!categoryIds.has(implied)) errors.push(`categories.json: "${category.id}" implies unknown category "${implied}"`);
  }
}
const currencyIds = new Set(currencyList.map((c) => c.id));
const fileIds = readdirSync(join(dataDir, 'cards'))
  .filter((name) => name.endsWith('.json'))
  .map((name) => name.slice(0, -'.json'.length))
  .sort();

for (const id of fileIds) {
  if (!index.includes(id)) errors.push(`index.json: card file "${id}" is not listed`);
}
for (const id of index) {
  if (!fileIds.includes(id)) errors.push(`index.json: lists "${id}" but there is no such card file`);
}
for (const id of duplicates(index)) errors.push(`index.json: "${id}" is listed twice`);

for (const id of fileIds) {
  let card;
  try {
    card = readJson('cards', `${id}.json`);
  } catch (err) {
    errors.push(`${id}: not valid JSON (${err.message})`);
    continue;
  }
  const before = errors.length;
  check(card, schema, schema, id, errors);
  // Cross-checks assume the basic shape is right, so skip them if it is not.
  if (errors.length === before) crossChecks(card, id, categoryIds, currencyIds, errors);
}

if (errors.length > 0) {
  console.error(`Card catalogue has ${errors.length} problem(s):`);
  for (const message of errors) console.error(`  - ${message}`);
  process.exit(1);
}
console.log(`Card catalogue OK: ${fileIds.length} cards, ${categoryIds.size} categories, ${currencyIds.size} currencies.`);

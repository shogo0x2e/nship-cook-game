import test from 'node:test';
import assert from 'node:assert/strict';
import { recencyPenalty, daysSince, rankRecipes, normalizeUseUpIngredients, stockKeysForUseUp, prioritizePairs, gameInputFor, WTP_OPTIONS } from '../src/coto.ts';
// @ts-expect-error Shared plain-JS prototype helpers.
import { suggestions, recencyPenalty as jsPenalty } from '../design/recipe-prototype/recipes.js';
// @ts-expect-error Shared plain-JS prototype helpers.
import { stockForUseUp, defaultStock } from '../design/recipe-prototype/inventory.js';

const now = new Date('2026-12-23T12:00:00Z');
const dayAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
const recipes = [
  { id: 'a', category: 'ごはん', match: ['rice', 'onion', 'potato', 'carrot'] },
  { id: 'b', category: 'おかず', match: ['pork', 'potato', 'onion', 'carrot'] },
  { id: 'c', category: 'ごはん', match: ['rice', 'egg'] },
];

test('recency penalty: 0–3 days -2.0, 4–7 days -1.0, 8+ days 0, recommended only when top-1', () => {
  assert.equal(recencyPenalty('cooked', 0), -2.0);
  assert.equal(recencyPenalty('stocked', 3), -2.0);
  assert.equal(recencyPenalty('cooked', 4), -1.0);
  assert.equal(recencyPenalty('cooked', 7), -1.0);
  assert.equal(recencyPenalty('cooked', 8), 0);
  assert.equal(recencyPenalty('recommended', 1, true), -2.0);
  assert.equal(recencyPenalty('recommended', 1, false), 0);
  assert.equal(jsPenalty('cooked', 2), -2.0);
  assert.equal(daysSince(dayAgo(5), now), 5);
});

test('identical ingredient picks on consecutive days do not repeat the same #1 recipe', () => {
  const selected = ['rice', 'onion', 'potato', 'carrot'];
  const first = rankRecipes(recipes, selected, [], now);
  assert.equal(first[0].id, 'a');
  // Day 2: previous top pick cooked yesterday -> penalised, so #1 changes.
  const second = rankRecipes(recipes, selected, [{ recipeId: 'a', action: 'cooked', createdAt: dayAgo(1) }], now);
  assert.notEqual(second[0].id, 'a');
  assert.equal(second[0].id, 'b');
  // After 8 days the penalty expires and the original #1 returns.
  assert.equal(rankRecipes(recipes, selected, [{ recipeId: 'a', action: 'cooked', createdAt: dayAgo(8) }], now)[0].id, 'a');
  // Same behaviour through the shipped prototype suggestions().
  assert.equal(suggestions(selected, false, [], now)[0].id, 'curry');
  const penalised = suggestions(selected, false, [{ recipeId: 'curry', action: 'cooked', createdAt: dayAgo(1) }], now);
  assert.notEqual(penalised[0].id, 'curry');
});

test('use-up picker mapping: max 2, known foods only, stock adds food keys over defaults', () => {
  assert.deepEqual(normalizeUseUpIngredients(['salmon', 'rice', 'unknown', 'pork']), ['salmon', 'rice']);
  assert.deepEqual(normalizeUseUpIngredients('rice'), []);
  const stock = stockKeysForUseUp(['rice'], ['salmon']);
  assert.ok(stock.has('rice') && stock.has('salmon'));
  const jsStock = stockForUseUp(['bread', 'chicken']);
  assert.ok(jsStock.has('bread') && jsStock.has('chicken') && jsStock.has('rice'));
  assert.equal(stockForUseUp(['unknown', 'rice', 'pork', 'salmon']).size, new Set([...defaultStock, 'rice', 'pork-belly', 'pork-sliced']).size);
});

test('spawn prioritisation moves use-up pairs first (stable) and input modes map to legacy gameInput', () => {
  const pairs = [['rice', 'noodles'], ['chicken', 'pork'], ['carrot', 'pepper']] as const;
  assert.deepEqual(prioritizePairs(pairs, ['pork']), [['chicken', 'pork'], ['rice', 'noodles'], ['carrot', 'pepper']]);
  assert.deepEqual(prioritizePairs(pairs, []), [...pairs]);
  assert.equal(gameInputFor('touch'), 'demo');
  assert.equal(gameInputFor('camera'), 'camera');
  assert.deepEqual(WTP_OPTIONS.map(([id]) => id), ['free_only', 'monthly_200', 'monthly_300', 'monthly_480', 'monthly_600_plus']);
});

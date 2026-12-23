/** Coto PoC v2 pure helpers: recency penalty, use-up picker, input modes, WTP. */
export type InputMode = 'touch' | 'camera';
export type RecipeHistoryAction = 'recommended' | 'stocked' | 'cooked';
export type WtpOption = 'free_only' | 'monthly_200' | 'monthly_300' | 'monthly_480' | 'monthly_600_plus';

export const WTP_OPTIONS: ReadonlyArray<readonly [WtpOption, string]> = [
  ['free_only', '無料のみ'],
  ['monthly_200', '月200円'],
  ['monthly_300', '月300円'],
  ['monthly_480', '月480円'],
  ['monthly_600_plus', '月600円以上'],
];

export function isInputMode(value: unknown): value is InputMode {
  return value === 'touch' || value === 'camera';
}

/** Map a PoC v2 input mode onto the legacy `gameInput` vocabulary ('demo' = camera-less). */
export function gameInputFor(inputMode: InputMode): 'camera' | 'demo' {
  return inputMode === 'camera' ? 'camera' : 'demo';
}

/** Days between two ISO dates, clamped at 0. Invalid input yields Infinity (no penalty). */
export function daysSince(iso: string, now: Date): number {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return Infinity;
  return Math.max(0, Math.floor((now.getTime() - then) / 86_400_000));
}

/**
 * Recency penalty (score subtraction) for a recipe last seen as `action`.
 * 0–3 days: -2.0, 4–7 days: -1.0, 8+ days: 0. `recommended` counts only
 * when it was the top-1 suggestion; pass `top1` for that case.
 */
export function recencyPenalty(action: RecipeHistoryAction, days: number, top1 = false): number {
  if (action === 'recommended' && !top1) return 0;
  if (days <= 3) return -2.0;
  if (days <= 7) return -1.0;
  return 0;
}

export type HistoryEntry = { recipeId: string; action: RecipeHistoryAction; createdAt: string; top1?: boolean };

/** Strongest (most negative) penalty across a recipe's history entries. */
export function historyPenalty(recipeId: string, history: ReadonlyArray<HistoryEntry>, now: Date): number {
  let worst = 0;
  for (const entry of history) {
    if (entry.recipeId !== recipeId) continue;
    worst = Math.min(worst, recencyPenalty(entry.action, daysSince(entry.createdAt, now), entry.top1));
  }
  return worst;
}

export type RankableRecipe = { id: string; category: string; match: readonly string[] };

/** Score = matched ingredients + recency penalty (penalty is on the same scale). */
export function recipeScore(recipe: RankableRecipe, selected: readonly string[], history: ReadonlyArray<HistoryEntry>, now: Date): number {
  const hits = recipe.match.filter(id => selected.includes(id)).length;
  return hits + historyPenalty(recipe.id, history, now);
}

/**
 * Rank recipes by score, then keep at most one per category per pass
 * (same diversity rule as the legacy `suggestions()`), so the #1 recipe
 * changes when a recent top pick is penalised instead of repeating.
 */
export function rankRecipes<T extends RankableRecipe>(recipes: readonly T[], selected: readonly string[], history: ReadonlyArray<HistoryEntry> = [], now: Date = new Date()): T[] {
  const ranked = recipes
    .map((recipe, index) => ({ recipe, index, penalty: historyPenalty(recipe.id, history, now), score: recipeScore(recipe, selected, history, now) }))
    .filter(item => !selected.length || item.recipe.match.some(id => selected.includes(id)))
    .sort((a, b) => b.score - a.score || b.penalty - a.penalty || a.index - b.index);
  const result: T[] = [];
  const used = new Set<string>();
  while (ranked.some(item => !used.has(item.recipe.id))) {
    const categories = new Set<string>();
    for (const item of ranked) {
      if (!used.has(item.recipe.id) && !categories.has(item.recipe.category)) {
        result.push(item.recipe);
        used.add(item.recipe.id);
        categories.add(item.recipe.category);
      }
    }
  }
  return result;
}

/** Food id -> household stock keys, mirroring design/recipe-prototype/inventory.js `foodStockKeys`. */
export const FOOD_STOCK_KEYS: Record<string, readonly string[]> = {
  rice: ['rice'], noodles: ['steamed-noodles', 'udon'], bread: ['bread', 'sandwich-bread'],
  chicken: ['chicken'], pork: ['pork-belly', 'pork-sliced'], salmon: ['salmon'], egg: ['egg'],
  onion: ['onion'], carrot: ['carrot'], potato: ['potato'], cabbage: ['cabbage'], pepper: ['pepper'],
  tomato: ['tomato', 'canned-tomato'],
};

/** Validate a parent's use-up pick: at most 2, known foods only, deduped, order preserved. */
export function normalizeUseUpIngredients(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  for (const id of ids) {
    if (typeof id === 'string' && id in FOOD_STOCK_KEYS && !out.includes(id)) out.push(id);
    if (out.length === 2) break;
  }
  return out;
}

/** Stock set = default pantry basics plus every stock key for the chosen use-up foods. */
export function stockKeysForUseUp(defaultKeys: Iterable<string>, useUp: readonly string[]): Set<string> {
  const stock = new Set(defaultKeys);
  for (const id of normalizeUseUpIngredients([...useUp])) {
    for (const key of FOOD_STOCK_KEYS[id]!) stock.add(key);
  }
  return stock;
}

/**
 * Gently prioritise spawn pairs containing a use-up ingredient: pairs with
 * one use-up food move ahead of pairs with none (stable within groups).
 */
export function prioritizePairs<T extends readonly string[]>(pairs: readonly T[], useUp: readonly string[]): T[] {
  const wanted = new Set(normalizeUseUpIngredients([...useUp]));
  if (!wanted.size) return [...pairs];
  const has = (pair: T) => pair.some(id => wanted.has(id));
  return [...pairs.filter(has), ...pairs.filter(pair => !has(pair))];
}

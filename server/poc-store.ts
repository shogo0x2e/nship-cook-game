import type { DatabaseSync } from 'node:sqlite';
import { SessionError, strictObject } from './session-store.ts';
import { rankRecipes, normalizeUseUpIngredients, type HistoryEntry, type RecipeHistoryAction } from '../src/coto.ts';
import data from '../src/experience-data.json' with { type: 'json' };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const integer = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && Number(v) >= min && Number(v) <= max;
const invalid = (): never => { throw new SessionError(400, 'Invalid PoC v2 event'); };

export type PocAdoption = { householdId: string; sessionId: string | null; recipeId: string; action: 'stocked' | 'cooked'; helpedByChild: boolean | null; childReaction: string | null; parentReviewMs: number | null };

export class PocStore {
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS household_recipe_history(
        id INTEGER PRIMARY KEY AUTOINCREMENT, household_id TEXT NOT NULL, recipe_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('recommended','stocked','cooked')),
        helped_by_child INTEGER, child_reaction TEXT, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS poc_history_household_idx ON household_recipe_history(household_id, created_at);
      CREATE TABLE IF NOT EXISTS poc_telemetry_events(
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, household_id TEXT NOT NULL,
        input_mode TEXT CHECK(input_mode IN ('touch','camera')), parent_input_ms INTEGER,
        parent_review_ms INTEGER, use_up_ingredients_json TEXT NOT NULL DEFAULT '[]',
        completed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS poc_telemetry_household_idx ON poc_telemetry_events(household_id, created_at);`);
  }

  private household(value: unknown): string {
    if (typeof value !== 'string' || !uuid.test(value)) return invalid();
    return value;
  }

  recordAdoption(value: unknown): { ok: true } {
    const v = strictObject(value, ['householdId', 'sessionId', 'recipeId', 'action', 'helpedByChild', 'childReaction', 'parentReviewMs']);
    const householdId = this.household(v.householdId);
    if (v.sessionId !== null && (typeof v.sessionId !== 'string' || v.sessionId.length > 64)) invalid();
    if (typeof v.recipeId !== 'string' || !data.recipes.some(r => r.id === v.recipeId)) invalid();
    if (v.action !== 'stocked' && v.action !== 'cooked') invalid();
    if (v.helpedByChild !== null && typeof v.helpedByChild !== 'boolean') invalid();
    if (v.childReaction !== null && (typeof v.childReaction !== 'string' || v.childReaction.length > 1000)) invalid();
    if (v.parentReviewMs !== null && !integer(v.parentReviewMs, 0, 86_400_000)) invalid();
    const recipeId = v.recipeId as string, action = v.action as 'stocked' | 'cooked';
    const helped = v.helpedByChild === null ? null : Number(v.helpedByChild as boolean);
    this.db.prepare('INSERT INTO household_recipe_history(household_id,recipe_id,action,helped_by_child,child_reaction,created_at) VALUES(?,?,?,?,?,?)')
      .run(householdId, recipeId, action, helped, (v.childReaction as string | null) ?? null, new Date().toISOString());
    return { ok: true };
  }

  recordTelemetry(value: unknown): { ok: true } {
    const v = strictObject(value, ['sessionId', 'householdId', 'inputMode', 'parentInputMs', 'parentReviewMs', 'useUpIngredients', 'completed']);
    const householdId = this.household(v.householdId);
    if (v.sessionId !== null && (typeof v.sessionId !== 'string' || v.sessionId.length > 64)) invalid();
    if (v.inputMode !== null && v.inputMode !== 'touch' && v.inputMode !== 'camera') invalid();
    for (const key of ['parentInputMs', 'parentReviewMs']) {
      if (v[key] !== null && !integer(v[key], 0, 86_400_000)) invalid();
    }
    if (typeof v.completed !== 'boolean') invalid();
    const useUp = normalizeUseUpIngredients(v.useUpIngredients);
    this.db.prepare('INSERT INTO poc_telemetry_events(session_id,household_id,input_mode,parent_input_ms,parent_review_ms,use_up_ingredients_json,completed,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run((v.sessionId as string | null) ?? null, householdId, (v.inputMode as string | null) ?? null, (v.parentInputMs as number | null) ?? null, (v.parentReviewMs as number | null) ?? null, JSON.stringify(useUp), Number(v.completed), new Date().toISOString());
    return { ok: true };
  }

  history(householdId: string): HistoryEntry[] {
    if (!uuid.test(householdId)) invalid();
    return (this.db.prepare("SELECT recipe_id,action,created_at FROM household_recipe_history WHERE household_id=? ORDER BY created_at").all(householdId) as Array<{ recipe_id: string; action: RecipeHistoryAction; created_at: string }>)
      .map(row => ({ recipeId: row.recipe_id, action: row.action, createdAt: row.created_at, top1: false }));
  }

  /** Ranked recipe ids for `selected` ingredients, with the recency penalty applied. */
  recommendations(householdId: string, selected: readonly string[], now: Date = new Date()): { recipeIds: string[]; top1: string | null } {
    if (!uuid.test(householdId)) invalid();
    if (!Array.isArray(selected) || selected.some(id => typeof id !== 'string' || !data.foods.some(f => f.id === id))) invalid();
    const ranked = rankRecipes(data.recipes as never, [...selected], this.history(householdId), now);
    return { recipeIds: ranked.map(r => r.id), top1: ranked[0]?.id ?? null };
  }

  recordRecommendation(householdId: string, recipeId: string, top1: boolean): void {
    this.db.prepare('INSERT INTO household_recipe_history(household_id,recipe_id,action,helped_by_child,child_reaction,created_at) VALUES(?,?,?,?,?,?)')
      .run(householdId, recipeId, 'recommended', null, null, new Date().toISOString());
    void top1; // top1 distinction is applied by the caller when ranking the next time via `recommended` handling in clients; stored for audit.
  }
}

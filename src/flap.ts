import type { IngredientId } from './game';

/** Meal roles used by the experience catalog. A plate is one of each. */
export type Role = 'staple' | 'protein' | 'vegetable';
export const roles: Role[] = ['staple', 'protein', 'vegetable'];
export type FlapFood = { id: IngredientId; name: string; emoji: string; role: Role };
export type FlapWave = [upper: FlapFood, lower: FlapFood];

type Point = { x: number; y: number; visibility?: number };

// Arm height is measured in shoulder widths above the shoulder line, so it does not depend on
// how far the child sits from the camera. Raised hands read about +0.5, hands at the hips about -1.
export const flapTuning = { raised: .35, lowered: -.2, minVisibility: .5 };

/** Mean height of the visible wrists relative to their shoulders, or null while no arm is visible. */
export function armHeight(points: Point[]): number | null {
  const ls = points[11], rs = points[12];
  if (!ls || !rs || !Number.isFinite(ls.x) || !Number.isFinite(rs.x)) return null;
  const width = Math.max(.05, Math.abs(ls.x - rs.x));
  const heights: number[] = [];
  for (const [s, w] of [[11, 15], [12, 16]] as const) {
    const shoulder = points[s], wrist = points[w];
    if (!shoulder || !wrist || (shoulder.visibility ?? 0) < flapTuning.minVisibility || (wrist.visibility ?? 0) < flapTuning.minVisibility) continue;
    heights.push((shoulder.y - wrist.y) / width);
  }
  return heights.length ? heights.reduce((a, b) => a + b, 0) / heights.length : null;
}

/**
 * Turns arm heights into flaps with hysteresis: arms must go above the shoulders and then come
 * back down below them. Small jitter around one threshold never triggers a flap.
 * Power grows with the size of the stroke (0.6 to 1.6).
 */
export class FlapDetector {
  private raised = false;
  private peak = -Infinity;
  update(height: number | null): number | null {
    if (height === null) { this.raised = false; this.peak = -Infinity; return null; }
    if (height >= flapTuning.raised) { this.raised = true; this.peak = Math.max(this.peak, height); return null; }
    if (this.raised && height <= flapTuning.lowered) {
      const power = Math.min(1.6, Math.max(.6, (this.peak - height) / 1.2));
      this.raised = false; this.peak = -Infinity;
      return power;
    }
    return null;
  }
}

/** Each wave offers two foods of different roles, one high and one low, so every catch is a choice. */
export function flapWaves(foods: FlapFood[], count: number, random: () => number = Math.random): FlapWave[] {
  const byRole = new Map(roles.map(role => [role, foods.filter(food => food.role === role)]));
  const usable = roles.filter(role => byRole.get(role)!.length);
  if (usable.length < 2) return [];
  const pick = (role: Role) => { const list = byRole.get(role)!; return list[Math.floor(random() * list.length)]; };
  const pairs = usable.flatMap((a, i) => usable.slice(i + 1).map(b => [a, b] as const));
  const waves: FlapWave[] = [];
  let flip = random() < .5;
  while (waves.length < count) {
    const block = [...pairs];
    for (let i = block.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [block[i], block[j]] = [block[j], block[i]]; }
    for (const [a, b] of block) {
      if (waves.length >= count) break;
      flip = !flip;
      waves.push(flip ? [pick(a), pick(b)] : [pick(b), pick(a)]);
    }
  }
  return waves;
}

// Scoring knobs follow the game design draft (v2.0); all values are provisional.
export const flapScoring = { catchPoints: 100, comboPoints: 20, plateBonus: 150, multipliers: [1, 1.2, 1.5, 2] };
export function chainMultiplier(chain: number): number {
  const m = flapScoring.multipliers;
  return m[Math.min(chain, m.length - 1)];
}

export type CatchResult = { points: number; chain: number; combo: boolean; plate: boolean };
/** Tracks combos (a different role from the previous catch), chains and completed plates. */
export class FlapScore {
  score = 0; chain = 0; maxChain = 0; plates = 0;
  private plate: Role[] = [];
  private previous: Role | null = null;
  catch(role: Role): CatchResult {
    const combo = this.previous !== null && this.previous !== role;
    this.chain = combo ? this.chain + 1 : 0;
    this.maxChain = Math.max(this.maxChain, this.chain);
    this.previous = role;
    this.plate = combo ? [...this.plate, role].slice(-roles.length) : [role];
    let points = Math.round(flapScoring.catchPoints * chainMultiplier(this.chain)) + (combo ? flapScoring.comboPoints : 0);
    const plate = new Set(this.plate).size === roles.length;
    if (plate) { points += flapScoring.plateBonus; this.plates++; this.plate = []; }
    this.score += points;
    return { points, chain: this.chain, combo, plate };
  }
  /** A missed wave or a storm hit breaks the chain but never removes points. */
  breakChain(): boolean {
    const had = this.chain > 0;
    this.chain = 0; this.previous = null; this.plate = [];
    return had;
  }
}

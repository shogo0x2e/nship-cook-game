import test from 'node:test';
import assert from 'node:assert/strict';
import { armHeight, FlapDetector, FlapScore, flapWaves, chainMultiplier, type FlapFood } from '../src/flap.ts';

const pose = (lift: number, visibility = 1) => {
  const points = Array.from({ length: 33 }, () => ({ x: .5, y: .6, visibility: 0 }));
  points[11] = { x: .6, y: .55, visibility }; points[12] = { x: .4, y: .55, visibility };
  points[15] = { x: .75, y: .55 - lift, visibility }; points[16] = { x: .25, y: .55 - lift, visibility };
  return points;
};

test('arm height is measured in shoulder widths and pauses when arms are not visible', () => {
  assert.equal(armHeight(pose(.1))!.toFixed(2), '0.50');
  assert.equal(armHeight(pose(-.2))!.toFixed(2), '-1.00');
  assert.equal(armHeight(pose(.1, .2)), null);
  assert.equal(armHeight([]), null);
});

test('a flap needs the arms to go above the shoulders and back down', () => {
  const detector = new FlapDetector();
  assert.equal(detector.update(.1), null, 'jitter near the shoulders never flaps');
  assert.equal(detector.update(-.5), null, 'lowering without raising first does not flap');
  assert.equal(detector.update(.6), null);
  const power = detector.update(-.8);
  assert.ok(power !== null && power >= .6 && power <= 1.6);
  assert.equal(detector.update(-.9), null, 'one stroke gives one flap');
  detector.update(.6); assert.equal(detector.update(null), null, 'losing tracking resets the stroke');
  assert.equal(detector.update(-.8), null);
});

test('bigger strokes give stronger flaps', () => {
  const small = new FlapDetector(); small.update(.4); const a = small.update(-.25)!;
  const big = new FlapDetector(); big.update(.9); const b = big.update(-1.1)!;
  assert.ok(b > a);
});

const foods: FlapFood[] = [
  { id: 'rice', name: 'ごはん', emoji: '🍚', role: 'staple' }, { id: 'bread', name: 'パン', emoji: '🍞', role: 'staple' },
  { id: 'chicken', name: 'とりにく', emoji: '🍗', role: 'protein' }, { id: 'egg', name: 'たまご', emoji: '🥚', role: 'protein' },
  { id: 'carrot', name: 'にんじん', emoji: '🥕', role: 'vegetable' }, { id: 'tomato', name: 'トマト', emoji: '🍅', role: 'vegetable' },
];

test('every wave offers two foods of different roles', () => {
  const waves = flapWaves(foods, 30);
  assert.equal(waves.length, 30);
  for (const [upper, lower] of waves) assert.notEqual(upper.role, lower.role);
  assert.deepEqual(flapWaves(foods.filter(food => food.role === 'staple'), 5), []);
});

test('different roles in a row build a chain, and three roles complete a plate', () => {
  const score = new FlapScore();
  assert.deepEqual(score.catch('staple'), { points: 100, chain: 0, combo: false, plate: false });
  assert.deepEqual(score.catch('protein'), { points: 140, chain: 1, combo: true, plate: false });
  assert.deepEqual(score.catch('vegetable'), { points: 320, chain: 2, combo: true, plate: true });
  assert.equal(score.plates, 1);
  assert.deepEqual(score.catch('vegetable'), { points: 100, chain: 0, combo: false, plate: false });
  assert.equal(score.score, 660);
});

test('a broken chain keeps the points and caps the multiplier at 2.0', () => {
  const score = new FlapScore();
  score.catch('staple'); score.catch('protein');
  assert.equal(score.breakChain(), true);
  assert.equal(score.chain, 0); assert.equal(score.score, 240);
  assert.equal(score.breakChain(), false);
  assert.equal(chainMultiplier(9), 2);
});

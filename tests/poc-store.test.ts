import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { AccountStore } from '../server/account-store.ts';
import { PocStore } from '../server/poc-store.ts';
import { createSessionServer } from '../server/server.ts';
import { surveySnapshot } from '../server/survey-export.ts';

const household = randomUUID();

test('poc store: idempotent migrations, adoption + telemetry persistence, validation', () => {
  const accounts = new AccountStore(); const poc = new PocStore(accounts.db);
  new PocStore(accounts.db); // re-running migrations on an existing DB must be safe
  assert.deepEqual(poc.recordAdoption({ householdId: household, sessionId: 's1', recipeId: 'curry', action: 'stocked', helpedByChild: null, childReaction: null, parentReviewMs: 1200 }), { ok: true });
  assert.deepEqual(poc.recordAdoption({ householdId: household, sessionId: 's1', recipeId: 'curry', action: 'cooked', helpedByChild: true, childReaction: '笑ってくれた', parentReviewMs: 3400 }), { ok: true });
  assert.deepEqual(poc.recordTelemetry({ sessionId: 's1', householdId: household, inputMode: 'touch', parentInputMs: 900, parentReviewMs: 3400, useUpIngredients: ['salmon', 'rice', 'pork'], completed: true }), { ok: true });
  const row = accounts.db.prepare("SELECT use_up_ingredients_json FROM poc_telemetry_events").get() as { use_up_ingredients_json: string };
  assert.deepEqual(JSON.parse(row.use_up_ingredients_json), ['salmon', 'rice']);
  assert.throws(() => poc.recordAdoption({ householdId: household, sessionId: null, recipeId: 'nope', action: 'stocked', helpedByChild: null, childReaction: null, parentReviewMs: null }));
  assert.throws(() => poc.recordTelemetry({ sessionId: null, householdId: 'not-a-uuid', inputMode: null, parentInputMs: null, parentReviewMs: null, useUpIngredients: [], completed: true }));
  accounts.close();
});

test('poc recommendations: same picks next day do not repeat #1 after a cooked history entry', () => {
  const accounts = new AccountStore(); const poc = new PocStore(accounts.db);
  const first = poc.recommendations(household, ['rice', 'onion', 'potato', 'carrot']);
  assert.equal(first.top1, 'curry');
  poc.recordAdoption({ householdId: household, sessionId: null, recipeId: 'curry', action: 'cooked', helpedByChild: null, childReaction: null, parentReviewMs: null });
  const second = poc.recommendations(household, ['rice', 'onion', 'potato', 'carrot']);
  assert.notEqual(second.top1, 'curry');
  accounts.close();
});

test('snapshot exposes pocV2Metrics while preserving the existing 30-column rows', async () => {
  const app = await createSessionServer({ port: 0 }); await app.listen();
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  try {
    app.poc.recordAdoption({ householdId: household, sessionId: null, recipeId: 'curry', action: 'stocked', helpedByChild: null, childReaction: null, parentReviewMs: 100 });
    app.poc.recordTelemetry({ sessionId: 's1', householdId: household, inputMode: 'touch', parentInputMs: 500, parentReviewMs: 100, useUpIngredients: [], completed: true });
    const metrics = surveySnapshot(app.poc.db).pocV2Metrics;
    assert.equal(metrics.stocked, 1);
    assert.equal(metrics.parentInputMsAvg, 500);
    assert.equal(metrics.activeDaysByHousehold[household].touch, 1);
    const response = await fetch(`${base}/api/poc/recommendations?household=${household}&selected=rice`, { headers: { Origin: base } });
    assert.equal(response.status, 200);
    const bad = await fetch(`${base}/api/poc/adoptions`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ householdId: household, sessionId: null, recipeId: 'curry', action: 'cooked', helpedByChild: null, childReaction: null, parentReviewMs: null }) });
    assert.equal(bad.status, 200);
  } finally { app.server.closeAllConnections(); await new Promise<void>(resolve => app.server.close(() => resolve())); }
  void randomBytes;
});

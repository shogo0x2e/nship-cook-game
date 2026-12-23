import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createSessionServer } from '../server/server.ts';

const app = await createSessionServer({ port: 0 }); await app.listen();
const base = `http://127.0.0.1:${app.server.address().port}`;
const browser = await chromium.launch({ channel: process.env.E2E_BROWSER ?? 'chrome', headless: true });
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Synthetic denial', 'NotAllowedError'); }; });
  await page.goto(`${base}/?demo=1`);
  await page.locator('main[data-screen="intro"]').waitFor();
  assert.equal(await page.title(), 'Coto | 食材選びから始める、共働き家庭の親子のごはんづくり');
  assert.equal(await (await fetch(`${base}/manifest.webmanifest`)).json().then(m => m.name), 'Coto');
  assert.equal(await (await fetch(`${base}/sw.js`)).status, 200);
  const swText = await (await fetch(`${base}/sw.js`)).text();
  assert.match(swText, /startsWith\('\/api\/'\)/);
  // Service worker registration is best-effort over http in some browsers; assert the script loads.
  await page.fill('[name="age"]', '5');
  await page.locator('#participant-form button').click();
  await page.locator('main[data-screen="camera"]').waitFor();
  // 2-choice input selector
  assert.match(await page.locator('[data-action="start-touch-game"]').innerText(), /タッチであそぶ/);
  assert.match(await page.locator('[data-action="start-camera-game"]').innerText(), /カメラであそぶ/);
  await page.locator('[data-action="start-touch-game"]').click();
  await page.setViewportSize({ width: 844, height: 390 });
  await page.locator('.native-game').waitFor();
  await page.locator('[data-game="start"]').click();
  await page.locator('[data-game="finish"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-action="go"][data-stage="handoff"]').click();
  await page.locator('[data-action="go"][data-stage="recipes"]').click();
  await page.locator('main[data-screen="recipes"]').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'horizontal overflow on recipes');
  assert.match(await page.locator('main h1').innerText(), /今週の候補ストック/);
  // Use-up picker: pick 2, confirm, then stock a recipe and cook another.
  await page.locator('[data-action="toggle-use-up"][data-food="salmon"]').click();
  await page.locator('[data-action="toggle-use-up"][data-food="rice"]').click();
  await page.locator('[data-action="toggle-use-up"][data-food="pork"]').click(); // capped at 2
  assert.equal(await page.locator('.use-up-picker .selection-count').innerText(), '2 / 2 個');
  await page.locator('[data-action="confirm-use-up"]').click();
  assert.match(await page.locator('.use-up-picker.is-done').innerText(), /鮭・ごはん/);
  await page.locator('[data-action="stock-recipe"]').first().click();
  assert.ok(await page.locator('.stocked-section').count());
  await page.locator('[data-action="cook-recipe"]').first().click();
  await page.locator('#cook-prompt').waitFor();
  await page.locator('#cook-prompt select').selectOption('yes');
  await page.locator('#cook-prompt textarea').fill('笑ってくれた');
  await page.locator('[data-action="cook-confirm"]').click();
  assert.equal(await page.locator('#cook-prompt').count(), 0);
  await page.screenshot({ path: 'test-results/coto/recipes.png' }).catch(() => {});
  console.log('PASS coto: manifest/SW, touch choice, use-up picker, stock/cooked adoption, 390x844 layout');
  await context.close();
} finally { await browser.close(); app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); }
assert.deepEqual(errors, []);

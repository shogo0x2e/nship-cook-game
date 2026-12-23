import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createSessionServer } from '../server/server.ts';

const app = await createSessionServer({port:0}); await app.listen();
const base = `http://127.0.0.1:${app.server.address().port}`;
const browser = await chromium.launch({channel:process.env.E2E_BROWSER ?? 'chrome',headless:true,args:['--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
const page = await browser.newPage({viewport:{width:1180,height:860}});
const errors=[],requests=[];
page.on('pageerror',e=>errors.push(e.message)); page.on('request',r=>requests.push(r.url()));
const check=name=>console.log(`PASS ${name}`);
const stage=page.locator('#stage');
await mkdir('test-results/flap',{recursive:true});
try {
  // Synthetic arms flap twice a second; no real camera is used.
  await page.goto(`${base}/flap.html?sample=flap`);
  await page.click('#start-camera');
  await page.waitForFunction(()=>document.querySelector('#stage')?.dataset.tracked==='true');
  await page.waitForFunction(()=>document.querySelector('#stage')?.dataset.phase==='playing',null,{timeout:8000});
  check('visible arms start the countdown and the round');
  await page.waitForFunction(()=>Number(document.querySelector('#stage')?.dataset.flaps)>=3,null,{timeout:8000});
  check('raising and lowering both arms flaps the bird');
  await page.screenshot({path:'test-results/flap/01-camera-play.png'});
  await page.click('#quit');
  assert.equal(await stage.getAttribute('data-phase'),'setup');
  // Without a camera, the space key flaps and a full 45-second round reaches the result.
  await page.click('#start-demo');
  await page.waitForFunction(()=>document.querySelector('#stage')?.dataset.phase==='playing',null,{timeout:6000});
  const timer=setInterval(()=>page.keyboard.press('Space').catch(()=>{}),420);
  await page.waitForFunction(()=>document.querySelector('#stage')?.dataset.phase==='finished',null,{timeout:60000});
  clearInterval(timer);
  assert.equal(await page.locator('#result').isVisible(),true);
  assert.ok(Number(await stage.getAttribute('data-flaps'))>10);
  await page.screenshot({path:'test-results/flap/02-result.png'});
  check('the keyboard round finishes after 45 seconds and shows the basket');
  assert.deepEqual(requests.filter(url=>url.includes('/api/')),[],'the trial page sends nothing to the server');
  check('no API requests are made');
  assert.deepEqual(errors,[]);
} finally { await browser.close(); app.server.closeAllConnections(); await new Promise(resolve=>app.server.close(resolve)); }

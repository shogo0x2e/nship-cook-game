import './flap.css';
import data from './experience-data.json';
import { PoseCamera, type CameraSource, type Tracking } from './pose';
import { armHeight, FlapDetector, FlapScore, flapWaves, chainMultiplier, type FlapFood, type Role } from './flap';
import type { IngredientId, Evidence } from './game';

// A standalone trial page: nothing is saved or sent. The server CSP blocks inline style attributes, so colors live in flap.css.
// Kept in sync with the role colors in flap.css. Camera frames and landmarks stay on this device.
const W = 960, H = 540, GROUND = 488, ROUND = 45, BIRD_X = 230;
const roleName: Record<Role, string> = { staple: 'ごはん・パン・めん', protein: 'おにく・おさかな・たまご', vegetable: 'やさい' };
const roleColor: Record<Role, string> = { staple: '#E8A317', protein: '#E5484D', vegetable: '#2E9E5B' };
const foods: FlapFood[] = data.foods.map(food => ({ id: food.id as IngredientId, name: food.childName, emoji: food.emoji, role: food.group as Role }));
const params = new URLSearchParams(location.search);

const root = document.querySelector<HTMLDivElement>('#app')!;
root.innerHTML = `
<header class="flap-header"><h1>食材パタパタ</h1><p>腕をパタパタして飛び、食材を集める試作です。このページの結果は保存・送信しません。</p></header>
<main class="flap-main">
  <section class="flap-stage" id="stage" data-phase="setup">
    <canvas id="flap-canvas" aria-label="食材パタパタの遊び場"></canvas>
    <video id="flap-video" class="flap-preview" autoplay muted playsinline hidden></video>
    <div class="flap-note" id="note" role="status"></div>
    <div class="flap-overlay" id="setup">
      <div class="flap-card">
        <h2>腕をパタパタして、食材を集めよう</h2>
        <p>腕を肩より上に上げて、下ろすと羽ばたきます。上と下に食材がならんで飛んでくるので、すきなほうを取ろう。</p>
        <p>前と<b>ちがう種類</b>（ごはん・おかず・やさい）を取るとコンボ。3種類そろうと、おさら完成ボーナス。</p>
        <div class="flap-row"><button class="flap-button" id="start-camera">カメラで遊ぶ</button><button class="flap-button ghost" id="start-demo">カメラなしで遊ぶ</button></div>
        <p class="flap-small" id="setup-status">カメラなしでは、スペースキーか画面のタップで羽ばたきます。</p>
      </div>
    </div>
    <div class="flap-overlay" id="result" hidden>
      <div class="flap-card">
        <h2>おつかれさま！</h2>
        <div class="flap-stats"><div><small>とくてん</small><b id="r-score">0</b></div><div><small>さいだい連鎖</small><b id="r-chain">0</b></div><div><small>おさら完成</small><b id="r-plates">0</b></div></div>
        <div class="flap-basket" id="r-basket"></div>
        <p class="flap-small">集めた食材は、このあと料理を決めるときのヒントにする想定です（この試作ページでは料理は決めません）。</p>
        <div class="flap-row"><button class="flap-button" id="again">もう一度</button><button class="flap-button ghost" id="back">遊び方を選びなおす</button></div>
      </div>
    </div>
  </section>
  <aside class="flap-side">
    <div class="flap-box"><h3>腕の高さ</h3><div class="flap-meter"><i id="meter"></i><span class="flap-line up"></span><span class="flap-line down"></span></div><p class="flap-small">上の線より上げて、下の線より下ろすと1回羽ばたきます。</p><p class="flap-small">羽ばたいた回数：<b id="flaps">0</b></p><button class="flap-button ghost" id="quit">最初の画面にもどる</button></div>
    <div class="flap-box"><h3>3つの種類</h3>${(Object.keys(roleName) as Role[]).map(role => `<p class="flap-role role-${role}"><span></span>${roleName[role]}</p>`).join('')}<p class="flap-small">ちがう種類を続けて取ると、得点が1.2〜2.0倍になります（試作の仮の数字です）。</p></div>
  </aside>
</main>`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = $('stage'), canvas = $<HTMLCanvasElement>('flap-canvas'), video = $<HTMLVideoElement>('flap-video');
const ctx = canvas.getContext('2d')!;
const fit = () => { const dpr = Math.min(2, devicePixelRatio || 1); canvas.width = W * dpr; canvas.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
fit();

type Item = { kind: 'food'; food: FlapFood; x: number; y: number; wave: number; fade?: number } | { kind: 'storm'; x: number; y: number; wave: number };
type Phase = 'setup' | 'waiting' | 'countdown' | 'playing' | 'paused' | 'finished';
let phase: Phase = 'setup', input: 'camera' | 'demo' = 'demo';
let t = ROUND, countdown = 3, spawnIn = .6, waveNo = 0, flapCount = 0, lostFor = 0;
let items: Item[] = [], pops: { x: number; y: number; life: number; text: string; color: string }[] = [];
let waves = flapWaves(foods, 64), score = new FlapScore();
let caughtWave = new Set<number>(), checkedWave = new Set<number>();
let evidence = {} as Evidence;
const bird = { y: 260, vy: 0, wing: 0, stun: 0 };
const clouds = Array.from({ length: 6 }, (_, i) => ({ x: i * 190, y: 40 + (i * 53) % 160, s: .6 + (i % 3) * .25 }));
let hills = 0, lastFrame = 0, tracked = false;
const detector = new FlapDetector();
let camera: CameraSource | null = null;
let audio: AudioContext | null = null;

function setPhase(next: Phase) { phase = next; stage.dataset.phase = next; }
function note(text: string) { $('note').textContent = text; $('note').hidden = !text; }
function beep(freq: number, length = .08, type: OscillatorType = 'sine', volume = .05) {
  try {
    audio ??= new AudioContext();
    const osc = audio.createOscillator(), gain = audio.createGain();
    osc.type = type; osc.frequency.value = freq; gain.gain.value = volume;
    osc.connect(gain); gain.connect(audio.destination);
    gain.gain.exponentialRampToValueAtTime(.0001, audio.currentTime + length);
    osc.start(); osc.stop(audio.currentTime + length);
  } catch { /* sound is optional */ }
}

function flap(power: number) {
  if (phase !== 'playing' || bird.stun > 0) return;
  bird.vy = -(300 + 120 * power); bird.wing = 1; flapCount++;
  $('flaps').textContent = String(flapCount); stage.dataset.flaps = String(flapCount);
  beep(520 + Math.random() * 80, .05, 'triangle', .03);
}

function onTracking(tracking: Tracking) {
  const height = armHeight(tracking.points);
  tracked = height !== null;
  stage.dataset.tracked = String(tracked);
  $('meter').style.height = height === null ? '0%' : `${Math.max(0, Math.min(100, (height + 1.2) / 2 * 100))}%`;
  const power = detector.update(height);
  if (power !== null) flap(power);
}

function resetRound() {
  t = ROUND; countdown = 3; spawnIn = .6; waveNo = 0; flapCount = 0; lostFor = 0;
  items = []; pops = []; waves = flapWaves(foods, 64); score = new FlapScore();
  caughtWave = new Set(); checkedWave = new Set();
  evidence = Object.fromEntries(foods.map(food => [food.id, { offered: 0, caught: 0 }])) as Evidence;
  bird.y = 260; bird.vy = 0; bird.stun = 0;
  $('flaps').textContent = '0'; stage.dataset.flaps = '0';
}

async function begin(mode: 'camera' | 'demo') {
  input = mode; resetRound();
  $('setup').hidden = true; $('result').hidden = true;
  if (mode === 'demo') { stopCamera(); setPhase('countdown'); return; }
  setPhase('waiting'); note('カメラを準備しています…');
  if (!camera) {
    camera = params.get('sample') === 'flap' ? new SampleFlapCamera(onTracking) : new PoseCamera(onTracking);
    try { await camera.start(video); video.hidden = false; }
    catch (error) {
      camera = null; setPhase('setup'); note('');
      $('setup').hidden = false;
      $('setup-status').textContent = error instanceof Error && /HTTPS/.test(error.message) ? error.message : 'カメラを使えませんでした。カメラなしで遊べます。';
      return;
    }
  }
  if (phase === 'waiting' && !tracked) note('両肩と両手がうつるようにして、腕を上げてみよう');
}

function stopCamera() { camera?.stop(); camera = null; video.hidden = true; tracked = false; }

function finish() {
  setPhase('finished'); note('');
  $('r-score').textContent = score.score.toLocaleString();
  $('r-chain').textContent = String(score.maxChain);
  $('r-plates').textContent = String(score.plates);
  stage.dataset.score = String(score.score);
  const basket = $('r-basket'); basket.replaceChildren();
  for (const role of Object.keys(roleName) as Role[]) {
    const row = document.createElement('div'); row.className = `role-${role}`;
    const label = document.createElement('small'); label.textContent = `${roleName[role]}　`;
    const got = foods.filter(food => food.role === role && evidence[food.id].caught > 0);
    row.append(label, got.length ? got.map(food => food.emoji + (evidence[food.id].caught > 1 ? `×${evidence[food.id].caught}` : '')).join('　') : 'なし');
    basket.append(row);
  }
  $('result').hidden = false;
  beep(660, .12, 'triangle'); setTimeout(() => beep(880, .2, 'triangle'), 130);
}

function spawnWave() {
  const wave = waves[waveNo % waves.length], id = ++waveNo;
  const speedUp = 1 + (ROUND - t) / ROUND * .35;
  const stormSlot = Math.random() < .25 ? (Math.random() < .5 ? 0 : 1) : -1;
  [[70, 200], [300, 440]].forEach(([a, b], slot) => {
    const y = a + Math.random() * (b - a);
    if (slot === stormSlot) { items.push({ kind: 'storm', x: W + 60, y, wave: id }); return; }
    const food = wave[slot]; evidence[food.id].offered++;
    items.push({ kind: 'food', food, x: W + 60, y, wave: id });
  });
  speed = 230 * speedUp;
}
let speed = 230;

function update(dt: number) {
  hills = (hills + dt * 40) % 400;
  for (const c of clouds) { c.x -= dt * 25 * c.s; if (c.x < -140) c.x = W + 60; }
  bird.wing = Math.max(0, bird.wing - dt * 4);
  if (phase === 'waiting') {
    bird.y = 260 + Math.sin(performance.now() / 300) * 10;
    if (tracked) { note(''); setPhase('countdown'); }
    return;
  }
  if (phase === 'countdown') {
    bird.y = 260 + Math.sin(performance.now() / 300) * 10;
    countdown -= dt;
    if (countdown <= 0) { setPhase('playing'); beep(990, .15, 'triangle'); }
    return;
  }
  if (input === 'camera' && (phase === 'playing' || phase === 'paused')) {
    lostFor = tracked ? 0 : lostFor + dt;
    if (phase === 'playing' && lostFor > .8) { setPhase('paused'); note('両肩と両手がうつるようにしてね（時間は止まっています）'); }
    if (phase === 'paused' && tracked) { setPhase('playing'); note(''); }
  }
  if (phase !== 'playing') return;
  t -= dt;
  if (t <= 0) { t = 0; finish(); return; }
  bird.stun = Math.max(0, bird.stun - dt);
  bird.vy = Math.min(480, bird.vy + 1100 * dt);
  bird.y += bird.vy * dt;
  if (bird.y < 60) { bird.y = 60; bird.vy = 0; }
  if (bird.y > GROUND - 26) { bird.y = GROUND - 26; bird.vy = 0; }
  spawnIn -= dt;
  if (spawnIn <= 0) { spawnWave(); spawnIn = 1.55 - (ROUND - t) / ROUND * .3; }
  for (const item of items) {
    item.x -= speed * dt;
    const distance = Math.hypot(item.x - BIRD_X, item.y - bird.y);
    if (item.kind === 'food' && item.fade === undefined && distance < 46 && !caughtWave.has(item.wave)) {
      caughtWave.add(item.wave); item.fade = 0; take(item.food, item.x, item.y);
    } else if (item.kind === 'storm' && distance < 50 && bird.stun <= 0) {
      bird.stun = .7; bird.vy = 260;
      if (score.breakChain()) pops.push({ x: BIRD_X, y: bird.y - 40, life: 1, text: '連鎖が切れた', color: '#3b4a5a' });
      beep(140, .25, 'sawtooth', .05);
    }
    // Only one food per wave: the other fades away and is never marked as disliked.
    if (item.kind === 'food' && item.fade === undefined && caughtWave.has(item.wave)) item.fade = 1;
    if (item.kind === 'food' && item.fade !== undefined) item.fade -= dt * 3;
  }
  for (let id = 1; id <= waveNo; id++) {
    if (checkedWave.has(id)) continue;
    const rest = items.filter(item => item.wave === id && item.kind === 'food');
    if (!rest.length || rest.every(item => item.x < BIRD_X - 60)) {
      checkedWave.add(id);
      if (!caughtWave.has(id) && score.breakChain()) pops.push({ x: BIRD_X, y: bird.y - 40, life: 1, text: '取りのがして連鎖が切れた', color: '#3b4a5a' });
    }
  }
  items = items.filter(item => item.x > -80 && !(item.kind === 'food' && item.fade !== undefined && item.fade <= 0));
  for (const pop of pops) { pop.life -= dt; pop.y -= dt * 40; }
  pops = pops.filter(pop => pop.life > 0);
}

function take(food: FlapFood, x: number, y: number) {
  evidence[food.id].caught++;
  const result = score.catch(food.role);
  const text = `+${result.points}${result.chain ? `  ${result.chain}連鎖` : ''}${result.plate ? '  おさら完成！' : ''}`;
  pops.push({ x, y: y - 30, life: 1.1, text, color: result.plate ? '#F26B3A' : roleColor[food.role] });
  beep(result.plate ? 880 : result.combo ? 740 : 620, result.plate ? .2 : .09, 'square', .035);
}

const font = (weight: number, size: number) => `${weight} ${size}px "Hiragino Maru Gothic ProN","Hiragino Sans","Noto Sans JP",sans-serif`;
function round(x: number, y: number, w: number, h: number, r: number) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }

function drawBackground() {
  const sky = ctx.createLinearGradient(0, 0, 0, H); sky.addColorStop(0, '#6cc4ef'); sky.addColorStop(1, '#d6f0fb');
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(255,255,255,.9)';
  for (const c of clouds) { ctx.beginPath(); ctx.arc(c.x, c.y, 22 * c.s + 10, 0, 7); ctx.arc(c.x + 30, c.y - 10, 28 * c.s + 10, 0, 7); ctx.arc(c.x + 62, c.y, 22 * c.s + 10, 0, 7); ctx.fill(); }
  ctx.fillStyle = '#9fd89a';
  for (let i = -1; i < 4; i++) { ctx.beginPath(); ctx.ellipse(i * 400 - hills * .5 + 200, GROUND + 10, 260, 70, 0, Math.PI, 0); ctx.fill(); }
  ctx.fillStyle = '#7cc46f'; ctx.fillRect(0, GROUND, W, H - GROUND);
  ctx.fillStyle = '#6aae5e'; for (let x = -((hills * 2) % 48); x < W; x += 48) ctx.fillRect(x, GROUND + 14, 28, 6);
}

function drawItem(item: Item) {
  if (item.kind === 'storm') {
    ctx.fillStyle = '#56606e'; ctx.beginPath();
    ctx.arc(item.x - 22, item.y + 4, 22, 0, 7); ctx.arc(item.x, item.y - 10, 28, 0, 7); ctx.arc(item.x + 24, item.y + 4, 22, 0, 7); ctx.fill();
    ctx.fillStyle = '#FFD43B'; ctx.beginPath();
    ctx.moveTo(item.x + 2, item.y + 10); ctx.lineTo(item.x - 12, item.y + 38); ctx.lineTo(item.x - 1, item.y + 36); ctx.lineTo(item.x - 8, item.y + 60);
    ctx.lineTo(item.x + 14, item.y + 28); ctx.lineTo(item.x + 3, item.y + 30); ctx.lineTo(item.x + 12, item.y + 10); ctx.fill();
    return;
  }
  ctx.globalAlpha = item.fade === undefined ? 1 : Math.max(0, item.fade);
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(item.x, item.y, 32, 0, 7); ctx.fill();
  ctx.lineWidth = 6; ctx.strokeStyle = roleColor[item.food.role]; ctx.stroke();
  ctx.font = '36px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(item.food.emoji, item.x, item.y + 2);
  ctx.globalAlpha = 1;
}

function drawBird() {
  if (bird.stun > 0 && Math.floor(bird.stun * 12) % 2) return;
  ctx.save(); ctx.translate(BIRD_X, bird.y); ctx.rotate(Math.max(-.5, Math.min(.6, bird.vy / 700)));
  ctx.fillStyle = '#b5793c'; round(-20, 18, 40, 22, 6); ctx.fill();
  ctx.strokeStyle = '#8a5527'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(0, 18, 16, Math.PI, 0); ctx.stroke();
  ctx.fillStyle = '#FFD54A'; ctx.beginPath(); ctx.ellipse(0, 0, 34, 28, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#FFE89A'; ctx.beginPath(); ctx.ellipse(6, 8, 20, 14, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#F5B92E'; ctx.save(); ctx.translate(-8, -2); ctx.rotate(-.9 * bird.wing + .5); ctx.beginPath(); ctx.ellipse(-14, 0, 22, 11, 0, 0, 7); ctx.fill(); ctx.restore();
  ctx.fillStyle = '#1d2b2a'; ctx.beginPath(); ctx.arc(16, -8, 4.5, 0, 7); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(17.5, -9.5, 1.6, 0, 7); ctx.fill();
  ctx.fillStyle = '#F26B3A'; ctx.beginPath(); ctx.moveTo(30, -4); ctx.lineTo(44, 1); ctx.lineTo(30, 6); ctx.fill();
  ctx.fillStyle = '#00665C'; round(-26, -24, 50, 8, 4); ctx.fill();
  ctx.restore();
}

function drawHud() {
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,255,255,.92)'; round(16, 14, 200, 54, 16); ctx.fill();
  ctx.fillStyle = '#1d2b2a'; ctx.textAlign = 'left'; ctx.font = font(500, 14); ctx.fillText('とくてん', 30, 32);
  ctx.font = font(800, 28); ctx.fillText(score.score.toLocaleString(), 30, 54);
  const tw = 360, tx = (W - tw) / 2;
  ctx.fillStyle = 'rgba(255,255,255,.92)'; round(tx, 18, tw, 22, 11); ctx.fill();
  ctx.fillStyle = t < 10 ? '#F26B3A' : '#00665C'; round(tx + 3, 21, Math.max(0, (tw - 6) * (t / ROUND)), 16, 8); ctx.fill();
  ctx.fillStyle = '#1d2b2a'; ctx.textAlign = 'center'; ctx.font = font(800, 16); ctx.fillText(`${Math.ceil(t)}秒`, W / 2, 54);
  ctx.fillStyle = score.chain ? '#F26B3A' : 'rgba(255,255,255,.92)'; round(W - 216, 14, 200, 54, 16); ctx.fill();
  ctx.fillStyle = score.chain ? '#fff' : '#1d2b2a'; ctx.textAlign = 'right'; ctx.font = font(500, 14); ctx.fillText('連鎖', W - 30, 32);
  ctx.font = font(800, 26); ctx.fillText(`${score.chain}　×${chainMultiplier(score.chain).toFixed(1)}`, W - 30, 54);
  ctx.textAlign = 'center';
  for (const pop of pops) {
    ctx.globalAlpha = Math.min(1, pop.life * 1.5); ctx.font = font(800, 22);
    ctx.lineWidth = 5; ctx.strokeStyle = '#fff'; ctx.strokeText(pop.text, pop.x, pop.y);
    ctx.fillStyle = pop.color; ctx.fillText(pop.text, pop.x, pop.y);
  }
  ctx.globalAlpha = 1;
  if (phase === 'countdown') {
    ctx.fillStyle = 'rgba(255,255,255,.95)'; ctx.beginPath(); ctx.arc(W / 2, H / 2, 70, 0, 7); ctx.fill();
    ctx.fillStyle = '#00665C'; ctx.font = font(800, 72); ctx.fillText(String(Math.max(1, Math.ceil(countdown))), W / 2, H / 2 + 4);
    ctx.fillStyle = '#1d2b2a'; ctx.font = font(800, 18);
    ctx.fillText(input === 'camera' ? '腕を上げて、パタパタ！' : 'スペースかタップで羽ばたく', W / 2, H / 2 + 104);
  }
}

function frame(now: number) {
  const dt = Math.min(.05, (now - (lastFrame || now)) / 1000); lastFrame = now;
  update(dt);
  drawBackground();
  for (const item of items) drawItem(item);
  drawBird();
  if (phase !== 'setup') drawHud();
  requestAnimationFrame(frame);
}

addEventListener('keydown', event => {
  if (input === 'demo' && ['Space', 'ArrowUp', 'KeyW'].includes(event.code)) { event.preventDefault(); flap(1); }
});
canvas.addEventListener('pointerdown', event => { if (input === 'demo') { event.preventDefault(); flap(1); } });
$('start-camera').addEventListener('click', () => void begin('camera'));
$('start-demo').addEventListener('click', () => void begin('demo'));
$('again').addEventListener('click', () => void begin(input));
const toSetup = () => { stopCamera(); resetRound(); setPhase('setup'); note(''); $('result').hidden = true; $('setup').hidden = false; };
$('back').addEventListener('click', toSetup);
$('quit').addEventListener('click', toSetup);
addEventListener('pagehide', stopCamera);
requestAnimationFrame(frame);

/** Synthetic arms that flap twice a second, for automated checks without a real camera (?sample=flap). */
class SampleFlapCamera implements CameraSource {
  private frame = 0;
  private stream?: MediaStream;
  private stopped = false;
  constructor(private callback: (tracking: Tracking) => void) {}
  async start(target: HTMLVideoElement) {
    const source = document.createElement('canvas'); source.width = 640; source.height = 480;
    const g = source.getContext('2d')!;
    this.stream = source.captureStream(30); target.srcObject = this.stream;
    const tick = (now: number) => {
      if (this.stopped) return;
      const lift = Math.sin(now / 1000 * Math.PI * 4) > 0 ? .1 : -.25;
      const points = Array.from({ length: 33 }, () => ({ x: .5, y: .6, visibility: 0 }));
      const put = (i: number, x: number, y: number) => { points[i] = { x, y, visibility: 1 }; };
      put(11, .6, .55); put(12, .4, .55); put(15, .75, .55 - lift); put(16, .25, .55 - lift);
      g.fillStyle = '#e3e9d6'; g.fillRect(0, 0, 640, 480);
      g.strokeStyle = '#9caa7b'; g.lineWidth = 14; g.lineCap = 'round';
      for (const [a, b] of [[11, 15], [12, 16], [11, 12]]) { g.beginPath(); g.moveTo(points[a].x * 640, points[a].y * 480); g.lineTo(points[b].x * 640, points[b].y * 480); g.stroke(); }
      this.callback({ points, width: 640, height: 480, x: .5, inferenceMs: 0, capturedAt: now });
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
    await target.play();
  }
  stop() { this.stopped = true; cancelAnimationFrame(this.frame); this.stream?.getTracks().forEach(track => track.stop()); }
}

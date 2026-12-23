import '../design/recipe-prototype/style.css';
import './experience-game.css';
import { mountGame } from './game-scene';
import { rolePairSchedule, maxPairs, type IngredientId, type Evidence } from './game';
import { experienceIngredients } from './content';
import { experienceFoodIds } from './experience-protocol';
import data from './experience-data.json';
import { saveExperience, onSaved, onIdChanged, flushOutbox, findLegacyExperience, recoverLegacyExperience } from './experience-sync';
import { initDiagnostics, setDiagnosticContext } from './diagnostics';
import { initAnalytics } from './analytics';
import { prioritizePairs } from './coto';
void initDiagnostics();
const analytics = initAnalytics();
// Coto PoC v2: register the app-shell service worker (network-only for /api/*).
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}); });
}
// Lightweight, dismissible PWA install hint: Android prompt / iOS Safari tip.
let deferredInstall: { prompt: () => Promise<unknown> } | null = null;
window.addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); deferredInstall = event as unknown as typeof deferredInstall; showInstallHint(); });
function showInstallHint() {
  if (localStorage.getItem('coto-install-hint-dismissed') || window.matchMedia('(display-mode: standalone)').matches || document.querySelector('.pwa-install-hint')) return;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const banner = document.createElement('aside');
  banner.className = 'pwa-install-hint';
  banner.innerHTML = isIOS
    ? '<span>Cotoをホーム画面に追加：共有（↑）→「ホーム画面に追加」</span>'
    : '<span>Cotoをホーム画面に追加できます。</span><button type="button" data-pwa-install>追加する</button>';
  banner.insertAdjacentHTML('beforeend', '<button type="button" data-pwa-dismiss aria-label="閉じる">×</button>');
  document.body.append(banner);
  banner.querySelector('[data-pwa-dismiss]')?.addEventListener('click', () => { try { localStorage.setItem('coto-install-hint-dismissed', '1'); } catch {} banner.remove(); });
  banner.querySelector('[data-pwa-install]')?.addEventListener('click', () => { void deferredInstall?.prompt(); banner.remove(); });
}
if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !window.matchMedia('(display-mode: standalone)').matches) showInstallHint();
const groups = ['staple','protein','vegetable'].map(role => data.foods.filter(food => food.group === role).map(food => food.id as IngredientId));
declare global {
 interface Window { cookgameRuntime: {
   saveExperience: typeof saveExperience; onSaved: typeof onSaved; onIdChanged: typeof onIdChanged; flushOutbox: typeof flushOutbox; findLegacyExperience:typeof findLegacyExperience; recoverLegacyExperience:typeof recoverLegacyExperience; setDiagnosticContext: typeof setDiagnosticContext; analytics: typeof analytics;
   mountGame: (container:HTMLElement,options:{input:'camera'|'demo';onFinish:(evidence:Evidence)=>Promise<void>})=>ReturnType<typeof mountGame>;
 }; }
}
window.cookgameRuntime = {
 saveExperience, onSaved, onIdChanged, flushOutbox, findLegacyExperience, recoverLegacyExperience, setDiagnosticContext, analytics,
 mountGame: (container, options) => {
  let useUp: string[] = [];
  try { useUp = JSON.parse(localStorage.getItem('coto-use-up-v1') || '[]'); } catch {}
  return mountGame(container, {
  ...options, catalog: experienceIngredients, allowed: [...experienceFoodIds], schedule: prioritizePairs(rolePairSchedule(groups, maxPairs), useUp),
  canPlay: () => true, onStatus: async status => { if (status === 'playing') analytics.startGame(); }, showPreview: true, autoPrepare: true, startWhenFramed: true, localResult: true, landscapeOnly: true,
  }); },
};
// Shared rendering keeps the review prototype and the shipped experience in sync.
// @ts-expect-error This small HTML view module intentionally remains plain JavaScript.
await import('../design/recipe-prototype/app.js');

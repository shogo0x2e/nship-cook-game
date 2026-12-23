import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSessionServer } from '../server/server.ts';

test('PWA manifest, icons, HTML meta and service worker network-only rules', async () => {
  const manifest = JSON.parse(await readFile(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'Coto');
  assert.equal(manifest.short_name, 'Coto');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.lang, 'ja');
  assert.ok(manifest.icons.some((icon: { sizes: string }) => icon.sizes === '192x192'));
  assert.ok(manifest.icons.some((icon: { sizes: string }) => icon.sizes === '512x512'));
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /apple-mobile-web-app-capable"\s+content="yes"/);
  assert.match(html, /apple-mobile-web-app-title"\s+content="Coto"/);
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon"/);
  const sw = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /request\.method !== 'GET'/);
  assert.match(sw, /startsWith\('\/api\/'\)/);
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  assert.match(sw, /caches\.keys\(\)/);
  for (const file of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) {
    const bytes = await readFile(new URL(`../public/${file}`, import.meta.url));
    assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], file);
  }
});

test('server serves manifest and sw.js with correct content types', async () => {
  const app = await createSessionServer({ port: 0 }); await app.listen();
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  try {
    const manifest = await fetch(`${base}/manifest.webmanifest`);
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers.get('content-type') ?? '', /manifest\+json/);
    const sw = await fetch(`${base}/sw.js`);
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get('content-type') ?? '', /javascript/);
    const icon = await fetch(`${base}/icon-512.png`);
    assert.equal(icon.status, 200);
    assert.match(icon.headers.get('content-type') ?? '', /png/);
  } finally { app.server.closeAllConnections(); await new Promise<void>(resolve => app.server.close(() => resolve())); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createSessionServer} from '../server/server.ts';
import {analyticsEnabled, isStagingHostname} from '../src/analytics.ts';

async function start(options: Parameters<typeof createSessionServer>[0] = {}) {
  const app = await createSessionServer({port: 0, ...options});
  await app.listen();
  return {app, base: `http://127.0.0.1:${(app.server.address() as {port: number}).port}`};
}
async function stop(app: Awaited<ReturnType<typeof createSessionServer>>) {
  app.server.closeAllConnections();
  await new Promise<void>((resolve) => app.server.close(() => resolve()));
}

test('ROBOTS_NOINDEX=1 adds X-Robots-Tag everywhere and serves /robots.txt', async () => {
  const {app, base} = await start({robotsNoindex: true});
  try {
    for (const path of ['/api/version', '/api/runtime-config', '/']) {
      const response = await fetch(base + path);
      assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow', path);
    }
    const robots = await fetch(base + '/robots.txt');
    assert.equal(robots.status, 200);
    assert.equal(robots.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(robots.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(await robots.text(), 'User-agent: *\nDisallow: /\n');
    const head = await fetch(base + '/robots.txt', {method: 'HEAD'});
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal((await fetch(base + '/robots.txt', {method: 'POST'})).status, 405);
  } finally { await stop(app); }
});

test('ROBOTS_NOINDEX unset: no X-Robots-Tag header', async () => {
  const {app, base} = await start();
  try {
    assert.equal((await fetch(base + '/api/version')).headers.get('x-robots-tag'), null);
    assert.equal((await fetch(base + '/')).headers.get('x-robots-tag'), null);
  } finally { await stop(app); }
});

test('ROBOTS_NOINDEX env var enables noindex when options are omitted', async () => {
  process.env.ROBOTS_NOINDEX = '1';
  process.env.DISABLE_ANALYTICS = '1';
  process.env.APP_ENV = 'staging';
  try {
    const {app, base} = await start();
    try {
      assert.equal((await fetch(base + '/api/version')).headers.get('x-robots-tag'), 'noindex, nofollow');
      const config = await (await fetch(base + '/api/runtime-config')).json();
      assert.deepEqual(config, {appEnv: 'staging', robotsNoindex: true, disableAnalytics: true, analyticsEnabled: false});
    } finally { await stop(app); }
  } finally {
    delete process.env.ROBOTS_NOINDEX;
    delete process.env.DISABLE_ANALYTICS;
    delete process.env.APP_ENV;
  }
});

test('/api/runtime-config reports staging analytics-off without touching /api/version shape', async () => {
  const {app, base} = await start({appEnv: 'staging', disableAnalytics: true, robotsNoindex: true});
  try {
    assert.deepEqual(await (await fetch(base + '/api/runtime-config')).json(),
      {appEnv: 'staging', robotsNoindex: true, disableAnalytics: true, analyticsEnabled: false});
    const version = await (await fetch(base + '/api/version')).json();
    assert.deepEqual(Object.keys(version).sort(), ['authentication', 'revision']);
    assert.equal(version.authentication, 'family-account-v1');
  } finally { await stop(app); }
});

test('analytics stays off on staging hosts and when runtime config disables it', () => {
  assert.equal(isStagingHostname('coto-stg.shogo0x2e.com'), true);
  assert.equal(analyticsEnabled('https://coto-stg.shogo0x2e.com/'), false);
  assert.equal(analyticsEnabled('https://coto-stg.shogo0x2e.com/', {analyticsEnabled: true}), false);
  assert.equal(analyticsEnabled('https://cookgame.shogo0x2e.com/', {analyticsEnabled: false}), false);
  assert.equal(analyticsEnabled('https://cookgame.shogo0x2e.com/', {analyticsEnabled: true}), true);
});

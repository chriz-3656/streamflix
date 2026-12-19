const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

// 1. Syntax check CommonJS/browser JS files
const jsFiles = [
  'server.js',
  'lib/streamflix-app.js',
  'desktop/main.js',
  'desktop/preload.js',
  'js/utils.js',
  'js/changelog-popup.js',
  'js/apk-promo.js',
  'js/download-stats.js',
  'js/homepage.js',
  'js/netflix-player.js',
  'js/pwa-register.js',
  'sw.js',
  'scripts/verify.js'
];

for (const file of jsFiles) {
  execFileSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'inherit' });
}

// 2. Syntax check ES module Cloudflare Worker
const workerSrc = fs.readFileSync(path.join(root, 'worker/src/index.js'));
execFileSync(process.execPath, ['--input-type=module', '--check'], { input: workerSrc, stdio: ['pipe', 'inherit', 'inherit'] });

// 3. Verify required files & playlist
const requiredFiles = [
  'index.html',
  'player.html',
  'about.html',
  'download.html',
  '404.html',
  'manifest.webmanifest',
  'sw.js',
  'css/netflix-style.css',
  'playlists/iptvitaly.m3u',
  'CHANGELOG.md'
];
for (const file of requiredFiles) {
  assert.ok(fs.existsSync(path.join(root, file)), `Missing required file: ${file}`);
}

const italyM3u = fs.readFileSync(path.join(root, 'playlists/iptvitaly.m3u'), 'utf8');
assert.ok(italyM3u.includes('#EXTM3U'), 'iptvitaly.m3u must start with #EXTM3U');
assert.ok(italyM3u.includes('Rai 1'), 'iptvitaly.m3u must contain channels');

// 4. Verify SSRF host/IP blocking
const { isBlockedHost, isBlockedIp, createStreamFlixApp } = require('../lib/streamflix-app');

const blockedHosts = [
  'localhost',
  'sub.localhost',
  '127.0.0.1',
  '127.0.0.2',
  '0.0.0.0',
  '169.254.169.254',
  '10.0.0.1',
  '172.16.0.1',
  '192.168.1.1',
  '100.64.0.1',
  '[::1]',
  '::1',
  '[::ffff:127.0.0.1]',
  '2130706433',
  '0x7f000001',
  '127.1',
  'metadata.google.internal'
];
for (const host of blockedHosts) {
  assert.equal(isBlockedHost(host), true, `Expected host to be blocked: ${host}`);
}

assert.equal(isBlockedHost('example.com'), false, 'example.com should be allowed');
assert.equal(isBlockedIp('8.8.8.8'), false, '8.8.8.8 should be allowed');
assert.equal(isBlockedIp('169.254.169.254'), true, '169.254.169.254 should be blocked');

// 5. Verify Express app health, SSRF denial, and static file protection
async function runHttpTests() {
  const app = createStreamFlixApp({ staticDir: root });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/api/relay/health`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.ok, true);

    const blocked = await fetch(`${base}/api/relay?url=${encodeURIComponent('http://127.0.0.1:8080/secret')}`);
    assert.equal(blocked.status, 403);

    const blockedMeta = await fetch(`${base}/api/relay?url=${encodeURIComponent('http://169.254.169.254/latest/meta-data/')}`);
    assert.equal(blockedMeta.status, 403);

    const blockedV6 = await fetch(`${base}/api/relay?url=${encodeURIComponent('http://[::1]:8080/')}`);
    assert.equal(blockedV6.status, 403);

    const blockedProbe = await fetch(`${base}/api/relay/probe?url=${encodeURIComponent('http://127.0.0.1:8080/')}`);
    assert.equal(blockedProbe.status, 403);

    const exposedPkg = await fetch(`${base}/package.json`);
    assert.equal(exposedPkg.status, 404, 'package.json must not be publicly exposed');

    const exposedSrv = await fetch(`${base}/server.js`);
    assert.equal(exposedSrv.status, 404, 'server.js must not be publicly exposed');

    const indexRes = await fetch(`${base}/`);
    assert.equal(indexRes.status, 200);

    const italyRes = await fetch(`${base}/playlists/iptvitaly.m3u`);
    assert.equal(italyRes.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

// 6. Verify version consistency
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
for (const htmlFile of ['index.html', 'about.html', 'download.html']) {
  const content = fs.readFileSync(path.join(root, htmlFile), 'utf8');
  assert.ok(content.includes(`v${pkg.version}`), `${htmlFile} should reference v${pkg.version}`);
}

runHttpTests()
  .then(() => {
    console.log(`StreamFlix v${pkg.version} verification passed!`);
  })
  .catch((err) => {
    console.error('Verification failed:', err);
    process.exit(1);
  });

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { networkInterfaces } = require('node:os');
const { createWebApp, contactLinks, listenWeb } = require('../web');

function closeAfter(t, server) {
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
}

async function openApp(t, speech = {}) {
  const app = createWebApp({
    speech, appName: 'Nimos', version: '0.1.0', versions: { node: '24' }, links: contactLinks('0.1.0'),
    getSettings: () => ({ voicevox: { address: 'test-engine.internal', speaker: 13 } })
  });
  const server = await listenWeb(app, 0);
  closeAfter(t, server);
  const port = server.address().port;
  function request(path, { method = 'GET', headers = {}, hostname = '127.0.0.1' } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname, port, path, method, headers, agent: false }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject).end();
    });
  }
  return { request, port };
}

test('local speech clients can enqueue, list speakers, and clear the queue', async t => {
  let received;
  let clears = 0;
  const voices = { voiceList: [{ id: 3, kind: 'VOICEVOX', name: 'VOICEVOX：話者（普通）', alias: '' }] };
  const { request } = await openApp(t, {
    enqueue: query => { received = { ...query }; },
    getVoiceList: async () => voices,
    clear: () => { clears++; }
  });
  const requested = { text: '読み上げ確認', voice: '3' };
  const talk = await request('/talk?' + new URLSearchParams(requested));
  assert.equal(talk.status, 200);
  assert.deepEqual(JSON.parse(talk.text), { appname: 'Nimos' });
  assert.deepEqual(received, requested);
  const list = await request('/GetVoiceList');
  assert.deepEqual(JSON.parse(list.text), voices);
  const native = await request('/clear', { headers: { 'user-agent': 'live-comment-viewer' } });
  assert.equal(native.status, 200);
  assert.equal(native.text, 'Nimos');
  const browser = await request('/clear');
  assert.equal(browser.status, 302);
  assert.equal(browser.headers.location, '/?finished=true');
  assert.equal(clears, 2);
});

test('HTTP errors keep their statuses and speaker errors retain a compatible response', async t => {
  let status = 400;
  const { request } = await openApp(t, {
    enqueue: () => { throw Object.assign(new Error('internal details'), { status }); },
    getVoiceList: async () => { throw new Error('engine unavailable'); }
  });
  for (status of [400, 429, 503, 500]) {
    const talk = await request('/talk?text=test');
    assert.equal(talk.status, status);
    assert.doesNotMatch(talk.text, /internal details/);
  }
  const list = await request('/GetVoiceList');
  assert.equal(list.status, 200);
  const [entry] = JSON.parse(list.text).voiceList;
  assert.equal(entry.id, 13);
  assert.equal(entry.kind, 'error');
});

test('public pages, local assets, and contact links render without disclosing engine settings', async t => {
  const { request, port } = await openApp(t);
  const top = await request('/');
  assert.equal(top.status, 200);
  assert.ok(top.text.includes('Port Number: ' + port));
  const settings = await request('/settings');
  assert.equal(settings.status, 200);
  assert.equal(settings.headers['x-frame-options'], 'DENY');
  assert.match(settings.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.ok(settings.text.includes('/assets/settings.js'));
  assert.ok(!settings.text.includes('test-engine.internal'));
  assert.equal((await request('/set', { method: 'POST' })).status, 404);
  for (const page of ['about', 'opensorcelicenses', 'remixiconlisence', 'report']) {
    assert.equal((await request('/pages?page=' + page)).status, 200);
  }
  assert.equal((await request('/pages?page=unlisted')).status, 404);
  for (const asset of ['/assets/settings.js', '/assets/icon.png', '/vendor/remixicon/remixicon.css']) {
    assert.equal((await request(asset)).status, 200);
  }
  const iconLicense = await request('/vendor/remixicon/license.txt');
  assert.equal(iconLicense.status, 200);
  assert.match(iconLicense.headers['content-type'], /^text\/plain/);
  assert.equal(iconLicense.text, require('node:fs').readFileSync(require.resolve('remixicon/License'), 'utf8'));
  const link = await request('/contact?on=GitHub');
  assert.equal(link.status, 302);
  assert.equal(link.headers.location, 'https://github.com/hiyok0/Nimos/');
  assert.equal((await request('/contact?on=unlisted')).status, 404);
});

test('the API accepts local origins and native clients and rejects unrelated origins and hosts', async t => {
  let accepted = 0;
  const { request, port } = await openApp(t, { enqueue: () => { accepted++; } });
  const path = '/talk?text=test';
  for (const host of ['127.0.0.1:' + port, 'localhost:' + port]) {
    assert.equal((await request(path, { headers: { host, origin: 'http://' + host } })).status, 200);
  }
  assert.equal((await request(path)).status, 200);
  for (const headers of [{ host: 'example.invalid' }, { origin: 'https://example.invalid' }, { 'sec-fetch-site': 'cross-site' }]) {
    assert.equal((await request(path, { headers })).status, 403);
  }
  assert.equal(accepted, 3);
});

test('speech requests reach the API via a non-loopback IPv4 address', async t => {
  const iface = Object.values(networkInterfaces()).flat().find(entry => entry.family === 'IPv4' && !entry.internal);
  if (!iface) return t.skip('No non-loopback IPv4 interface');
  let received;
  const { request, port } = await openApp(t, { enqueue: query => { received = query.text; } });
  const hostname = iface.address;
  assert.equal((await request('/talk?text=lan', { hostname })).status, 200);
  assert.equal(received, 'lan');
  assert.equal((await request('/talk?text=blocked', { hostname, headers: { host: 'localhost:' + port } })).status, 403);
  assert.equal(received, 'lan');
});

test('an occupied preferred port selects the next available port on all IPv4 interfaces', async t => {
  const occupied = await listenWeb((_req, res) => res.end(), 0);
  closeAfter(t, occupied);
  const preferred = occupied.address().port;
  const server = await listenWeb((_req, res) => res.end(), preferred);
  closeAfter(t, server);
  assert.equal(server.address().address, '0.0.0.0');
  assert.ok(server.address().port > preferred);
});

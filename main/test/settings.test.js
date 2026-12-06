const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const {createSettingsStore} = require('../settings');

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nimos-settings-'));
  const filename = path.join(dir, 'settei.json');
  t.after(async () => {
    await fs.rm(filename, {force: true});
    await fs.rmdir(dir);
  });
  return {dir, filename, store: createSettingsStore(filename)};
}

test('migrates supported legacy values and discards the old shell command', async t => {
  const {filename, store} = await setup(t);
  await fs.writeFile(filename, JSON.stringify({juncat: {default: {
    port: '50081',
    playing: {command: 'old player', intervalTime: '75'},
    voicevox: {address: '[::1]', port: '50022', speaker: '0', options: {outputStereo: 'true', pitchScale: '-0.1'}},
  }}}));
  const config = await store.load();
  assert.equal(config.port, 50081);
  assert.deepEqual(config.playing, {intervalTime: 75, audioDevice: 'auto'});
  assert.deepEqual(config.voicevox, {address: '::1', port: 50022, speaker: 0, lock: 1, intervalTime: 1000, options: {outputStereo: true, pitchScale: -0.1}});
  await store.save(config);
  assert.deepEqual(await createSettingsStore(filename).load(), config);
  assert.doesNotMatch(await fs.readFile(filename, 'utf8'), /old player|"command"/);
  config.playing.audioDevice = 'coreaudio/USB Audio';
  await store.save(config);
  assert.deepEqual(await createSettingsStore(filename).load(), config);
});

test('recovers from incomplete files and retains the valid parts of old settings', async t => {
  const {filename, store} = await setup(t);
  const defaults = await store.load();
  for (const damaged of ['', '{', 'null', '{"juncat":[]}']) {
    await fs.writeFile(filename, damaged);
    assert.deepEqual(await store.load(), defaults);
  }
  await fs.writeFile(filename, JSON.stringify({juncat: {default: {
    port: 99999, voicevox: {port: 50023, lock: 99, options: {outputStereo: 'no', volumeScale: '0'}},
  }}}));
  const recovered = await store.load();
  assert.equal(recovered.port, defaults.port);
  assert.equal(recovered.voicevox.port, 50023);
  assert.equal(recovered.voicevox.lock, defaults.voicevox.lock);
  assert.deepEqual(recovered.voicevox.options, {outputStereo: false, volumeScale: 0});
});

test('rejects invalid settings and unknown fields before replacing the saved file', async t => {
  const {filename, store} = await setup(t);
  const config = await store.load();
  await store.save(config);
  const original = await fs.readFile(filename, 'utf8');
  for (const host of ['https://example.org', 'name:secret@example.org', 'example.org/path', '127.0.0.1:8080', '999.999.999.999']) {
    await assert.rejects(store.save({...config, voicevox: {...config.voicevox, address: host}}), TypeError);
  }
  await assert.rejects(store.save({...config, playing: {command: 'old player'}}), TypeError);
  for (const audioDevice of ['help', 'coreaudio/USB\nAudio', '--ao=null', null]) {
    await assert.rejects(store.save({...config, playing: {...config.playing, audioDevice}}), TypeError);
  }
  await assert.rejects(store.save({...config, port: 100000}), TypeError);
  await assert.rejects(store.save({...config, voicevox: {...config.voicevox, lock: 0}}), TypeError);
  await assert.rejects(store.save({...config, voicevox: {...config.voicevox, options: {outputStereo: false, speedScale: []}}}), TypeError);
  assert.equal(await fs.readFile(filename, 'utf8'), original);
});

test('serializes overlapping saves and leaves only the completed configuration', async t => {
  const {dir, store} = await setup(t);
  const config = await store.load();
  await Promise.all([51000, 51001, 51002].map(port => store.save({...config, port})));
  assert.equal((await store.load()).port, 51002);
  assert.deepEqual(await fs.readdir(dir), ['settei.json']);
});

test('only the main settings page receives the narrow preload bridge', async () => {
  const source = await fs.readFile(path.join(__dirname, '../preload.js'), 'utf8');
  const trusted = 'http://127.0.0.1:50080';
  function exposed(origin, pathname, mainFrame, args = [`--nimos-ui-origin=${trusted}`]) {
    let bridge;
    vm.runInNewContext(source, {
      process: {isMainFrame: mainFrame, argv: args}, location: {origin, pathname},
      require: () => ({
        contextBridge: {exposeInMainWorld: (name, value) => { assert.equal(name, 'nimosSettings'); bridge = value; }},
        ipcRenderer: {invoke: (...params) => params},
      }),
    });
    return bridge;
  }
  assert.equal(exposed('http://localhost:50080', '/settings', true), undefined);
  assert.equal(exposed(trusted, '/settings', false), undefined);
  assert.equal(exposed(trusted, '/', true), undefined);
  assert.equal(exposed(trusted, '/settings', true, []), undefined);
  const bridge = exposed(trusted, '/settings', true);
  assert.deepEqual(Object.keys(bridge).sort(), ['audioDevices', 'read', 'save', 'speakers']);
  assert.deepEqual(bridge.read(), ['nimos:settings:read']);
  assert.deepEqual(bridge.speakers(), ['nimos:settings:speakers']);
  assert.deepEqual(bridge.audioDevices(), ['nimos:settings:audio-devices']);
  assert.deepEqual(bridge.save({port: 50081}), ['nimos:settings:save', {port: 50081}]);
});

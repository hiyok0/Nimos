// Start the normal app with an isolated profile and a local stub for the speaker list.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

async function runDesktop() {
  const { app } = require('electron');
  const http = require('node:http');
  const { createSettingsStore } = require('../settings');
  const profile = process.argv.at(-1);
  app.setPath('userData', profile);
  const store = createSettingsStore(path.join(profile, 'settei.json'));
  const engine = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify([{ name: 'テスト', styles: [{ id: 3, name: '標準' }] }]));
  });
  engine.listen(0, '127.0.0.1');
  await once(engine, 'listening');
  try {
    const settings = await store.load();
    settings.voicevox.port = engine.address().port;
    await store.save(settings);
    const created = once(app, 'browser-window-created');
    require('../index');
    const [, window] = await created;
    window.hide();
    const contents = window.webContents;
    await once(contents, 'did-finish-load');
    const origin = new URL(contents.getURL()).origin;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(await contents.executeJavaScript('typeof window.nimosSettings'), 'undefined');
    await contents.loadURL(origin + '/settings');
    const evaluate = code => contents.executeJavaScript(code);
    async function waitFor(code) {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await evaluate(code)) return;
        await delay(50);
      }
      throw new Error('画面の確認に失敗しました: ' + code);
    }
    await waitFor("document.querySelector('#speakerList option') !== null");
    assert.equal(await evaluate("document.querySelector('#settingsForm').hidden"), false);
    assert.equal(await evaluate("document.querySelector('#enginePort').valueAsNumber"), settings.voicevox.port);
    await waitFor("!document.querySelector('#refreshAudioDevices').disabled");
    const audioDevice = await evaluate(`(() => {
      const menu = document.querySelector('#audioDevice');
      menu.selectedIndex = menu.options.length > 1 ? 1 : 0;
      return menu.value;
    })()`);
    await evaluate("document.querySelector('#playbackInterval').value = 650; document.querySelector('#settingsForm').requestSubmit();");
    await waitFor("document.querySelector('#status').textContent === '設定を保存しました。'");
    assert.deepEqual((await store.load()).playing, {intervalTime: 650, audioDevice});
    console.log(`Electron の画面表示、話者一覧、設定の保存を確認しました（再生デバイス: ${audioDevice}）。`);
  } finally {
    engine.close();
    engine.closeAllConnections();
  }
}

async function runIsolated() {
  const { spawn } = require('node:child_process');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'nimos-smoke-'));
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(require('electron'), [__filename, profile], {
      env, stdio: 'inherit', windowsHide: true, timeout: 60000, killSignal: 'SIGKILL',
    });
    const [exitCode, signal] = await once(child, 'close');
    if (exitCode !== 0) throw new Error('Electron の検証が終了しました: ' + (signal || exitCode));
  } finally {
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (process.versions.electron) {
  const { app } = require('electron');
  runDesktop().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
} else {
  runIsolated().catch(error => { console.error(error); process.exitCode = 1; });
}

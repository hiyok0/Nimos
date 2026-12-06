const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { createSpeech, findMacAppPlayer, parseAudioDevices } = require('../speech');

test('parses mpv audio devices without treating labels as device IDs', () => {
  const output = [
    'List of detected audio devices:',
    "  'auto' (Autoselect device)",
    "  'coreaudio/USB Audio' (USB Audio (Headphones))",
    "  'wasapi/{device-id}' (Speakers' output)",
    "  'alsa/default' ()",
    "  'help' (Invalid device)",
    "  '--ao=null' (Invalid device)",
  ].join('\r\n');
  assert.deepEqual(parseAudioDevices(output), [
    {id: 'coreaudio/USB Audio', label: 'USB Audio (Headphones)'},
    {id: 'wasapi/{device-id}', label: "Speakers' output"},
    {id: 'alsa/default', label: 'alsa/default'},
  ]);
});

test('macOS mpv discovery checks both application roots and skips unusable bundles', { skip: process.platform === 'win32' }, t => {
  const temp = mkdtempSync(path.join(tmpdir(), 'nimos-mpv-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const system = path.join(temp, 'Applications');
  const user = path.join(temp, 'User Home', 'Applications');
  assert.equal(findMacAppPlayer([system, user]), undefined);

  function install(root, version = '', mode = 0o755) {
    const directory = path.join(root, version, 'mpv.app/Contents/MacOS');
    mkdirSync(directory, { recursive: true });
    const executable = path.join(directory, 'mpv');
    writeFileSync(executable, '', { mode });
    return executable;
  }

  const expected = [install(system), install(user), install(system, 'mpv-0.37.0'),
    install(user, 'mpv-0.38.0-rc.1+build')];
  install(system, 'mpv-0.0.1', 0o644);
  install(system, 'mpv-0.0.2-01');
  install(system, 'mpv-backup');
  for (const executable of expected) {
    assert.equal(findMacAppPlayer([system, user]), executable);
    rmSync(executable);
  }
  assert.equal(findMacAppPlayer([system, user]), undefined);
});

function settings(port = 50021) {
  return {
    playing: { intervalTime: 20 },
    voicevox: {
      address: '127.0.0.1', port, speaker: 3, lock: 1, intervalTime: 20,
      options: { outputStereo: false }
    }
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function startEngine(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return settings(server.address().port);
}

test('normal requests preserve speaker metadata, text, and configured and per-request effects', { timeout: 3000 }, async t => {
  const wave = Buffer.from('524946462800000057415645666d74201000000001000100c05d000080bb000002001000646174610400000000000000', 'hex');
  const querySent = [];
  const synthesisSent = [];
  let listRequests = 0;
  const state = await startEngine(t, async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/speakers') {
      listRequests++;
      res.end(JSON.stringify([{ name: '話者', styles: [{ name: '標準', id: 3 }] }]));
    } else if (url.pathname === '/audio_query') {
      querySent.push(Object.fromEntries(url.searchParams));
      res.end(JSON.stringify({ speedScale: 1, accent_phrases: [] }));
    } else if (url.pathname === '/synthesis') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      synthesisSent.push(JSON.parse(Buffer.concat(chunks)));
      res.end(wave);
    } else {
      res.writeHead(404).end();
    }
  });
  const played = deferred();
  state.playing.audioDevice = 'coreaudio/USB Audio';
  const speech = createSpeech(() => state, { playAudio: (audio, _signal, device) => played.resolve({audio, device}) });
  t.after(speech.close);
  const [speakers, voices] = await Promise.all([speech.getSpeakers(), speech.getVoiceList()]);
  assert.equal(listRequests, 1);
  assert.equal(speakers[0].styles[0].id, 3);
  assert.deepEqual(voices.voiceList, [{ id: 3, kind: 'VOICEVOX', name: 'VOICEVOX：話者（標準）', alias: '' }]);
  speech.enqueue({ text: '音声 & テスト', speed: '125', tone: '100', volume: '80', voice: '4' });
  assert.deepEqual(await played.promise, {audio: wave, device: 'coreaudio/USB Audio'});
  assert.deepEqual(querySent, [{ text: '音声 & テスト', speaker: '4' }]);
  assert.deepEqual(synthesisSent, [{
    speedScale: 1.25, pitchScale: 0, volumeScale: 0.8, accent_phrases: [], outputStereo: false
  }]);
});

test('BouyomiChan percentages, defaults, and legacy Nimos scales are converted at the request boundary', async () => {
  const state = settings();
  state.voicevox.options = { speedScale: 1.3, pitchScale: 0.1, volumeScale: 0.9 };
  const cases = [
    [{ speed: '50', tone: '50', volume: '0' }, [0.5, -0.15, 0]],
    [{ speed: '100', tone: '100', volume: '100' }, [1, 0, 1]],
    [{ speed: '300', tone: '200', volume: '1' }, [3, 0.15, 0.01]],
    [{ speed: '1.25', tone: '-0.1', volume: '2' }, [1.25, -0.1, 0.02]],
    [{ speed: '2', volume: '1.0' }, [2, 0.1, 1]],
    [{ volume: '2.0' }, [1.3, 0.1, 2]],
    [{ volume: '0.5' }, [1.3, 0.1, 0.5]],
    [{ speed: '-1', tone: '-1', volume: '-1' }, [1.3, 0.1, 0.9]],
  ];
  for (const [query, [speedScale, pitchScale, volumeScale]] of cases) {
    const received = deferred();
    const speech = createSpeech(() => state, {
      synthesizeAudio: async job => { received.resolve(job.options); return Buffer.alloc(0); },
      playAudio: async () => {}
    });
    try {
      speech.enqueue({ text: 'テスト', ...query });
      assert.deepEqual(await received.promise, { speedScale, pitchScale, volumeScale });
    } finally {
      speech.close();
    }
  }
});

test('failed synthesis and failed playback both release their slots for later speech', { timeout: 3000 }, async t => {
  const state = settings();
  const last = deferred();
  const played = [];
  const errors = [];
  const speech = createSpeech(() => state, {
    synthesizeAudio: async job => {
      if (job.text === 'first') throw new Error('engine stopped');
      return Buffer.from(job.text);
    },
    playAudio: async audio => {
      played.push(audio.toString());
      if (audio.toString() === 'second') throw new Error('player stopped');
      last.resolve();
    },
    onError: message => errors.push(message)
  });
  t.after(speech.close);
  for (const text of ['first', 'second', 'third']) speech.enqueue({ text });
  await last.promise;
  assert.deepEqual(played, ['second', 'third']);
  assert.equal(errors.length, 2);
});

test('queue capacity and cancellation apply to pending and in-flight work', { timeout: 3000 }, async t => {
  const state = settings();
  const started = deferred();
  const finish = deferred();
  const heard = deferred();
  const played = [];
  const speech = createSpeech(() => state, {
    synthesizeAudio: async job => {
      if (job.text === 'first') {
        started.resolve(job.controller.signal);
        await finish.promise;
      }
      return Buffer.from(job.text);
    },
    playAudio: async audio => { played.push(audio.toString()); heard.resolve(); }
  });
  t.after(speech.close);
  speech.enqueue({ text: 'first' });
  const signal = await started.promise;
  for (let i = 1; i < 20; i++) speech.enqueue({ text: 'waiting' });
  assert.throws(() => speech.enqueue({ text: 'full' }), { status: 429 });
  speech.clear();
  assert.equal(signal.aborted, true);
  speech.enqueue({ text: 'new' });
  finish.resolve();
  await heard.promise;
  assert.deepEqual(played, ['new']);
});

test('parallel synthesis preserves the submitted playback order', { timeout: 3000 }, async t => {
  const state = settings();
  state.voicevox.lock = 2;
  const first = deferred();
  const second = deferred();
  const heard = deferred();
  const played = [];
  const speech = createSpeech(() => state, {
    synthesizeAudio: async job => {
      if (job.text === 'a') await first.promise;
      else second.resolve();
      return Buffer.from(job.text);
    },
    playAudio: async audio => {
      played.push(audio.toString());
      if (played.length === 2) heard.resolve();
    }
  });
  t.after(speech.close);
  speech.enqueue({ text: 'a' });
  speech.enqueue({ text: 'b' });
  await second.promise;
  await nextTurn();
  assert.deepEqual(played, []);
  first.resolve();
  await heard.promise;
  assert.deepEqual(played, ['a', 'b']);
});

test('invalid input is rejected before scheduling work', () => {
  const speech = createSpeech(() => settings());
  try {
    for (const query of [{ text: '  ' }, { text: 'あ'.repeat(1500) }, { text: '音声', volume: '101' },
      { text: '音声', tone: '201' }, { text: '音声', speed: '301' }, { text: '音声', volume: '8.5' },
      { text: '音声', speed: [] }, { text: '音声', voice: '1.2' }]) {
      assert.throws(() => speech.enqueue(query), { status: 400 });
    }
  } finally {
    speech.close();
  }
  assert.throws(() => speech.enqueue({ text: '音声' }), { status: 503 });
});

test('speaker requests reject redirection and over-limit responses', { timeout: 3000 }, async t => {
  let requests = 0;
  const state = await startEngine(t, (req, res) => {
    requests++;
    if (requests === 1) res.writeHead(302, { Location: '/moved' }).end();
    else res.writeHead(200, { 'Content-Length': 2 * 1024 * 1024 }).end();
  });
  const speech = createSpeech(() => state);
  t.after(speech.close);
  await assert.rejects(speech.getSpeakers(), { status: 502 });
  assert.equal(requests, 1);
  await assert.rejects(speech.getSpeakers(), { status: 502 });
  assert.equal(requests, 2);
});

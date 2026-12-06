const http = require('node:http');
const { isIP } = require('node:net');
const path = require('node:path');
const { homedir } = require('node:os');
const { accessSync, constants, readdirSync, statSync } = require('node:fs');
const { execFile, spawn } = require('node:child_process');
const { hostname, numeric, optionRanges, isAudioDevice } = require('./settings');

const MAX_JOBS = 20;
const MAX_AUDIO = 8 * 1024 * 1024;
const MAX_JSON = 1024 * 1024;
const PLAYER_OPTIONS = ['--no-config', '--load-scripts=no'];
// Each slot owns at most one bounded audio response, including the player.
const AUDIO_SLOTS = 8;

function error(status, message) {
  return Object.assign(new Error(message), { status });
}

function number(value, min, max, integer = false) {
  const result = numeric(value, min, max, integer);
  if (result === undefined) {
    throw error(400, '数値が指定可能な範囲を超えています。');
  }
  return result;
}

function talkEffect(value, name) {
  const direct = numeric(value, ...optionRanges[name]);
  // A bare integer volume is a BouyomiChan percentage. "1.0" and "2.0"
  // keep the older Nimos multiplier syntax where the two ranges overlap.
  if (direct !== undefined && (name !== 'volumeScale' || !/^[+]?\d+$/.test(String(value).trim()))) {
    return direct;
  }
  if (name === 'volumeScale') return number(value, 0, 100, true) / 100;
  if (name === 'speedScale') return number(value, 50, 300, true) / 100;
  const tone = number(value, 50, 200, true);
  return optionRanges.pitchScale[1] * Math.log2(tone / 100);
}

function engineAddress(settings) {
  const host = hostname(settings.address);
  if (!host) throw error(400, 'VOICEVOX のホスト名が正しくありません。');
  const port = number(settings.port, 1, 65535, true);
  return 'http://' + (isIP(host) === 6 ? '[' + host + ']' : host) + ':' + port;
}

function request(url, { method = 'GET', body, limit, timeout, signal }) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method,
      // Connect directly to the configured engine. Node HTTP does not follow redirects.
      agent: false,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}
    }, async res => {
      try {
        if (res.statusCode !== 200 || Number(res.headers['content-length']) > limit) {
          throw error(502, 'VOICEVOX の応答を受け付けられませんでした。');
        }
        const chunks = [];
        let length = 0;
        for await (const chunk of res) {
          length += chunk.length;
          if (length > limit) throw error(502, 'VOICEVOX の応答が大きすぎます。');
          chunks.push(chunk);
        }
        resolve(Buffer.concat(chunks, length));
      } catch (failure) {
        res.destroy();
        reject(failure);
      }
    });
    req.once('error', reject);
    req.end(body);
  });
}

async function synthesize(job) {
  const params = new URLSearchParams({ text: job.text, speaker: String(job.speaker) });
  const signal = job.controller.signal;
  const raw = await request(job.engine + '/audio_query?' + params, {
    method: 'POST', limit: MAX_JSON, timeout: 10000, signal
  });
  const query = JSON.parse(raw.toString('utf8'));
  if (!query || typeof query !== 'object' || Array.isArray(query)) {
    throw error(502, '音声クエリが正しくありません。');
  }
  const audio = await request(job.engine + '/synthesis?speaker=' + job.speaker, {
    method: 'POST', body: JSON.stringify({ ...query, ...job.options }),
    limit: MAX_AUDIO, timeout: 45000, signal
  });
  if (audio.length < 12 || audio.toString('ascii', 0, 4) !== 'RIFF' ||
      audio.toString('ascii', 8, 12) !== 'WAVE') {
    throw error(502, 'VOICEVOX の応答が WAV 音声ではありません。');
  }
  return audio;
}

function* macAppDirectories(applications) {
  const bundle = 'mpv.app/Contents/MacOS';
  for (const root of applications) yield path.join(root, bundle);

  // SemVer 2.0.0, including optional prerelease and build identifiers.
  const versioned = /^mpv-(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*))*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/;
  for (const root of applications) {
    let entries;
    try {
      entries = readdirSync(root);
    } catch {
      continue;
    }
    for (const entry of entries.sort()) {
      if (versioned.test(entry)) yield path.join(root, entry, bundle);
    }
  }
}

function findExecutable(directories, name) {
  for (const directory of directories) {
    if (!path.isAbsolute(directory)) continue;
    const candidate = path.join(directory, name);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Continue searching the remaining candidates.
    }
  }
}

function findPlayer() {
  const directories = (process.env.PATH || '').split(path.delimiter);
  if (process.platform === 'darwin') directories.unshift('/opt/homebrew/bin', '/usr/local/bin');
  const name = process.platform === 'win32' ? 'mpv.exe' : 'mpv';
  const executable = findExecutable(directories, name) ??
    (process.platform === 'darwin' ? findMacAppPlayer(['/Applications', path.join(homedir(), 'Applications')]) : undefined);
  if (executable) return executable;
  throw error(503, 'mpv が見つかりません。');
}

function findMacAppPlayer(applications) {
  return findExecutable(macAppDirectories(applications), 'mpv');
}

function parseAudioDevices(output) {
  const devices = new Map();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*'(.+?)'\s+\((.*)\)\s*$/.exec(line);
    if (!match) continue;
    const [, id, label] = match;
    if (id !== 'auto' && isAudioDevice(id)) devices.set(id, { id, label: label || id });
  }
  return [...devices.values()];
}

function listAudioDevices(signal) {
  return new Promise((resolve, reject) => {
    execFile(findPlayer(), [...PLAYER_OPTIONS, '--audio-device=help'], {
      shell: false, windowsHide: true, timeout: 4000, maxBuffer: 256 * 1024, killSignal: 'SIGKILL', signal
    }, (failure, stdout) => {
      if (failure) reject(error(503, '再生デバイス一覧を取得できませんでした。'));
      else resolve(parseAudioDevices(stdout));
    });
  });
}

function play(audio, signal, device = 'auto') {
  return new Promise((resolve, reject) => {
    const player = spawn(findPlayer(), [
      ...PLAYER_OPTIONS, `--audio-device=${device}`, '--no-video', '--audio-display=no',
      '--demuxer=lavf', '--demuxer-lavf-format=wav', '--', '-'
    ], {
      shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
      signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]), killSignal: 'SIGKILL'
    });
    let failure;
    player.on('error', reason => { failure = reason; });
    player.stdin.on('error', reason => {
      failure = reason;
      player.kill('SIGKILL');
    });
    player.once('close', code => {
      if (failure || code !== 0) reject(error(503, '音声の再生に失敗しました。'));
      else resolve();
    });
    player.stdin.end(audio);
  });
}

async function speakers(engine, signal) {
  const raw = await request(engine + '/speakers', { limit: MAX_JSON, timeout: 3000, signal });
  const parsed = JSON.parse(raw.toString('utf8'));
  if (!Array.isArray(parsed)) throw error(502, '話者一覧が正しくありません。');
  return parsed.map(speaker => {
    if (typeof speaker?.name !== 'string' || !Array.isArray(speaker.styles)) {
      throw error(502, '話者一覧が正しくありません。');
    }
    return {
      name: speaker.name,
      styles: speaker.styles.map(style => {
        if (typeof style?.name !== 'string' || !Number.isSafeInteger(style.id) || style.id < 0) {
          throw error(502, '話者一覧が正しくありません。');
        }
        return { id: style.id, name: style.name };
      })
    };
  });
}

function createSpeech(getSettings, { synthesizeAudio = synthesize, playAudio = play, onError = console.warn } = {}) {
  let jobs = [];
  let closed = false;
  let speakerRequest;
  let deviceRequest;
  const deviceController = new AbortController();
  let timer;
  let timerAt = 0;
  let nextSynthesis = 0;
  let nextPlay = 0;

  function remove(job) {
    jobs = jobs.filter(candidate => candidate !== job);
  }

  function schedule(at) {
    if (timer && timerAt <= at) return;
    clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(() => { timer = undefined; pump(); }, Math.max(0, at - Date.now()));
  }

  function pump() {
    if (closed || !jobs.length) return;
    const now = Date.now();
    const settings = getSettings();
    const first = jobs[0];
    if (first.state === 'ready') {
      if (nextPlay > now) schedule(nextPlay);
      else {
        nextPlay = now + settings.playing.intervalTime;
        first.state = 'playing';
        Promise.resolve().then(() => playAudio(first.audio, first.controller.signal, settings.playing.audioDevice))
          .catch(() => { if (!first.controller.signal.aborted) onError('音声の再生に失敗しました。'); })
          .finally(() => { remove(first); pump(); });
      }
    }
    const pending = jobs.filter(job => job.state === 'pending');
    const available = Math.min(
      settings.voicevox.lock - jobs.filter(job => job.state === 'synthesizing').length,
      AUDIO_SLOTS - (jobs.length - pending.length)
    );
    if (!pending.length || available <= 0) return;
    if (nextSynthesis > now) return schedule(nextSynthesis);
    nextSynthesis = now + settings.voicevox.intervalTime;
    for (const job of pending.slice(0, available)) {
      job.state = 'synthesizing';
      Promise.resolve().then(() => synthesizeAudio(job))
        .then(audio => {
          if (job.controller.signal.aborted) return remove(job);
          job.audio = audio;
          job.state = 'ready';
        })
        .catch(() => {
          if (!job.controller.signal.aborted) onError('VOICEVOX で音声を合成できませんでした。');
          remove(job);
        })
        .finally(pump);
    }
  }

  function enqueue(query) {
    if (closed) throw error(503, '読み上げを終了しました。');
    if (typeof query?.text !== 'string' || !query.text.trim() || Buffer.byteLength(query.text) > 4096) {
      throw error(400, '読み上げ本文は 1～4096 バイトで指定してください。');
    }
    if (jobs.length >= MAX_JOBS) throw error(429, '読み上げの待機件数が上限に達しました。');
    const settings = getSettings().voicevox;
    const options = { ...settings.options };
    const effects = [['speed', 'speedScale'], ['tone', 'pitchScale'], ['volume', 'volumeScale']];
    for (const [key, name] of effects) {
      const value = query[key];
      if (value != null && value !== '' && value !== '-1' && value !== -1) {
        options[name] = talkEffect(value, name);
      }
    }
    const voice = query.voice == null || query.voice === '' || query.voice === '-1' ? settings.speaker : query.voice;
    jobs.push({
      state: 'pending', engine: engineAddress(settings), text: query.text,
      speaker: number(voice, 0, 2147483647, true), options, controller: new AbortController()
    });
    pump();
  }

  function clear() {
    clearTimeout(timer);
    timer = undefined;
    // Aborted work keeps its slot until the request or player has actually finished.
    jobs = jobs.filter(job => {
      job.controller.abort();
      return job.state === 'synthesizing' || job.state === 'playing';
    });
  }

  function getSpeakers() {
    if (closed) return Promise.reject(error(503, '読み上げを終了しました。'));
    const engine = engineAddress(getSettings().voicevox);
    if (speakerRequest?.engine === engine) return speakerRequest.promise;
    speakerRequest?.controller.abort();
    const controller = new AbortController();
    const promise = speakers(engine, controller.signal).finally(() => {
      if (speakerRequest?.controller === controller) speakerRequest = undefined;
    });
    speakerRequest = { engine, promise, controller };
    return promise;
  }

  async function getVoiceList() {
    const list = await getSpeakers();
    return { voiceList: list.flatMap(speaker => speaker.styles.map(style => ({
      id: style.id, kind: 'VOICEVOX', name: 'VOICEVOX：' + speaker.name + '（' + style.name + '）', alias: ''
    }))) };
  }

  function getAudioDevices() {
    if (closed) return Promise.reject(error(503, '読み上げを終了しました。'));
    return deviceRequest ??= listAudioDevices(deviceController.signal).finally(() => { deviceRequest = undefined; });
  }

  function close() {
    closed = true;
    clear();
    speakerRequest?.controller.abort();
    deviceController.abort();
  }

  return { enqueue, clear, getSpeakers, getVoiceList, getAudioDevices, close };
}

module.exports = { createSpeech, findMacAppPlayer, parseAudioDevices };

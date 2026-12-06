const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isIP } = require('node:net');

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

const optionRanges = {
  speedScale: [0.01, 10],
  pitchScale: [-0.15, 0.15],
  intonationScale: [0, 2],
  volumeScale: [0, 2],
  prePhonemeLength: [0, 10],
  postPhonemeLength: [0, 10],
  outputSamplingRate: [8000, 192000, true],
};

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hostname(value) {
  if (typeof value !== 'string') return undefined;
  const host = value.trim();
  if (host.includes('%')) return undefined;
  if (host.startsWith('[') && host.endsWith(']') && isIP(host.slice(1, -1)) === 6) {
    return host.slice(1, -1);
  }
  if (isIP(host)) return host;
  if (host.length > 253 || /^[\d.]+$/.test(host)) return undefined;
  const labels = host.replace(/\.$/, '').split('.');
  if (labels.every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))) {
    return host.toLowerCase();
  }
}

function numeric(value, min, max, integer = false) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !decimal.test(value.trim()))) return undefined;
  const n = Number(value);
  if (Number.isFinite(n) && n >= min && n <= max && (!integer || Number.isInteger(n))) return n;
}

function isAudioDevice(value) {
  return typeof value === 'string' && value.length <= 1024 && value !== 'help' &&
    /^[a-z][a-z0-9_-]*(?:\/[^\x00-\x1f\x7f]+)?$/i.test(value);
}

function normalize(input, strict) {
  function group(value, keys, label) {
    if (strict && (!record(value) || Object.keys(value).some(key => !keys.includes(key)))) {
      throw new TypeError(`${label}の項目が正しくありません。`);
    }
    return record(value) ? value : {};
  }

  function field(normalized, fallback, label) {
    if (normalized !== undefined) return normalized;
    if (strict) {
      throw new TypeError(`${label}の値が正しくありません。`);
    }
    return fallback;
  }

  const root = group(input, ['port', 'playing', 'voicevox'], '設定');
  const player = group(root.playing, ['intervalTime', 'audioDevice'], '再生設定');
  const {audioDevice = 'auto'} = player;
  const engine = group(root.voicevox, ['address', 'port', 'speaker', 'lock', 'intervalTime', 'options'], 'VOICEVOX設定');
  const rawOptions = group(engine.options, ['outputStereo', ...Object.keys(optionRanges)], '音声設定');
  const stereo = rawOptions.outputStereo;
  let booleanStereo;
  if (stereo === true || stereo === 'true') booleanStereo = true;
  if (stereo === false || stereo === 'false') booleanStereo = false;
  const options = { outputStereo: field(booleanStereo, false, 'ステレオ出力') };
  for (const [key, range] of Object.entries(optionRanges)) {
    const raw = rawOptions[key];
    if (raw === undefined || raw === '') continue;
    const value = field(numeric(raw, ...range), undefined, key);
    if (value !== undefined) options[key] = value;
  }

  return {
    port: field(numeric(root.port, 1024, 65535, true), 50080, '待受ポート'),
    playing: {
      intervalTime: field(numeric(player.intervalTime, 20, 60000, true), 500, '再生間隔'),
      audioDevice: field(isAudioDevice(audioDevice) ? audioDevice : undefined, 'auto', '再生デバイス'),
    },
    voicevox: {
      address: field(hostname(engine.address), '127.0.0.1', 'VOICEVOXホスト'),
      port: field(numeric(engine.port, 1, 65535, true), 50021, 'VOICEVOXポート'),
      speaker: field(numeric(engine.speaker, 0, 2147483647, true), 3, '話者ID'),
      lock: field(numeric(engine.lock, 1, 8, true), 1, '同時合成数'),
      intervalTime: field(numeric(engine.intervalTime, 20, 60000, true), 1000, '合成間隔'),
      options,
    },
  };
}

function createSettingsStore(filename) {
  let pendingWrite = Promise.resolve();

  async function load() {
    await pendingWrite;
    let contents;
    try {
      contents = await fs.readFile(filename, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return normalize({}, false);
      throw error;
    }
    let saved;
    try {
      saved = JSON.parse(contents.replace(/^\uFEFF/, ''));
    } catch {
      return normalize({}, false);
    }
    // Older versions stored numeric fields as strings and included a shell command.
    // Projecting both formats through the whitelist keeps only supported settings.
    return normalize(saved?.juncat?.default, false);
  }

  async function save(input) {
    const settings = normalize(input, true);
    const write = pendingWrite.then(async () => {
      const temporary = `${filename}.${randomUUID()}.tmp`;
      await fs.mkdir(path.dirname(filename), {recursive: true});
      try {
        await fs.writeFile(temporary, JSON.stringify({juncat: {default: settings}}), {flag: 'wx', mode: 0o600});
        await fs.rename(temporary, filename);
      } finally {
        await fs.rm(temporary, {force: true});
      }
      return settings;
    });
    // A transient I/O error must not block the next save attempt.
    pendingWrite = write.catch(() => {});
    return write;
  }

  return {load, save};
}

module.exports = {createSettingsStore, hostname, numeric, optionRanges, isAudioDevice};

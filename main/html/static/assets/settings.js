'use strict';

const api = window.nimosSettings;
const byId = id => document.getElementById(id);
const optionFields = ['speedScale', 'pitchScale', 'intonationScale', 'volumeScale', 'prePhonemeLength', 'postPhonemeLength', 'outputSamplingRate'];

function showValues({port, playing, voicevox}) {
  byId('port').value = port;
  byId('playbackInterval').value = playing.intervalTime;
  showAudioDevices([], playing.audioDevice);
  byId('engineHost').value = voicevox.address;
  byId('enginePort').value = voicevox.port;
  byId('speaker').value = voicevox.speaker;
  byId('concurrency').value = voicevox.lock;
  byId('synthesisInterval').value = voicevox.intervalTime;
  for (const key of optionFields) byId(key).value = voicevox.options[key] ?? '';
  byId('outputStereo').checked = voicevox.options.outputStereo;
}

function readValues() {
  const options = { outputStereo: byId('outputStereo').checked };
  for (const key of optionFields) {
    if (byId(key).value !== '') options[key] = byId(key).valueAsNumber;
  }
  return {
    port: byId('port').valueAsNumber,
    playing: {intervalTime: byId('playbackInterval').valueAsNumber, audioDevice: byId('audioDevice').value},
    voicevox: {
      address: byId('engineHost').value,
      port: byId('enginePort').valueAsNumber,
      speaker: byId('speaker').valueAsNumber,
      lock: byId('concurrency').valueAsNumber,
      intervalTime: byId('synthesisInterval').valueAsNumber,
      options,
    },
  };
}

function showAudioDevices(devices, selected) {
  const menu = byId('audioDevice');
  menu.replaceChildren(new Option('自動選択（既定）', 'auto'));
  for (const {id, label} of devices) {
    const backend = id.split('/', 1)[0];
    menu.add(new Option(label === id ? label : `${label}（${backend}）`, id));
  }
  if (selected !== 'auto' && !devices.some(({id}) => id === selected)) {
    menu.add(new Option(`${selected}（一覧にありません）`, selected));
  }
  menu.value = selected;
}

async function refreshAudioDevices() {
  const button = byId('refreshAudioDevices');
  const status = byId('audioDeviceStatus');
  if (button.disabled) return;
  button.disabled = true;
  status.textContent = 'mpv で再生デバイスを検索中…';
  try {
    const devices = await api.audioDevices();
    showAudioDevices(devices, byId('audioDevice').value);
    status.textContent = devices.length ? '' : '個別に指定できる再生デバイスが見つかりませんでした。';
  } catch {
    status.textContent = '再生デバイス一覧を取得できませんでした。mpv がインストールされているか確認してください。';
  } finally {
    button.disabled = false;
  }
}

let speakerRequest = 0;
async function refreshSpeakers() {
  const request = ++speakerRequest;
  const list = byId('speakerList');
  list.replaceChildren();
  byId('speakerStatus').textContent = '話者一覧を取得中…';
  try {
    const speakers = await api.speakers();
    if (request !== speakerRequest) return;
    const choices = document.createDocumentFragment();
    for (const speaker of speakers) {
      for (const style of speaker.styles) {
        const option = document.createElement('option');
        option.value = String(style.id);
        option.label = `${speaker.name}（${style.name}）`;
        choices.append(option);
      }
    }
    list.replaceChildren(choices);
    byId('speakerStatus').textContent = list.children.length ? '' : '話者一覧が空です。話者 ID を入力できます。';
  } catch {
    if (request === speakerRequest) byId('speakerStatus').textContent = '話者一覧を取得できませんでした。話者 ID を入力できます。';
  }
}

async function openSettings() {
  if (!api) return;
  const form = byId('settingsForm');
  const status = byId('status');
  try {
    const {settings, appVersion} = await api.read();
    showValues(settings);
    byId('appVersion').textContent = appVersion;
    status.textContent = '';
    form.hidden = false;
    refreshSpeakers();
    byId('refreshAudioDevices').addEventListener('click', refreshAudioDevices);
    refreshAudioDevices();
  } catch {
    status.textContent = '設定を読み込めませんでした。';
    return;
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const saveButton = byId('save');
    if (saveButton.disabled || !form.reportValidity()) return;
    saveButton.disabled = true;
    status.textContent = '保存中…';
    try {
      await api.save(readValues());
      status.textContent = '設定を保存しました。';
      refreshSpeakers();
    } catch {
      status.textContent = '設定を保存できませんでした。入力内容、再生デバイスの接続、設定ファイルの書き込み権限を確認してください。';
    } finally {
      saveButton.disabled = false;
    }
  });
}

openSettings();

const path = require('node:path');
const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require('electron');
const { createSettingsStore, isAudioDevice } = require('./settings');
const { createSpeech } = require('./speech');
const { createWebApp, listenLocal, contactLinks } = require('./web');
const { isSettingsSender, restrictNavigation } = require('./security');

async function start() {
  await app.whenReady();
  const store = createSettingsStore(path.join(app.getPath('userData'), 'settei.json'));
  let settings = await store.load();
  const version = app.getVersion();
  const links = contactLinks(version);
  const speech = createSpeech(() => settings);
  const web = createWebApp({
    speech, getSettings: () => settings, appName: app.name, version, versions: process.versions, links,
  });
  const server = await listenLocal(web, settings.port);
  const origin = 'http://127.0.0.1:' + server.address().port;
  let window;

  app.once('before-quit', () => {
    speech.close();
    server.close();
    server.closeAllConnections();
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  function handleSettings(channel, handler) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isSettingsSender(event, window, origin)) throw new Error('設定はアプリの設定画面から変更してください。');
      return handler(...args);
    });
  }
  handleSettings('nimos:settings:read', () => ({ settings, appVersion: version }));
  handleSettings('nimos:settings:speakers', () => speech.getSpeakers());
  handleSettings('nimos:settings:audio-devices', () => speech.getAudioDevices());
  handleSettings('nimos:settings:save', async input => {
    const device = input?.playing?.audioDevice;
    if (device !== undefined && device !== 'auto' && device !== settings.playing.audioDevice &&
        (!isAudioDevice(device) || !(await speech.getAudioDevices()).some(({id}) => id === device))) {
      throw new TypeError('一覧から再生デバイスを選択してください。');
    }
    settings = await store.save(input);
    return settings;
  });

  app.setAboutPanelOptions({
    applicationName: app.name, applicationVersion: version, copyright: '(c) hiyoko Project',
    authors: ['hiyoko', 'sekaii'], website: 'https://github.com/hiyok0/Nimos',
    iconPath: path.join(__dirname, 'html/static/assets/icon.png'),
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu', label: '編集' },
    { label: '表示', submenu: [{ role: 'reload', label: 'ページを再読み込み' }] },
  ]));

  function showWindow() {
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      return;
    }
    window = new BrowserWindow({
      width: 480, height: 800,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        additionalArguments: ['--nimos-ui-origin=' + origin],
      },
    });
    restrictNavigation(window.webContents, origin, links, url => shell.openExternal(url));
    window.on('closed', () => { window = null; });
    window.loadURL(origin).catch(() => console.warn('アプリの画面を読み込めませんでした。'));
  }
  app.on('activate', showWindow);
  app.on('second-instance', showWindow);
  // Keep serving speech requests when the user closes the settings window.
  app.on('window-all-closed', () => {});
  console.log('Nimos の待受先 ' + origin);
  showWindow();
}

if (require('electron-squirrel-startup') || !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start().catch(error => {
    dialog.showErrorBox('Nimos を起動できませんでした', error.message);
    app.quit();
  });
}

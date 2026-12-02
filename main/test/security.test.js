const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { isSettingsSender, restrictNavigation } = require('../security');

const origin = 'http://127.0.0.1:50080';

test('only the active settings window and its main frame can use settings IPC', () => {
  const frame = { url: origin + '/settings' };
  const contents = { mainFrame: frame };
  const window = { isDestroyed: () => false, webContents: contents };
  const event = { sender: contents, senderFrame: frame };
  assert.equal(isSettingsSender(event, window, origin), true);
  assert.equal(isSettingsSender({ ...event, sender: { mainFrame: frame } }, window, origin), false);
  assert.equal(isSettingsSender({ ...event, senderFrame: { url: frame.url } }, window, origin), false);
  assert.equal(isSettingsSender({ ...event, senderFrame: null }, window, origin), false);
  assert.equal(isSettingsSender(event, null, origin), false);
  assert.equal(isSettingsSender(event, { ...window, isDestroyed: () => true }, origin), false);
  for (const url of [origin + '/', origin + '/pages?page=about', 'http://127.0.0.1:50081/settings']) {
    frame.url = url;
    assert.equal(isSettingsSender(event, window, origin), false);
  }
});

test('navigation keeps local pages in the app and opens only listed external links', () => {
  const contents = new EventEmitter();
  let handlePopup;
  contents.setWindowOpenHandler = handler => { handlePopup = handler; };
  const listed = 'https://example.invalid/project';
  const unlisted = 'https://example.invalid/another';
  const opened = [];
  restrictNavigation(contents, origin, new Map([['project', listed]]), async url => { opened.push(url); });
  function navigate(event, url, isMainFrame = true) {
    let prevented = false;
    contents.emit(event, { url, isMainFrame, preventDefault() { prevented = true; } });
    return prevented;
  }
  assert.equal(navigate('will-navigate', origin + '/settings'), false);
  assert.equal(navigate('will-redirect', listed), true);
  assert.equal(navigate('will-navigate', unlisted), true);
  assert.equal(navigate('will-redirect', listed, false), true);
  assert.deepEqual(handlePopup({ url: listed }), { action: 'deny' });
  assert.deepEqual(handlePopup({ url: unlisted }), { action: 'deny' });
  assert.deepEqual(opened, [listed, listed]);
});

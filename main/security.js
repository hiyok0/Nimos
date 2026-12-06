function isSettingsSender(event, window, origin) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
  const frame = event.senderFrame;
  return Boolean(frame && frame === event.sender.mainFrame && frame.url === origin + '/settings');
}

function restrictNavigation(contents, origin, links, openExternal) {
  const allowedLinks = new Set(links.values());
  function isLocal(url) {
    try { return new URL(url).origin === origin; } catch { return false; }
  }
  function openLink(url) {
    if (allowedLinks.has(url)) openExternal(url).catch(() => console.warn('外部リンクを開けませんでした。'));
  }
  function navigate(event) {
    if (isLocal(event.url)) return;
    event.preventDefault();
    if (event.isMainFrame) openLink(event.url);
  }
  contents.on('will-navigate', navigate);
  contents.on('will-redirect', navigate);
  contents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: 'deny' };
  });
}

module.exports = { isSettingsSender, restrictNavigation };

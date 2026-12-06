const express = require('express');
const Handlebars = require('handlebars');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const html = path.join(__dirname, 'html');
const publicPages = new Set(['about', 'opensorcelicenses', 'remixiconlisence', 'report']);
const mainMenu = [
  { name: 'Settings', link: '/settings', icon: 'settings-5-line', color: 'gainsboro' },
  { name: 'Clear', link: '/clear', icon: 'delete-bin-2-line', color: '#cc526a' },
];
const subMenu = [
  { name: 'About', link: '/pages?page=about', icon: 'passport-line', color: 'lightyellow' },
  { name: 'GitHub', link: '/contact?on=GitHub', icon: 'github-fill', color: 'white' },
  { name: 'Twitter', link: '/contact?on=Jewel_Flash', icon: 'twitter-fill', color: 'rgb(91,154,236)' },
  { name: 'License表示', link: '/pages?page=opensorcelicenses', icon: 'file-paper-2-line', color: 'aliceblue' },
  { name: 'Icon License', link: '/pages?page=remixiconlisence', icon: 'file-paper-2-line', color: 'dodgerblue' },
];

function contactLinks(version) {
  return new Map(Object.entries({
    Twitter: 'https://twitter.com/intent/tweet?text=%40Jewel_Flash%20%40JeweI_Flash',
    Jewel_Flash: 'https://twitter.com/Jewel_Flash',
    GoogleForm: 'https://docs.google.com/forms/d/e/1FAIpQLSdKhOCD_lNTRkiFTlN8EBMSuZUH-ikkNt94Vv4XySZwbi8YSQ/viewform?usp=pp_url&entry.1513291423=' + encodeURIComponent(version),
    GitHub: 'https://github.com/hiyok0/Nimos/',
    GitHubIssue: 'https://github.com/hiyok0/Nimos/issues/new/choose',
    DiscordInvite: 'https://discord.com/invite/CgVzQNXSnS',
    DiscordIntro: 'https://nimos.pages.dev/community#discord',
    HP: 'https://nimos.pages.dev/',
    VoicevoxGitHub: 'https://github.com/VOICEVOX/voicevox_engine',
    RemixIcon: 'https://remixicon.com/',
  }));
}

function createWebApp({ speech, getSettings, appName, version, versions, links }) {
  const app = express();
  const views = Handlebars.create();
  for (const name of ['defaultHead', 'header']) {
    views.registerPartial(name, fs.readFileSync(path.join(html, 'partials', name + '.hbs'), 'utf8'));
  }
  const templates = new Map();
  for (const name of ['top', 'settings', ...Array.from(publicPages, page => 'pages/' + page)]) {
    const source = fs.readFileSync(path.join(html, 'views', name + '.hbs'), 'utf8');
    templates.set(name, views.compile(source));
  }
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const { localAddress, localPort } = req.socket;
    const host = req.get('host');
    if (host !== `${localAddress}:${localPort}` &&
        !(localAddress === '127.0.0.1' && host === `localhost:${localPort}`)) return res.sendStatus(403);
    const origin = req.get('origin');
    if ((origin && origin !== 'http://' + host) || req.get('sec-fetch-site') === 'cross-site') {
      return res.sendStatus(403);
    }
    res.set({
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'SAMEORIGIN',
      'Cache-Control': 'no-store',
    });
    next();
  });

  app.get('/talk', (req, res) => {
    speech.enqueue(req.query);
    res.json({ appname: appName });
  });
  app.get('/clear', (req, res) => {
    speech.clear();
    if (req.get('user-agent')?.includes('live-comment-viewer')) return res.send(appName);
    res.redirect('/?finished=true');
  });
  app.get('/GetVoiceList', async (_req, res) => {
    try {
      res.json(await speech.getVoiceList());
    } catch {
      res.json({ voiceList: [{ id: getSettings().voicevox.speaker, kind: 'error', name: '話者リストの取得に失敗しました。', alias: '' }] });
    }
  });
  app.get('/', (req, res) => {
    const port = req.socket.localPort;
    res.send(templates.get('top')({
      appName, port, processVersions: versions, nusuttoChanVersion: version,
      finished: req.query.finished === 'true', mainMenu, subMenu,
    }));
  });
  app.get('/settings', (_req, res) => {
    res.set('X-Frame-Options', 'DENY');
    res.set('Content-Security-Policy', res.get('Content-Security-Policy').replace("frame-ancestors 'self'", "frame-ancestors 'none'"));
    res.send(templates.get('settings')({}));
  });
  app.get('/pages', (req, res) => {
    if (!publicPages.has(req.query.page)) return res.sendStatus(404);
    res.send(templates.get('pages/' + req.query.page)({}));
  });
  app.get('/contact', (req, res) => {
    if (!req.query.on) return res.redirect('/pages?page=report');
    const url = links.get(req.query.on);
    if (!url) return res.sendStatus(404);
    res.redirect(url);
  });
  const fonts = path.dirname(require.resolve('remixicon/fonts/remixicon.css'));
  app.get('/vendor/remixicon/license.txt', (_req, res) => {
    res.type('text/plain').sendFile(path.resolve(fonts, '..', 'License'));
  });
  app.use('/vendor/remixicon', express.static(fonts, { index: false }));
  app.use(express.static(path.join(html, 'static')));
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return res.end();
    const status = [400, 403, 404, 413, 429, 503].includes(error.status) ? error.status : 500;
    res.sendStatus(status);
  });
  return app;
}

// Bind the socket before selecting the port, so another process cannot take it in between.
async function listenWeb(app, startPort) {
  const server = http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, app);
  for (let port = startPort; port <= 65535; port++) {
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '0.0.0.0', () => { server.off('error', reject); resolve(); });
      });
      return server;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      server.removeAllListeners('listening');
    }
  }
  throw new Error('待受に使用できるポートがありません。');
}

module.exports = { createWebApp, listenWeb, contactLinks };

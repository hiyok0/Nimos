const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { generateLicensePage } = require('../scripts/generate-licenses');

test('license page includes installed notices and escapes package metadata and text', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimos-licenses-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'main');
  const pkg = path.join(root, 'node_modules', 'example');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'template.hbs'), '{{licenses}}');
  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ packages: {
    '': {}, 'node_modules/example': {}, 'node_modules/dev-only': { dev: true },
    'node_modules/optional': { optional: true }
  } }));
  const manifest = { name: 'Example & Co', version: '1.0.0', license: 'MIT', homepage: 'ftp://example.org' };
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(pkg, 'LICENSE'), '<copyright> $&');
  fs.writeFileSync(path.join(pkg, 'NOTICE.txt'), 'Second notice.');

  const page = generateLicensePage(root);
  assert.match(page, /Example &amp; Co@1\.0\.0/);
  assert.match(page, /&lt;copyright&gt; \$&amp;/);
  assert.match(page, /Second notice\./);
  assert.doesNotMatch(page, /href=/);

  manifest.homepage = 'https://example.org/?a=1&b=2';
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify(manifest));
  assert.match(generateLicensePage(root), /href="https:\/\/example\.org\/\?a=1&amp;b=2"/);
});

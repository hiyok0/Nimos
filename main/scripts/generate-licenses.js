const fs = require('node:fs');
const path = require('node:path');

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const licenseFile = /^(?:licen[cs]es?|copying|notice|copyright|patents)(?:$|[._-])/i;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => entities[character]);
}

function homepageLink(homepage, label) {
  if (typeof homepage === 'string' && URL.canParse(homepage)) {
    const url = new URL(homepage);
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return `<a href="${escapeHtml(url.href)}" rel="noreferrer">${label}</a>`;
    }
  }
  return label;
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '' && relative !== '..' &&
    !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function readPackageDirectory(modules, directory) {
  const resolved = fs.realpathSync(directory);
  if (!isInside(modules, resolved)) {
    throw new Error(`Package is outside node_modules: ${directory}`);
  }
  return resolved;
}

function readText(directory, file) {
  const resolved = fs.realpathSync(path.join(directory, file));
  if (!isInside(directory, resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`Invalid package file: ${file}`);
  }
  return fs.readFileSync(resolved, 'utf8').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '');
}

function renderPackage(directory) {
  const pkg = JSON.parse(readText(directory, 'package.json'));
  const name = homepageLink(pkg.homepage, escapeHtml(`${pkg.name}@${pkg.version}`));
  const licenses = [pkg.license ?? pkg.licenses ?? []].flat();
  const declaration = licenses.map(item => typeof item === 'string' ? item : item?.type)
    .filter(Boolean).join(', ');
  const files = fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && licenseFile.test(entry.name))
    .map(entry => entry.name);
  const declaredFile = /^SEE LICEN[CS]E IN (.+)$/i.exec(declaration)?.[1];
  if (declaredFile && !files.includes(declaredFile)) files.push(declaredFile);

  const notices = files.sort().map(file =>
    `<h3>${escapeHtml(file)}</h3><pre>${escapeHtml(readText(directory, file))}</pre>`);
  // Prefer the distributed license text. A package's metadata may be stale.
  return [`<section><h2>${name}</h2>`, !notices.length && declaration && `<p>${escapeHtml(declaration)}</p>`,
    ...notices, '</section>'].filter(Boolean).join('\n');
}

function generateLicensePage(root) {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const realRoot = fs.realpathSync(root);
  const modules = fs.realpathSync(path.join(realRoot, 'node_modules'));
  const sections = [];
  for (const location of Object.keys(lock.packages).sort()) {
    const entry = lock.packages[location];
    // Electron is a development dependency of Forge, but its runtime ships with Nimos.
    if (!location || (entry.dev && location !== 'node_modules/electron')) continue;
    const directory = path.resolve(realRoot, location);
    if (!isInside(modules, directory)) throw new Error(`Invalid package location: ${location}`);
    if (entry.optional && !fs.existsSync(directory)) continue;
    sections.push(renderPackage(readPackageDirectory(modules, directory)));
  }
  const template = fs.readFileSync(path.join(root, '..', 'template.hbs'), 'utf8');
  // Use a callback so dollar sequences inside third-party license text remain literal.
  return template.replace('{{licenses}}', () => sections.join('\n'));
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  const output = path.join(root, 'html', 'static', 'opensorcelicenses', 'index.html');
  fs.writeFileSync(output, generateLicensePage(root));
}

module.exports = { generateLicensePage };

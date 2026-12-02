const path = require('node:path');
const fs = require('node:fs/promises');
const {generateLicensePage} = require('./scripts/generate-licenses');

const icon = path.join(__dirname, 'html', 'static', 'assets', 'icon.png');
const nativeIcons = {
  darwin: path.join(__dirname, '..', 'icon.icns'),
  win32: path.join(__dirname, 'html', 'static', 'favicon.ico'),
};
// Linux installers need the case-sensitive name of the packaged executable.
const linuxOptions = {bin: 'Nimos', icon, categories: ['AudioVideo', 'Audio']};

module.exports = {
  packagerConfig: {
    asar: true,
    icon: nativeIcons[process.platform],
    ignore: [
      /^\/(?:test|scripts)(?:\/|$)/,
      /^\/forge\.config\.js$/,
      /^\/node_modules\/remixicon\/(?!fonts(?:\/|$)|package\.json$|License$)/,
      /^\/node_modules\/remixicon\/fonts\/(?!remixicon\.(?:css|woff2?|ttf|eot|svg)$)/,
    ],
  },
  hooks: {
    async packageAfterCopy(_config, buildPath) {
      const destination = path.join(buildPath, 'html', 'static', 'opensorcelicenses', 'index.html');
      await fs.writeFile(destination, generateLicensePage(__dirname));
    },
  },
  makers: [
    {name: '@electron-forge/maker-squirrel', platforms: ['win32'], config: {}},
    {name: '@electron-forge/maker-zip', platforms: ['darwin'], config: {}},
    {name: '@electron-forge/maker-deb', platforms: ['linux'], config: {options: {...linuxOptions, depends: ['mpv']}}},
    {
      name: '@electron-forge/maker-rpm',
      platforms: ['linux'],
      // RPM requires a License tag. The project has not declared its own license.
      config: {options: {...linuxOptions, requires: ['mpv'], license: 'NOASSERTION'}},
    },
  ],
};

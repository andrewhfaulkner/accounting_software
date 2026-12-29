'use strict';

// Download the Windows embeddable Python runtime and install the books API
// packages into it. electron-builder copies build/python-runtime into the
// portable as resources/python-runtime. The user does not install Python.

const { spawnSync } = require('child_process');
const fs = require('fs');
const https = require('https');
const path = require('path');

const PYTHON_VERSION = '3.12.10';
const ZIP_NAME = `python-${PYTHON_VERSION}-embed-amd64.zip`;
const ZIP_URL = `https://www.python.org/ftp/python/${PYTHON_VERSION}/${ZIP_NAME}`;
const ROOT = path.join(__dirname, '..');
const BUILD = path.join(ROOT, 'build');
const RUNTIME = path.join(BUILD, 'python-runtime');
const ZIP_PATH = path.join(BUILD, ZIP_NAME);
const MARKER = path.join(RUNTIME, 'versa-runtime.json');

function log(message) {
  process.stdout.write(`${message}\n`);
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    const request = (current) => {
      https
        .get(current, (response) => {
          if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
            response.resume();
            request(response.headers.location);
            return;
          }
          if (response.statusCode !== 200) {
            reject(new Error(`Download failed (${response.statusCode}) for ${current}`));
            return;
          }
          response.pipe(file);
          file.on('finish', () => file.close(resolve));
        })
        .on('error', reject);
    };
    request(url);
  });
}

function unzip(zipPath, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const result = spawnSync('python3', ['-c', `
import zipfile, sys
zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])
`, zipPath, dest], { stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error('Could not unpack the embeddable Python runtime.');
  }
}

function enableSitePackages(runtimeDir) {
  const pth = fs.readdirSync(runtimeDir).find((name) => name.endsWith('._pth'));
  if (!pth) throw new Error('Embeddable Python is missing its ._pth file.');
  const pthPath = path.join(runtimeDir, pth);
  const lines = fs.readFileSync(pthPath, 'utf8').split(/\r?\n/);
  const next = [];
  let sawSitePackages = false;
  let sawImportSite = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === 'Lib\\site-packages' || trimmed === 'Lib/site-packages') {
      sawSitePackages = true;
      next.push('Lib\\site-packages');
      continue;
    }
    if (trimmed === 'import site' || trimmed === '#import site' || trimmed === '# import site') {
      sawImportSite = true;
      next.push('import site');
      continue;
    }
    next.push(line);
  }
  if (!sawSitePackages) next.push('Lib\\site-packages');
  // Packaged layout puts the API sources next to this runtime: resources/python.
  // Embeddable Python ignores PYTHONPATH, so the sources directory must be on ._pth.
  if (!next.some((line) => line.trim() === '..\\python' || line.trim() === '../python')) {
    next.push('..\\python');
  }
  if (!sawImportSite) next.push('import site');
  fs.writeFileSync(pthPath, `${next.filter((line, index, all) => line !== '' || index < all.length - 1).join('\n')}\n`);
}

function installPackages(runtimeDir) {
  const target = path.join(runtimeDir, 'Lib', 'site-packages');
  fs.mkdirSync(target, { recursive: true });
  const requirements = path.join(ROOT, 'python', 'requirements.txt');
  const result = spawnSync(
    'python3',
    [
      '-m',
      'pip',
      'install',
      '--disable-pip-version-check',
      '--upgrade',
      '--only-binary=:all:',
      '--platform',
      'win_amd64',
      '--python-version',
      '312',
      '--implementation',
      'cp',
      '--abi',
      'cp312',
      '--target',
      target,
      '-r',
      requirements,
    ],
    { stdio: 'inherit' }
  );
  if (result.status !== 0) {
    throw new Error('Could not install the Windows Python packages for the portable.');
  }
}

function runtimeReady() {
  if (!fs.existsSync(MARKER) || !fs.existsSync(path.join(RUNTIME, 'python.exe'))) return false;
  try {
    const marker = JSON.parse(fs.readFileSync(MARKER, 'utf8'));
    const pth = fs.readdirSync(RUNTIME).find((name) => name.endsWith('._pth'));
    const pthText = pth ? fs.readFileSync(path.join(RUNTIME, pth), 'utf8') : '';
    return marker.python === PYTHON_VERSION && marker.packages === true && pthText.includes('..\\python');
  } catch (_) {
    return false;
  }
}

async function main() {
  if (runtimeReady()) {
    log(`Python runtime ${PYTHON_VERSION} is already prepared.`);
    return;
  }
  fs.mkdirSync(BUILD, { recursive: true });
  if (fs.existsSync(RUNTIME)) fs.rmSync(RUNTIME, { recursive: true, force: true });
  if (!fs.existsSync(ZIP_PATH)) {
    log(`Downloading ${ZIP_URL}`);
    await download(ZIP_URL, ZIP_PATH);
  }
  log('Unpacking the Windows Python runtime');
  unzip(ZIP_PATH, RUNTIME);
  if (!fs.existsSync(path.join(RUNTIME, 'python.exe'))) {
    throw new Error('The embeddable Python download did not contain python.exe.');
  }
  enableSitePackages(RUNTIME);
  log('Installing sqlalchemy, openpyxl, reportlab, and cryptography for Windows');
  installPackages(RUNTIME);
  fs.writeFileSync(
    MARKER,
    `${JSON.stringify({ python: PYTHON_VERSION, packages: true, platform: 'win_amd64' }, null, 2)}\n`
  );
  log(`Prepared ${RUNTIME}`);
}

main().catch((error) => {
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});

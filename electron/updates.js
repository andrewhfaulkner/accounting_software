'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// One Versa: the portable exe. It reads the GitHub release feed for
// andrewhfaulkner/accounting_software and, when that release is newer,
// downloads the portable asset and replaces the file it was started from.
const FEED_URL = 'https://github.com/andrewhfaulkner/accounting_software/releases/latest/download/latest.yml';

function shouldCheckForUpdates(app) {
  return !!(app && app.isPackaged);
}

function isNewer(latest, current) {
  const parse = (value) => String(value || '').split(/[.-]/).map((part) => {
    const match = /^(\d+)/.exec(part);
    return match ? parseInt(match[1], 10) : 0;
  });
  const next = parse(latest);
  const now = parse(current);
  const length = Math.max(next.length, now.length);
  for (let i = 0; i < length; i += 1) {
    const delta = (next[i] || 0) - (now[i] || 0);
    if (delta > 0) return true;
    if (delta < 0) return false;
  }
  return false;
}

function parseLatestYml(text) {
  const source = String(text || '');
  const read = (name) => {
    const match = new RegExp(`^${name}:\\s*['"]?([^\\s'"]+)`, 'm').exec(source);
    return match ? match[1] : '';
  };
  return {
    version: read('version'),
    path: read('path'),
    sha512: read('sha512'),
    size: Number(read('size')) || 0,
  };
}

function portableAssetName(info) {
  const named = info && info.path ? String(info.path) : '';
  if (/portable/i.test(named)) return named;
  if (info && info.version) return `Versa-${info.version}-portable.exe`;
  return '';
}

function describeCheck({ current, latest, downloaded, error }) {
  if (error || !latest) return 'Versa could not read GitHub releases. The app will keep running.';
  if (!isNewer(latest, current)) return `Versa ${current} is the newest GitHub release.`;
  if (downloaded) return `Versa ${latest} is downloaded. Restart to replace this portable.`;
  return `Versa ${latest} is on GitHub. The download did not finish.`;
}

function request(url, redirects, callback) {
  const lib = String(url).startsWith('http:') ? http : https;
  const req = lib.get(url, { headers: { 'User-Agent': 'Versa', Accept: '*/*' } }, (res) => {
    const code = res.statusCode || 0;
    if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
      res.resume();
      if (redirects >= 5) {
        callback(new Error('Too many redirects'));
        return;
      }
      request(new URL(res.headers.location, url).href, redirects + 1, callback);
      return;
    }
    callback(null, res);
  });
  req.on('error', (error) => callback(error));
}

function fetchBuffer(url) {
  return new Promise((resolve, reject) => {
    request(url, 0, (error, res) => {
      if (error) {
        reject(error);
        return;
      }
      if ((res.statusCode || 0) >= 400) {
        res.resume();
        reject(new Error(`GitHub returned ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
  });
}

function downloadTo(url, dest) {
  return new Promise((resolve, reject) => {
    request(url, 0, (error, res) => {
      if (error) {
        reject(error);
        return;
      }
      if ((res.statusCode || 0) >= 400) {
        res.resume();
        reject(new Error(`GitHub returned ${res.statusCode}`));
        return;
      }
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve(dest)));
      file.on('error', (err) => {
        file.close(() => {
          fs.unlink(dest, () => reject(err));
        });
      });
    });
  });
}

let pendingFile = '';
let pendingVersion = '';

function assetUrl(name) {
  return new URL(name, FEED_URL).href;
}

async function checkForPortableUpdate({ app, manual, env }) {
  const current = typeof app.getVersion === 'function' ? app.getVersion() : '';
  const source = env || process.env;
  if (!manual && !shouldCheckForUpdates(app)) {
    return { enabled: false, update: false, current, message: '' };
  }
  try {
    const yml = (await fetchBuffer(FEED_URL)).toString('utf8');
    const info = parseLatestYml(yml);
    const latest = info.version;
    if (!latest || !isNewer(latest, current)) {
      pendingFile = '';
      pendingVersion = '';
      return {
        enabled: true,
        update: false,
        current,
        version: latest || current,
        message: describeCheck({ current, latest: latest || current }),
      };
    }
    const name = portableAssetName(info);
    const dest = path.join(os.tmpdir(), `versa-${latest}-portable.exe`);
    await downloadTo(assetUrl(name), dest);
    if (info.sha512 && /portable/i.test(info.path || '')) {
      const hash = crypto.createHash('sha512').update(fs.readFileSync(dest)).digest('base64');
      if (hash !== info.sha512) {
        fs.unlink(dest, () => {});
        throw new Error('The downloaded portable did not match the release.');
      }
    }
    const portableFile = source.PORTABLE_EXECUTABLE_FILE || '';
    if (!portableFile) {
      fs.unlink(dest, () => {});
      return {
        enabled: true,
        update: false,
        current,
        version: latest,
        message: describeCheck({ current, latest, downloaded: false }),
      };
    }
    pendingFile = dest;
    pendingVersion = latest;
    return {
      enabled: true,
      update: true,
      ready: true,
      current,
      version: latest,
      message: describeCheck({ current, latest, downloaded: true }),
    };
  } catch (_) {
    return {
      enabled: true,
      update: false,
      error: true,
      current,
      message: describeCheck({ current, error: true }),
    };
  }
}

function applyPortableUpdate(app, env) {
  const source = env || process.env;
  const target = source.PORTABLE_EXECUTABLE_FILE || '';
  if (!pendingFile || !target || !fs.existsSync(pendingFile)) {
    return { ok: false };
  }
  const script = path.join(os.tmpdir(), 'versa-apply-update.cmd');
  const body = [
    '@echo off',
    'setlocal',
    'set "SOURCE=%~1"',
    'set "TARGET=%~2"',
    'set TRIES=0',
    ':again',
    'set /a TRIES+=1',
    'copy /Y "%SOURCE%" "%TARGET%" >nul',
    'if not errorlevel 1 goto done',
    'if %TRIES% GEQ 30 exit /b 1',
    'timeout /t 1 /nobreak >nul',
    'goto again',
    ':done',
    'start "" "%TARGET%"',
    'del /F /Q "%SOURCE%"',
    'del /F /Q "%~f0"',
    '',
  ].join('\r\n');
  fs.writeFileSync(script, body);
  spawn('cmd.exe', ['/c', script, pendingFile, target], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }).unref();
  pendingFile = '';
  if (app && typeof app.quit === 'function') app.quit();
  return { ok: true, version: pendingVersion };
}

module.exports = {
  FEED_URL,
  shouldCheckForUpdates,
  isNewer,
  parseLatestYml,
  portableAssetName,
  describeCheck,
  checkForPortableUpdate,
  applyPortableUpdate,
};

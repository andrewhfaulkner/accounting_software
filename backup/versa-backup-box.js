#!/usr/bin/env node
'use strict';

// Tiny Versa backup box. It stores timestamped SQLite snapshots and hands the
// newest one back. It is not a live ledger and it does not open the books.

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');

const SNAPSHOT_NAME = /^[A-Za-z0-9._-]+\.sqlite$/i;
const MAX_BYTES = 512 * 1024 * 1024;

function argValue(args, name, fallback) {
  const index = args.indexOf(name);
  if (index === -1 || index === args.length - 1) return fallback;
  return args[index + 1];
}

function isLoopbackHost(host) {
  const name = String(host || '').toLowerCase();
  return name === '127.0.0.1' || name === 'localhost' || name === '::1';
}

function isLoopbackAddress(address) {
  const text = String(address || '');
  return text === '127.0.0.1' || text === '::1' || text === ':ffff:127.0.0.1';
}

function parseArgs(argv) {
  const args = argv.slice(2);
  return {
    dir: path.resolve(argValue(args, '--dir', path.join(process.cwd(), 'versa-snapshots'))),
    port: Number(argValue(args, '--port', '8787')),
    host: String(argValue(args, '--host', '')),
    token: String(argValue(args, '--token', process.env.VERSA_BACKUP_TOKEN || '')),
    cert: argValue(args, '--cert', ''),
    key: argValue(args, '--key', ''),
  };
}

function newestSnapshot(dir) {
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir)
    .filter((name) => SNAPSHOT_NAME.test(name) && name.toLowerCase() !== 'latest.sqlite')
    .map((name) => {
      const file = path.join(dir, name);
      const stat = fs.statSync(file);
      return { name, file, mtime: stat.mtimeMs, size: stat.size };
    })
    .filter((item) => item.size >= 15)
    .sort((left, right) => right.mtime - left.mtime || right.name.localeCompare(left.name));
  return files[0] || null;
}

function listSnapshots(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => SNAPSHOT_NAME.test(name))
    .sort()
    .map((name) => ({ name, bytes: fs.statSync(path.join(dir, name)).size }));
}

function send(res, status, body, headers) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body || ''));
  res.writeHead(status, {
    'content-length': payload.length,
    ...headers,
  });
  res.end(payload);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Snapshot is too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function authorized(req, token) {
  if (!token) return true;
  const header = String(req.headers.authorization || '');
  return header === `Bearer ${token}`;
}

function createHandler({ dir, token, httpsOnlyLocal }) {
  fs.mkdirSync(dir, { recursive: true });
  return async (req, res) => {
    try {
      if (httpsOnlyLocal && !isLoopbackAddress(req.socket.remoteAddress)) {
        send(res, 403, 'Plain HTTP is only allowed from this computer.', { 'content-type': 'text/plain' });
        return;
      }
      if (!authorized(req, token)) {
        send(res, 401, 'Backup token required.', { 'content-type': 'text/plain' });
        return;
      }
      const url = new URL(req.url || '/', 'http://backup.local');
      const leaf = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      if (req.method === 'GET' && (leaf === '' || leaf === 'backup')) {
        const latest = newestSnapshot(dir);
        send(res, 200, JSON.stringify({
          role: 'backup-box',
          latest: latest ? latest.name : null,
          snapshots: listSnapshots(dir),
        }), { 'content-type': 'application/json' });
        return;
      }
      if (req.method === 'GET' && (leaf === 'latest' || leaf === 'backup/latest')) {
        const latest = newestSnapshot(dir);
        if (!latest) {
          send(res, 404, 'No snapshot yet.', { 'content-type': 'text/plain' });
          return;
        }
        const bytes = fs.readFileSync(latest.file);
        send(res, 200, bytes, {
          'content-type': 'application/octet-stream',
          'x-versa-snapshot': latest.name,
        });
        return;
      }
      if (req.method === 'GET' && SNAPSHOT_NAME.test(path.basename(leaf))) {
        const file = path.join(dir, path.basename(leaf));
        if (!fs.existsSync(file)) {
          send(res, 404, 'Snapshot not found.', { 'content-type': 'text/plain' });
          return;
        }
        send(res, 200, fs.readFileSync(file), { 'content-type': 'application/octet-stream' });
        return;
      }
      if (req.method === 'PUT') {
        const name = path.basename(leaf === '' || leaf === 'backup' ? `ledger-local-${Date.now()}.sqlite` : leaf.replace(/^backup\//, ''));
        if (!SNAPSHOT_NAME.test(name) || name.toLowerCase() === 'latest.sqlite') {
          send(res, 400, 'Upload a timestamped .sqlite snapshot.', { 'content-type': 'text/plain' });
          return;
        }
        const bytes = await readBody(req, MAX_BYTES);
        if (bytes.subarray(0, 15).toString() !== 'SQLite format 3') {
          send(res, 400, 'Body must be a SQLite books snapshot.', { 'content-type': 'text/plain' });
          return;
        }
        const dest = path.join(dir, name);
        const temp = `${dest}.${process.pid}.tmp`;
        fs.writeFileSync(temp, bytes);
        fs.renameSync(temp, dest);
        send(res, 201, JSON.stringify({ ok: true, name }), { 'content-type': 'application/json' });
        return;
      }
      send(res, 405, 'Use PUT to upload a snapshot or GET /latest to download one.', { 'content-type': 'text/plain' });
    } catch (error) {
      send(res, 500, error.message || 'Backup box failed.', { 'content-type': 'text/plain' });
    }
  };
}

function start(options) {
  const tls = !!(options.cert && options.key);
  if ((options.cert && !options.key) || (!options.cert && options.key)) {
    throw new Error('HTTPS needs both --cert and --key.');
  }
  const host = options.host || (tls ? '0.0.0.0' : '127.0.0.1');
  if (!tls && !isLoopbackHost(host)) {
    throw new Error('Plain HTTP binds only to localhost. Pass --cert and --key for HTTPS.');
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new Error('Enter a port from 1 to 65535.');
  }
  const handler = createHandler({ dir: options.dir, token: options.token, httpsOnlyLocal: !tls });
  const server = tls
    ? https.createServer({ cert: fs.readFileSync(options.cert), key: fs.readFileSync(options.key) }, handler)
    : http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, host, () => {
      const scheme = tls ? 'https' : 'http';
      const address = server.address();
      resolve({
        server,
        url: `${scheme}://${host === '0.0.0.0' ? '127.0.0.1' : host}:${address.port}`,
        dir: options.dir,
        tls,
      });
    });
  });
}

if (require.main === module) {
  const options = parseArgs(process.argv);
  start(options).then((box) => {
    const where = box.tls ? box.url : `${box.url} (localhost HTTP)`;
    process.stdout.write(`Versa backup box listening at ${where}\nSnapshots: ${box.dir}\nThis box stores backup files. It does not open the books.\n`);
  }).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}

module.exports = {
  parseArgs,
  newestSnapshot,
  createHandler,
  start,
};

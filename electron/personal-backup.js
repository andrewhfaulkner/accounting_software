'use strict';

const fs = require('fs');
const path = require('path');

const SNAPSHOT_NAME = /^[A-Za-z0-9._-]+\.sqlite$/i;

function isLoopbackHost(host) {
  const name = String(host || '').toLowerCase();
  return name === 'localhost' || name === '127.0.0.1' || name === '::1' || name === '[::1]';
}

function normalizePersonalUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  let url;
  try {
    url = new URL(text);
  } catch (_) {
    throw new Error('Enter a personal backup HTTPS address.');
  }
  if (url.username || url.password) {
    throw new Error('Keep the backup token out of the address. Save the token in the token field.');
  }
  const loopback = isLoopbackHost(url.hostname);
  if (url.protocol === 'https:') {
    // HTTPS is the normal personal backup address.
  } else if (url.protocol === 'http:' && loopback) {
    // Plain HTTP is only for the backup box on this computer.
  } else {
    throw new Error('Personal backup uses HTTPS, or plain HTTP only on localhost.');
  }
  url.hash = '';
  url.search = '';
  const href = url.toString().replace(/\/+$/, '');
  return href;
}

function joinBackupUrl(base, leaf) {
  const root = normalizePersonalUrl(base);
  if (!root) throw new Error('Save a personal backup address before using it.');
  const name = String(leaf || '').replace(/^\/+/, '');
  return `${root}/${name}`;
}

function snapshotFileName(filePath) {
  const name = path.basename(String(filePath || ''));
  if (!SNAPSHOT_NAME.test(name)) throw new Error('Backup file name cannot be uploaded.');
  return name;
}

function authHeaders(token) {
  const headers = { 'content-type': 'application/octet-stream', 'x-versa-backup': 'snapshot' };
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

function personalError(status, fallback) {
  if (status === 401 || status === 403) return 'The personal backup address refused the token.';
  if (status === 404) return 'The personal backup address has no snapshot to restore.';
  return fallback || `Personal backup failed (HTTP ${status}).`;
}

function assertSqlite(bytes) {
  if (!bytes || bytes.subarray(0, 15).toString() !== 'SQLite format 3') {
    throw new Error('The personal backup address did not return a SQLite books file.');
  }
  return bytes;
}

async function readBytes(response) {
  if (typeof response.arrayBuffer === 'function') return Buffer.from(await response.arrayBuffer());
  if (Buffer.isBuffer(response.body)) return response.body;
  if (typeof response.text === 'function') return Buffer.from(await response.text());
  return Buffer.alloc(0);
}

async function uploadSnapshot({ baseUrl, filePath, token, fetchImpl }) {
  const bytes = fs.readFileSync(filePath);
  assertSqlite(bytes);
  const name = snapshotFileName(filePath);
  const url = joinBackupUrl(baseUrl, name);
  const fetchFn = fetchImpl || global.fetch;
  if (typeof fetchFn !== 'function') throw new Error('This Versa build cannot reach the personal backup address.');
  const response = await fetchFn(url, {
    method: 'PUT',
    headers: authHeaders(token),
    body: bytes,
  });
  if (!response.ok) {
    throw new Error(personalError(response.status, `Personal backup upload failed (HTTP ${response.status}).`));
  }
  return { url, fileName: name, bytes: bytes.length };
}

async function downloadLatest({ baseUrl, token, fetchImpl }) {
  const url = joinBackupUrl(baseUrl, 'latest');
  const fetchFn = fetchImpl || global.fetch;
  if (typeof fetchFn !== 'function') throw new Error('This Versa build cannot reach the personal backup address.');
  const headers = { accept: 'application/octet-stream' };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetchFn(url, { method: 'GET', headers });
  if (!response.ok) {
    throw new Error(personalError(response.status, `Personal backup download failed (HTTP ${response.status}).`));
  }
  const bytes = assertSqlite(await readBytes(response));
  return { url, bytes };
}

module.exports = {
  isLoopbackHost,
  normalizePersonalUrl,
  joinBackupUrl,
  snapshotFileName,
  uploadSnapshot,
  downloadLatest,
};

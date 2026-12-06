const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function keyPath(dir) {
  return path.join(dir, 'backup-key.bin');
}

function readKey(dir, safeStorage) {
  const file = keyPath(dir);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file);
    if (raw[0] === 1 && safeStorage && safeStorage.isEncryptionAvailable()) {
      return Buffer.from(safeStorage.decryptString(raw.subarray(1)), 'base64');
    }
    if (raw[0] === 0 && raw.length === 33) return raw.subarray(1);
  }
  const key = crypto.randomBytes(32);
  if (safeStorage && safeStorage.isEncryptionAvailable()) {
    const sealed = safeStorage.encryptString(key.toString('base64'));
    fs.writeFileSync(file, Buffer.concat([Buffer.from([1]), sealed]));
  } else {
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0]), key]));
  }
  return key;
}

function encryptJson(value, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, data]).toString('base64');
}

function decryptJson(payload, key) {
  const raw = Buffer.from(payload, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const data = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const text = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  return JSON.parse(text);
}

function encryptSnapshot(plain, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from('VERSAENC1'), iv, tag, data]);
}

function decryptSnapshot(payload, key) {
  if (!payload.subarray(0, 9).equals(Buffer.from('VERSAENC1'))) {
    throw new Error('That file is not an encrypted Versa backup');
  }
  const iv = payload.subarray(9, 21);
  const tag = payload.subarray(21, 37);
  const data = payload.subarray(37);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

function secretFile(dir) {
  return path.join(dir, 'remote-backup.secret');
}

function writeSecret(dir, value, safeStorage) {
  const key = readKey(dir, safeStorage);
  fs.writeFileSync(secretFile(dir), encryptJson(value, key), 'utf8');
}

function readSecret(dir, safeStorage) {
  const file = secretFile(dir);
  if (!fs.existsSync(file)) return {};
  const key = readKey(dir, safeStorage);
  return decryptJson(fs.readFileSync(file, 'utf8'), key);
}

module.exports = {
  readKey,
  encryptSnapshot,
  decryptSnapshot,
  writeSecret,
  readSecret,
};

'use strict';

const assert = require('assert');
const pkg = require('../package.json');
const { appUserModelId, PACKAGED_APP_ID } = require('../electron/app-id');

assert.strictEqual(PACKAGED_APP_ID, 'com.ledgerlocal.app');
assert.strictEqual(appUserModelId(pkg), 'com.ledgerlocal.app');
assert.strictEqual(appUserModelId({ name: 'ledger-local' }), 'com.ledgerlocal.app');
assert.strictEqual(appUserModelId({ build: {} }), 'com.ledgerlocal.app');
assert.strictEqual(appUserModelId(null), 'com.ledgerlocal.app');
assert.strictEqual(appUserModelId({ build: { appId: 'com.example.app' } }), 'com.example.app');

const main = require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'main.js'), 'utf8');
assert.ok(!main.includes('.build.appId'), 'main.js still reads build.appId without a guard');

console.log('proof-app-id ok');

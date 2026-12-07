'use strict';

const assert = require('assert');
const { shouldCheckForUpdates, isNewer } = require('../electron/updates');

const packaged = { isPackaged: true };
assert.strictEqual(shouldCheckForUpdates(packaged, {}), true);
assert.strictEqual(shouldCheckForUpdates(packaged, { PORTABLE_EXECUTABLE_DIR: 'C:\\Versa' }), false);
assert.strictEqual(shouldCheckForUpdates({ isPackaged: false }, {}), false);
assert.strictEqual(shouldCheckForUpdates(null, {}), false);

assert.strictEqual(isNewer('1.0.1', '1.0.0'), true);
assert.strictEqual(isNewer('1.1.0', '1.0.9'), true);
assert.strictEqual(isNewer('1.0.0', '1.0.0'), false);
assert.strictEqual(isNewer('1.0.0', '1.0.1'), false);
assert.strictEqual(isNewer('2.0.0', '1.9.9'), true);

console.log('proof-updates ok');

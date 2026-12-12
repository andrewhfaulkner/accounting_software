'use strict';

const assert = require('assert');
const {
  shouldCheckForUpdates,
  isNewer,
  parseLatestYml,
  portableAssetName,
  describeCheck,
} = require('../electron/updates');

const packaged = { isPackaged: true };
assert.strictEqual(shouldCheckForUpdates(packaged, {}), true);
assert.strictEqual(shouldCheckForUpdates(packaged, { PORTABLE_EXECUTABLE_DIR: 'C:\\Versa' }), true);
assert.strictEqual(shouldCheckForUpdates({ isPackaged: false }, {}), false);
assert.strictEqual(shouldCheckForUpdates(null, {}), false);

const yml = "version: 1.0.2\npath: Versa-1.0.2-portable.exe\nsha512: abc=\nsize: 12\n";
const info = parseLatestYml(yml);
assert.strictEqual(info.version, '1.0.2');
assert.strictEqual(portableAssetName(info), 'Versa-1.0.2-portable.exe');
assert.strictEqual(portableAssetName({ version: '1.0.2', path: 'Versa-1.0.2-Setup.exe' }), 'Versa-1.0.2-portable.exe');
const currentNote = describeCheck({ current: '1.0.2', latest: '1.0.2' });
assert.strictEqual(currentNote.includes('does not include update support'), false);
assert.strictEqual(currentNote, 'Versa 1.0.2 is the newest GitHub release.');
assert.strictEqual(
  describeCheck({ current: '1.0.1', latest: '1.0.2', downloaded: true }),
  'Versa 1.0.2 is downloaded. Restart to replace this portable.'
);

assert.strictEqual(isNewer('1.0.1', '1.0.0'), true);
assert.strictEqual(isNewer('1.1.0', '1.0.9'), true);
assert.strictEqual(isNewer('1.0.0', '1.0.0'), false);
assert.strictEqual(isNewer('1.0.0', '1.0.1'), false);
assert.strictEqual(isNewer('2.0.0', '1.9.9'), true);

console.log('proof-updates ok');

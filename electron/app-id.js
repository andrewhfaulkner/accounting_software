'use strict';

// electron-builder omits the build field from the packaged package.json.
// Reading build.appId there throws before the window opens.
const PACKAGED_APP_ID = 'com.ledgerlocal.app';

function appUserModelId(pkg) {
  const fromBuild = pkg && pkg.build && pkg.build.appId;
  return fromBuild || PACKAGED_APP_ID;
}

module.exports = { appUserModelId, PACKAGED_APP_ID };

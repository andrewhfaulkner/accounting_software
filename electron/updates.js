'use strict';

// Installed Versa checks GitHub Releases for andrewhfaulkner/accounting_software
// and downloads a newer NSIS setup. The other computer does not need git or Node.
// Publish a release that contains the setup exe, its blockmap, and latest.yml.
// A newer commit on main is not installed until that release exists. The release
// has to be readable without a GitHub login; a private repository does not let
// another computer download the update. Portable builds and npm start do not
// replace themselves.

function shouldCheckForUpdates(app, env) {
  const source = env || process.env;
  if (!app || !app.isPackaged) return false;
  if (source.PORTABLE_EXECUTABLE_DIR) return false;
  return true;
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

let eventsBound = false;

function bindUpdater(autoUpdater, dialog, onDialogClosed) {
  if (eventsBound) return;
  eventsBound = true;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', () => {});
  autoUpdater.on('update-downloaded', () => {
    const pending = dialog.showMessageBox({
      type: 'info',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Versa update',
      message: 'A newer Versa was downloaded from GitHub. Restart to install it.',
    });
    Promise.resolve(pending).then((result) => {
      if (onDialogClosed) onDialogClosed();
      if (result && result.response === 0) autoUpdater.quitAndInstall(true, true);
    }).catch(() => {
      if (onDialogClosed) onDialogClosed();
    });
  });
}

function showNote(dialog, onDialogClosed, message) {
  if (!dialog) return Promise.resolve();
  return Promise.resolve(dialog.showMessageBox({
    type: 'info',
    title: 'Versa updates',
    message,
    buttons: ['OK'],
  })).then(() => {
    if (onDialogClosed) onDialogClosed();
  }).catch(() => {
    if (onDialogClosed) onDialogClosed();
  });
}

function startAutoUpdate(deps) {
  const { app, autoUpdater, dialog, manual, onDialogClosed } = deps;
  if (!shouldCheckForUpdates(app)) {
    if (!manual) return Promise.resolve({ enabled: false });
    return showNote(
      dialog,
      onDialogClosed,
      'Automatic updates run from the installed Versa. This copy was not installed from the setup.'
    ).then(() => ({ enabled: false }));
  }

  bindUpdater(autoUpdater, dialog, onDialogClosed);
  let pending;
  try {
    pending = autoUpdater.checkForUpdates();
  } catch (_) {
    pending = Promise.reject(_);
  }
  const checked = pending && typeof pending.then === 'function' ? pending : Promise.resolve(pending);
  return checked.then((result) => {
    const latest = result && result.updateInfo && result.updateInfo.version;
    const current = typeof app.getVersion === 'function' ? app.getVersion() : '';
    if (manual && latest && !isNewer(latest, current)) {
      return showNote(dialog, onDialogClosed, `Versa ${current} is the newest GitHub release.`).then(() => ({
        enabled: true,
        version: latest,
      }));
    }
    if (manual && latest && isNewer(latest, current)) {
      return showNote(dialog, onDialogClosed, `Downloading Versa ${latest}. It installs when you quit, or you can restart when the download finishes.`).then(() => ({
        enabled: true,
        version: latest,
      }));
    }
    return { enabled: true, version: latest || null };
  }).catch(() => {
    if (!manual) return { enabled: true, error: true };
    return showNote(dialog, onDialogClosed, 'Versa could not read GitHub releases. The app will keep running.').then(() => ({
      enabled: true,
      error: true,
    }));
  });
}

module.exports = {
  shouldCheckForUpdates,
  isNewer,
  startAutoUpdate,
};

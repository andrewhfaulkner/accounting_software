/**
 * Launch the real app entry (electron/main.js via local harness),
 * focus CRM note, inject a keydown probe, then use CDP Input for OS-like keys.
 * Also writes whether native key events arrive.
 */
const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const db = require('../electron/db');

const out = path.join(__dirname, 'os-keys-result.json');
const DEBUG_PORT = 9333;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

async function cdp(wsUrl, method, params = {}) {
  const WebSocket = require('ws');
  // Prefer undici/chrome protocol via fetch to /json - use electron's debugger instead
  return null;
}

app.commandLine.appendSwitch('remote-debugging-port', String(DEBUG_PORT));

app
  .whenReady()
  .then(async () => {
    // Explicit Edit menu — classic Electron fix for broken text editing shortcuts
    const menu = Menu.buildFromTemplate([
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'pasteAndMatchStyle' },
          { role: 'delete' },
          { role: 'selectAll' },
        ],
      },
      {
        label: 'View',
        submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }],
      },
    ]);
    Menu.setApplicationMenu(menu);

    await db.initDatabase(path.join(app.getPath('userData'), 'os-keys-test-db'));

    const map = {
      'expenses:list': (_e, f) => db.listExpenses(f || {}),
      'expenses:categories': () => db.getExpenseCategories(),
      'clients:list': (_e, f) => db.listClients(f || {}),
      'clients:get': (_e, id) => db.getClient(id),
      'clients:crm': (_e, id) => db.getClientCrm(id),
      'clients:create': (_e, p) => db.createClient(p),
      'clients:update': (_e, id, p) => db.updateClient(id, p),
      'clients:delete': (_e, id) => db.deleteClient(id),
      'clients:addNote': (_e, id, b) => db.addClientNote(id, b),
      'clients:addFollowup': (_e, id, p) => db.addClientFollowup(id, p),
      'clients:completeFollowup': (_e, id) => db.completeClientFollowup(id),
      'clients:addActivity': (_e, id, p) => db.addClientActivity(id, p),
      'clients:openFollowups': () => db.listOpenFollowups(),
      'invoices:list': (_e, f) => db.listInvoices(f || {}),
      'invoices:get': (_e, id) => db.getInvoice(id),
      'export:excel': async () => ({ canceled: true }),
      'db:path': () => db.getDatabasePath(),
    };
    Object.entries(map).forEach(([ch, fn]) => ipcMain.handle(ch, fn));

    const win = new BrowserWindow({
      width: 1280,
      height: 820,
      show: true,
      webPreferences: {
        preload: path.join(__dirname, '..', 'electron', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
      },
    });

    await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
    await sleep(1200);

    await win.webContents.executeJavaScript(
      `document.querySelector('.tab[data-tab="clients"]').click(); true`,
      true
    );
    await sleep(700);

    const hasItem = await win.webContents.executeJavaScript(
      `!!document.querySelector('.list-item')`,
      true
    );
    if (hasItem) {
      await win.webContents.executeJavaScript(
        `document.querySelector('.list-item').click(); true`,
        true
      );
    } else {
      await win.webContents.executeJavaScript(
        `document.getElementById('btn-new').click(); true`,
        true
      );
      await sleep(400);
      await win.webContents.executeJavaScript(
        `document.getElementById('d-name').value='OSKeyCo'; document.getElementById('detail-save').click(); true`,
        true
      );
    }
    await sleep(1200);

    // Install probe that records real key/input events
    await win.webContents.executeJavaScript(
      `(() => {
        window.__probe = { keys: [], inputs: [], before: [], focus: [] };
        const log = (arr, e) => arr.push({
          type: e.type,
          key: e.key,
          code: e.code,
          target: e.target && (e.target.id || e.target.tagName),
          active: document.activeElement && document.activeElement.id,
          t: Date.now()
        });
        document.addEventListener('keydown', (e) => log(window.__probe.keys, e), true);
        document.addEventListener('beforeinput', (e) => {
          window.__probe.before.push({ data: e.data, inputType: e.inputType, target: e.target && e.target.id });
        }, true);
        document.addEventListener('input', (e) => {
          window.__probe.inputs.push({ value: e.target && e.target.value, target: e.target && e.target.id });
        }, true);
        document.addEventListener('focusin', (e) => {
          window.__probe.focus.push({ id: e.target && e.target.id });
        }, true);
        return true;
      })()`,
      true
    );

    win.focus();
    win.webContents.focus();
    await win.webContents.executeJavaScript(
      `(() => { const el = document.getElementById('crm-note-body'); el.value=''; el.focus(); return document.activeElement.id; })()`,
      true
    );
    await sleep(200);

    // Method A: debugger Protocol Input
    try {
      win.webContents.debugger.attach('1.3');
    } catch (_) {}
    const sendKey = async (text) => {
      for (const char of text) {
        await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type: 'keyDown',
          text: char,
          unmodifiedText: char,
          key: char,
          windowsVirtualKeyCode: char.toUpperCase().charCodeAt(0),
          nativeVirtualKeyCode: char.toUpperCase().charCodeAt(0),
        });
        await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type: 'char',
          text: char,
          unmodifiedText: char,
          key: char,
        });
        await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: char,
          windowsVirtualKeyCode: char.toUpperCase().charCodeAt(0),
          nativeVirtualKeyCode: char.toUpperCase().charCodeAt(0),
        });
        await sleep(25);
      }
    };

    await sendKey('CdpNote1');
    await sleep(400);

    const afterCdp = await win.webContents.executeJavaScript(
      `({
        value: (document.getElementById('crm-note-body')||{}).value,
        active: document.activeElement && document.activeElement.id,
        probe: window.__probe
      })`,
      true
    );

    // Method B: click coordinates then sendInputEvent
    const rect = await win.webContents.executeJavaScript(
      `(() => { const r = document.getElementById('crm-note-body').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`,
      true
    );
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(rect.x), y: Math.round(rect.y), button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(rect.x), y: Math.round(rect.y), button: 'left', clickCount: 1 });
    await sleep(150);
    await win.webContents.executeJavaScript(`document.getElementById('crm-note-body').value=''`, true);
    for (const ch of 'MouseType2') {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch });
      win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch });
      await sleep(20);
    }
    await sleep(300);

    const afterMouse = await win.webContents.executeJavaScript(
      `({
        value: (document.getElementById('crm-note-body')||{}).value,
        active: document.activeElement && document.activeElement.id,
        probe: window.__probe
      })`,
      true
    );

    // Persist via UI
    await win.webContents.executeJavaScript(
      `document.getElementById('crm-note-body').value='StickyProofOK'; document.getElementById('crm-note-save').click(); true`,
      true
    );
    await sleep(900);
    const saved = await win.webContents.executeJavaScript(
      `(document.getElementById('crm-notes-list')||{}).innerText || ''`,
      true
    );

    // Check if before-input-event is being swallowed at Electron level
    let beforeInputSaw = [];
    win.webContents.on('before-input-event', (event, input) => {
      beforeInputSaw.push({ type: input.type, key: input.key, code: input.code });
    });
    await win.webContents.executeJavaScript(`document.getElementById('d-contact').focus(); document.getElementById('d-contact').value=''; true`, true);
    for (const ch of 'ab') {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch });
      win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch });
      await sleep(20);
    }
    await sleep(200);
    const contactVal = await win.webContents.executeJavaScript(
      `(document.getElementById('d-contact')||{}).value || ''`,
      true
    );

    const payload = {
      afterCdp,
      afterMouse,
      saved,
      contactVal,
      beforeInputSaw,
      stickyOk: String(saved).includes('StickyProofOK'),
      cdpOk: afterCdp.value === 'CdpNote1',
      mouseOk: afterMouse.value === 'MouseType2',
      contactOk: contactVal === 'ab',
    };
    fs.writeFileSync(out, JSON.stringify(payload, null, 2));
    console.log(JSON.stringify(payload, null, 2));
    try {
      win.webContents.debugger.detach();
    } catch (_) {}
    app.quit();
  })
  .catch((err) => {
    fs.writeFileSync(out, JSON.stringify({ error: String(err.stack || err) }, null, 2));
    console.error(err);
    app.exit(1);
  });

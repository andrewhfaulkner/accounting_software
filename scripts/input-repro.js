const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const db = require('../electron/db');

const outFile = path.join(__dirname, 'input-repro-result.json');
const result = { steps: [] };

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logStep(name, data) {
  result.steps.push({ name, data, at: Date.now() });
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
  console.log(name, typeof data === 'string' ? data : JSON.stringify(data));
}

async function typeText(win, text) {
  for (const ch of text) {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch });
    win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch });
    await sleep(15);
  }
}

async function main() {
  await db.initDatabase(path.join(app.getPath('userData'), 'input-repro-db'));

  const handlers = {
    'expenses:list': (_e, f) => db.listExpenses(f || {}),
    'expenses:categories': () => db.getExpenseCategories(),
    'clients:list': (_e, f) => db.listClients(f || {}),
    'clients:get': (_e, id) => db.getClient(id),
    'clients:crm': (_e, id) => db.getClientCrm(id),
    'clients:create': (_e, payload) => db.createClient(payload),
    'clients:update': (_e, id, payload) => db.updateClient(id, payload),
    'clients:delete': (_e, id) => db.deleteClient(id),
    'clients:addNote': (_e, id, body) => db.addClientNote(id, body),
    'clients:addFollowup': (_e, id, payload) => db.addClientFollowup(id, payload),
    'clients:completeFollowup': (_e, id) => db.completeClientFollowup(id),
    'clients:addActivity': (_e, id, payload) => db.addClientActivity(id, payload),
    'clients:openFollowups': () => db.listOpenFollowups(),
    'invoices:list': (_e, f) => db.listInvoices(f || {}),
    'invoices:get': (_e, id) => db.getInvoice(id),
    'export:excel': async () => ({ canceled: true }),
    'db:path': () => db.getDatabasePath(),
  };
  Object.entries(handlers).forEach(([channel, fn]) => ipcMain.handle(channel, fn));

  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'electron', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.webContents.on('console-message', (_e, level, message) => {
    console.log(`[renderer:${level}] ${message}`);
  });

  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  await sleep(1500);
  logStep('loaded', true);

  await win.webContents.executeJavaScript(`
    window.__keys = [];
    window.__beforeInput = [];
    document.addEventListener('keydown', (e) => {
      window.__keys.push({ key: e.key, code: e.code, target: e.target && (e.target.id || e.target.tagName), prevented: e.defaultPrevented });
    }, true);
    document.addEventListener('beforeinput', (e) => {
      window.__beforeInput.push({ inputType: e.inputType, data: e.data, target: e.target && (e.target.id || e.target.tagName), prevented: e.defaultPrevented });
    }, true);
    true;
  `);

  await win.webContents.executeJavaScript(`document.querySelector('.tab[data-tab="clients"]').click(); true;`);
  await sleep(700);
  await win.webContents.executeJavaScript(`document.getElementById('btn-new').click(); true;`);
  await sleep(700);

  const hasName = await win.webContents.executeJavaScript(`!!document.getElementById('d-name')`);
  logStep('hasName', hasName);

  await win.webContents.executeJavaScript(`
    const el = document.getElementById('d-name');
    el.focus();
    el.select();
    el.value = '';
    true;
  `);
  await typeText(win, 'TypeTestCo');
  await sleep(250);
  const typedName = await win.webContents.executeJavaScript(`document.getElementById('d-name').value`);
  logStep('typedName', typedName);

  // Save using direct DOM fill + click to avoid alert deadlocks
  await win.webContents.executeJavaScript(`
    document.getElementById('d-name').value = 'TypeTestCo';
    document.getElementById('d-contact').value = 'test@example.com';
    document.getElementById('d-address').value = '1 Test St';
    document.getElementById('d-pipeline').value = 'lead';
    document.getElementById('d-notes').value = 'profile';
    true;
  `);
  await win.webContents.executeJavaScript(`document.getElementById('detail-save').click(); true;`);
  await sleep(1500);

  const hasNote = await win.webContents.executeJavaScript(`!!document.getElementById('crm-note-body')`);
  logStep('hasNote', hasNote);

  if (hasNote) {
    await win.webContents.executeJavaScript(`
      const el = document.getElementById('crm-note-body');
      el.focus();
      el.value = '';
      true;
    `);
    await typeText(win, 'StickyNoteOK');
    await sleep(250);
    const noteTyped = await win.webContents.executeJavaScript(`document.getElementById('crm-note-body').value`);
    logStep('noteTyped', noteTyped);

    await win.webContents.executeJavaScript(`
      const el = document.getElementById('crm-followup-title');
      el.focus();
      el.value = '';
      true;
    `);
    await win.webContents.insertText('StickyFollowOK');
    await sleep(200);
    const followTyped = await win.webContents.executeJavaScript(`document.getElementById('crm-followup-title').value`);
    logStep('followTyped', followTyped);

    await win.webContents.executeJavaScript(`
      const el = document.getElementById('crm-activity-summary');
      el.focus();
      el.value = '';
      true;
    `);
    await typeText(win, 'StickyActOK');
    await sleep(250);
    const actTyped = await win.webContents.executeJavaScript(`document.getElementById('crm-activity-summary').value`);
    logStep('actTyped', actTyped);
  }

  const keys = await win.webContents.executeJavaScript(`window.__keys.slice(-50)`);
  const beforeInput = await win.webContents.executeJavaScript(`window.__beforeInput.slice(-50)`);
  const hitTest = await win.webContents.executeJavaScript(`
    const el = document.getElementById('crm-note-body') || document.getElementById('d-name');
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
    ({
      id: el.id,
      pointerEvents: cs.pointerEvents,
      userSelect: cs.userSelect,
      readOnly: el.readOnly,
      disabled: el.disabled,
      top: top && { id: top.id, tag: top.tagName, className: top.className }
    });
  `);

  result.summary = {
    typedName,
    hasNote,
    noteTyped: result.steps.find((s) => s.name === 'noteTyped')?.data,
    followTyped: result.steps.find((s) => s.name === 'followTyped')?.data,
    actTyped: result.steps.find((s) => s.name === 'actTyped')?.data,
    keys,
    beforeInput,
    hitTest,
  };
  result.ok =
    typedName === 'TypeTestCo' &&
    result.summary.noteTyped === 'StickyNoteOK' &&
    result.summary.followTyped === 'StickyFollowOK' &&
    result.summary.actTyped === 'StickyActOK';

  fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
  console.log('SUMMARY', JSON.stringify(result.summary, null, 2));
  console.log('OK', result.ok);
  app.quit();
}

app.whenReady().then(main).catch((error) => {
  result.error = String(error.stack || error);
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
  console.error(error);
  app.exit(1);
});

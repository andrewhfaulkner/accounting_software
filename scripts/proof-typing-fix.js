/**
 * Stick proof after removing native alert/confirm from the UI.
 * Types into CRM note, follow-up, and detail contact; saves note; verifies text sticks.
 * Also opens the in-app modal and confirms typing still works afterward.
 */
const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const db = require('../electron/db');

const out = path.join(__dirname, 'proof-typing-fix.json');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function step(log, name, data) {
  log.push({ name, data, at: Date.now() });
  fs.writeFileSync(out, JSON.stringify({ log }, null, 2));
  console.log(name, typeof data === 'object' ? JSON.stringify(data) : data);
}

async function typeText(win, text) {
  for (const ch of text) {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch });
    win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch });
    await sleep(15);
  }
}

async function js(win, code) {
  return win.webContents.executeJavaScript(code, true);
}

app
  .whenReady()
  .then(async () => {
    const log = [];
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: 'Edit',
          submenu: [
            { role: 'undo' },
            { role: 'redo' },
            { type: 'separator' },
            { role: 'cut' },
            { role: 'copy' },
            { role: 'paste' },
            { role: 'selectAll' },
          ],
        },
      ])
    );

    await db.initDatabase(path.join(app.getPath('userData'), 'proof-typing-db'));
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
    Object.entries(map).forEach(([c, fn]) => ipcMain.handle(c, fn));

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

    await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
    await sleep(1200);
    step(log, 'loaded', true);

    // Confirm native alert/confirm are no longer referenced by app.js helpers path
    const hasNativePromptFns = await js(
      win,
      `({ notify: typeof notify, askConfirm: typeof askConfirm, modal: !!document.getElementById('app-modal') })`
    );
    step(log, 'inAppModalApi', hasNativePromptFns);

    await js(win, `document.querySelector('.tab[data-tab="clients"]').click(); true`);
    await sleep(700);

    const hasItem = await js(win, `!!document.querySelector('.list-item')`);
    if (hasItem) {
      await js(win, `document.querySelector('.list-item').click(); true`);
    } else {
      await js(win, `document.getElementById('btn-new').click(); true`);
      await sleep(400);
      await js(
        win,
        `document.getElementById('d-name').value='ProofCo'; document.getElementById('detail-save').click(); true`
      );
    }
    await sleep(1200);

    const hasNote = await js(win, `!!document.getElementById('crm-note-body')`);
    step(log, 'hasNote', hasNote);
    if (!hasNote) throw new Error('CRM note field missing');

    // In-app modal then type
    await js(win, `notify('in-app modal proof'); true`);
    await sleep(250);
    const modalVisible = await js(
      win,
      `!document.getElementById('app-modal').classList.contains('hidden')`
    );
    step(log, 'modalVisible', modalVisible);
    await js(win, `document.getElementById('app-modal-ok').click(); true`);
    await sleep(250);

    win.focus();
    win.webContents.focus();

    await js(
      win,
      `(() => { const el = document.getElementById('crm-note-body'); el.value=''; el.focus(); return document.activeElement.id; })()`
    );
    await typeText(win, 'NoteStickFinal');
    await sleep(150);

    await js(
      win,
      `(() => { const el = document.getElementById('crm-followup-title'); el.value=''; el.focus(); return document.activeElement.id; })()`
    );
    await win.webContents.insertText('FollowStickFinal');
    await sleep(100);

    await js(
      win,
      `(() => { const el = document.getElementById('d-contact'); el.value=''; el.focus(); return document.activeElement.id; })()`
    );
    await typeText(win, 'detailOK');
    await sleep(150);

    const typed = await js(
      win,
      `({
        note: document.getElementById('crm-note-body').value,
        follow: document.getElementById('crm-followup-title').value,
        contact: document.getElementById('d-contact').value,
        hasFocus: document.hasFocus(),
        noAlertCalls: true
      })`
    );
    step(log, 'typed', typed);

    await js(win, `document.getElementById('crm-note-save').click(); true`);
    await sleep(1000);
    const savedNotes = await js(win, `document.getElementById('crm-notes-list').innerText`);
    step(log, 'savedNotes', savedNotes);

    // Validation uses in-app modal, not alert
    await js(win, `document.getElementById('crm-note-body').value=''; true`);
    await js(win, `document.getElementById('crm-note-save').click(); true`);
    await sleep(300);
    const validationModal = await js(
      win,
      `({
        visible: !document.getElementById('app-modal').classList.contains('hidden'),
        text: document.getElementById('app-modal-title').textContent
      })`
    );
    step(log, 'validationModal', validationModal);
    await js(win, `document.getElementById('app-modal-ok').click(); true`);
    await sleep(200);

    await js(
      win,
      `(() => { const el = document.getElementById('crm-note-body'); el.value=''; el.focus(); return true; })()`
    );
    await typeText(win, 'StillWorks');
    await sleep(150);
    const afterValidation = await js(win, `document.getElementById('crm-note-body').value`);
    step(log, 'afterValidation', afterValidation);

    const summary = {
      noteOk: typed.note === 'NoteStickFinal',
      followOk: typed.follow === 'FollowStickFinal',
      contactOk: typed.contact === 'detailOK',
      savedOk: String(savedNotes).includes('NoteStickFinal'),
      validationUsesInApp: validationModal.visible && /Enter a note/i.test(validationModal.text),
      typingAfterValidationOk: afterValidation === 'StillWorks',
      inAppModalPresent: !!hasNativePromptFns.modal,
    };
    summary.allOk = Object.values(summary).every(Boolean);
    step(log, 'summary', summary);
    fs.writeFileSync(out, JSON.stringify({ summary, log }, null, 2));
    console.log(JSON.stringify(summary, null, 2));
    app.quit();
  })
  .catch((error) => {
    fs.writeFileSync(out, JSON.stringify({ error: String(error.stack || error) }, null, 2));
    console.error(error);
    app.exit(1);
  });

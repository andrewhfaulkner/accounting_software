const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const db = require('../electron/db');

const out = path.join(__dirname, 'crm-type-test-result.json');
const log = [];

function write() {
  fs.writeFileSync(out, JSON.stringify({ log, at: Date.now() }, null, 2));
}

function step(name, data) {
  log.push({ name, data });
  write();
  console.log(name, typeof data === 'object' ? JSON.stringify(data) : data);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function typeText(win, text) {
  for (const ch of text) {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch });
    win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch });
    await sleep(20);
  }
}

async function evals(win, code) {
  try {
    return { ok: true, value: await win.webContents.executeJavaScript(code, true) };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

process.on('uncaughtException', (error) => {
  step('uncaught', String(error.stack || error));
  app.exit(1);
});

app
  .whenReady()
  .then(async () => {
    step('ready', true);
    await db.initDatabase(path.join(app.getPath('userData'), 'crm-type-test-db'));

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
    Object.entries(map).forEach(([channel, fn]) => ipcMain.handle(channel, fn));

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
      step('renderer-console', { level, message });
    });
    win.webContents.on('did-fail-load', (_e, code, desc) => step('fail-load', { code, desc }));
    win.webContents.on('render-process-gone', (_e, details) => step('renderer-gone', details));

    await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
    await sleep(1500);
    step('loaded', true);

    await evals(win, 'document.querySelector(\'.tab[data-tab="clients"]\').click(); true');
    await sleep(800);

    let hasNote = await evals(win, '!!document.getElementById("crm-note-body")');
    step('hasNote1', hasNote);

    if (!hasNote.value) {
      const hasItem = await evals(win, '!!document.querySelector(".list-item")');
      step('hasItem', hasItem);
      if (hasItem.value) {
        await evals(win, 'document.querySelector(".list-item").click(); true');
        await sleep(1200);
      } else {
        await evals(win, 'document.getElementById("btn-new").click(); true');
        await sleep(500);
        await evals(
          win,
          'document.getElementById("d-name").value="CoForNote"; document.getElementById("detail-save").click(); true'
        );
        await sleep(1500);
      }
      hasNote = await evals(win, '!!document.getElementById("crm-note-body")');
      step('hasNote2', hasNote);
    }

    // Diagnose field state before typing
    const fieldState = await evals(
      win,
      `(() => {
        const el = document.getElementById('crm-note-body');
        if (!el) return { missing: true };
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
        return {
          tag: el.tagName,
          type: el.type,
          disabled: el.disabled,
          readOnly: el.readOnly,
          tabIndex: el.tabIndex,
          contentEditable: el.isContentEditable,
          userSelect: cs.userSelect,
          pointerEvents: cs.pointerEvents,
          display: cs.display,
          visibility: cs.visibility,
          opacity: cs.opacity,
          zIndex: cs.zIndex,
          rect: { x: r.x, y: r.y, w: r.width, h: r.height },
          topElement: top ? { tag: top.tagName, id: top.id, className: top.className } : null,
          parentDisabled: !!(el.closest('fieldset') && el.closest('fieldset').disabled),
        };
      })()`
    );
    step('fieldState', fieldState);

    win.focus();
    win.webContents.focus();
    await sleep(200);

    const focusNote = await evals(
      win,
      `(() => {
        const el = document.getElementById('crm-note-body');
        el.scrollIntoView();
        el.focus();
        el.value = '';
        el.dispatchEvent(new Event('focus', { bubbles: true }));
        return {
          activeId: document.activeElement && document.activeElement.id,
          activeTag: document.activeElement && document.activeElement.tagName,
        };
      })()`
    );
    step('focusNote', focusNote);

    try {
      await typeText(win, 'NoteStick99');
      step('typedViaKeys', true);
    } catch (error) {
      step('typeError', String(error));
    }
    await sleep(400);

    let noteVal = await evals(win, '(document.getElementById("crm-note-body")||{}).value || null');
    step('noteAfterKeys', noteVal);

    // Fallback: insertText
    await evals(
      win,
      `(() => {
        const el = document.getElementById('crm-note-body');
        el.focus();
        el.value = '';
        return true;
      })()`
    );
    try {
      await win.webContents.insertText('NoteStick99');
      step('insertTextDone', true);
    } catch (error) {
      step('insertTextError', String(error));
    }
    await sleep(300);
    noteVal = await evals(win, '(document.getElementById("crm-note-body")||{}).value || null');
    step('noteAfterInsert', noteVal);

    // Follow-up via insertText
    await evals(
      win,
      `(() => {
        const el = document.getElementById('crm-followup-title');
        el.focus();
        el.value = '';
        return document.activeElement.id;
      })()`
    );
    await win.webContents.insertText('FollowStick99');
    await sleep(200);
    const followVal = await evals(win, '(document.getElementById("crm-followup-title")||{}).value || null');
    step('followVal', followVal);

    // Detail contact via keys
    await evals(
      win,
      `(() => {
        const el = document.getElementById('d-contact');
        el.focus();
        el.value = '';
        return document.activeElement.id;
      })()`
    );
    await typeText(win, 'contactOK');
    await sleep(300);
    const contactVal = await evals(win, '(document.getElementById("d-contact")||{}).value || null');
    step('contactVal', contactVal);

    // Persist note through UI
    await evals(win, 'document.getElementById("crm-note-body").value = "NoteStick99"; true');
    await evals(win, 'document.getElementById("crm-note-save").click(); true');
    await sleep(1000);
    const savedNotes = await evals(win, '(document.getElementById("crm-notes-list")||{}).innerText || ""');
    step('savedNotes', savedNotes);

    const summary = {
      noteAfterKeys: noteVal && log.find((x) => x.name === 'noteAfterKeys')?.data?.value,
      noteAfterInsert: log.find((x) => x.name === 'noteAfterInsert')?.data?.value,
      followVal: followVal.value,
      contactVal: contactVal.value,
      savedNotes: savedNotes.value,
      fieldState: fieldState.value,
    };
    step('summary', summary);
    app.quit();
  })
  .catch((error) => {
    step('fatal', String(error.stack || error));
    app.exit(1);
  });

const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
const db = require("./electron/db");
const out = path.join(__dirname, "scripts", "input-repro-result.json");
function sleep(ms){return new Promise(r=>setTimeout(r,ms))}
async function typeText(win, text){
  for (const ch of text) {
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: ch });
    win.webContents.sendInputEvent({ type: "char", keyCode: ch });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode: ch });
    await sleep(15);
  }
}
app.whenReady().then(async () => {
  await db.initDatabase(path.join(app.getPath("userData"), "input-repro-db2"));
  for (const [c,f] of Object.entries({
    "expenses:list":(_e,f)=>db.listExpenses(f||{}),
    "expenses:categories":()=>db.getExpenseCategories(),
    "clients:list":(_e,f)=>db.listClients(f||{}),
    "clients:get":(_e,id)=>db.getClient(id),
    "clients:crm":(_e,id)=>db.getClientCrm(id),
    "clients:create":(_e,p)=>db.createClient(p),
    "clients:update":(_e,id,p)=>db.updateClient(id,p),
    "clients:delete":(_e,id)=>db.deleteClient(id),
    "clients:addNote":(_e,id,b)=>db.addClientNote(id,b),
    "clients:addFollowup":(_e,id,p)=>db.addClientFollowup(id,p),
    "clients:completeFollowup":(_e,id)=>db.completeClientFollowup(id),
    "clients:addActivity":(_e,id,p)=>db.addClientActivity(id,p),
    "clients:openFollowups":()=>db.listOpenFollowups(),
    "invoices:list":(_e,f)=>db.listInvoices(f||{}),
    "invoices:get":(_e,id)=>db.getInvoice(id),
    "export:excel":async()=>({canceled:true}),
    "db:path":()=>db.getDatabasePath(),
  })) ipcMain.handle(c,f);

  const win = new BrowserWindow({
    width: 1280, height: 820, show: true,
    webPreferences: {
      preload: path.join(__dirname, "electron", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    }
  });
  win.webContents.on("console-message", (_e,l,m)=>console.log("R", m));
  await win.loadFile(path.join(__dirname, "src", "index.html"));
  await sleep(1500);
  const evals = async (code) => {
    try { return { ok:true, value: await win.webContents.executeJavaScript(code, true) }; }
    catch (e) { return { ok:false, error: String(e) }; }
  };

  await evals("document.querySelector('.tab[data-tab=\"clients\"]').click(); true");
  await sleep(600);
  // select first client if exists else create
  let r = await evals("document.querySelector('.list-item') ? (document.querySelector('.list-item').click(), 'clicked') : 'none'");
  console.log("select", r);
  await sleep(1000);
  r = await evals("!!document.getElementById('crm-note-body')");
  console.log("hasNoteAfterSelect", r);
  if (!r.value) {
    await evals("document.getElementById('btn-new').click(); true");
    await sleep(600);
    await evals("document.getElementById('d-name').value='CoForNote'; document.getElementById('detail-save').click(); true");
    await sleep(1500);
    r = await evals("!!document.getElementById('crm-note-body')");
    console.log("hasNoteAfterCreate", r);
  }

  r = await evals(`(() => { const el=document.getElementById('crm-note-body'); if(!el) return {err:'missing'}; try { el.focus(); el.value=''; return {active:document.activeElement.id, canFocus:true}; } catch(e){ return {err:String(e)}; } })()`);
  console.log("focusNote", r);
  win.focus();
  await sleep(200);
  await typeText(win, "NoteStick99");
  await sleep(300);
  const noteVal = await evals("document.getElementById('crm-note-body') ? document.getElementById('crm-note-body').value : null");
  console.log("noteVal", noteVal);

  await evals(`(() => { const el=document.getElementById('crm-followup-title'); el.focus(); el.value=''; return el.id; })()`);
  await win.webContents.insertText("FollowStick99");
  const followVal = await evals("document.getElementById('crm-followup-title').value");
  console.log("followVal", followVal);

  await evals(`(() => { const el=document.getElementById('d-contact'); el.focus(); el.value=''; return el.id; })()`);
  await typeText(win, "contactOK");
  const contactVal = await evals("document.getElementById('d-contact').value");
  console.log("contactVal", contactVal);

  const payload = {
    noteVal: noteVal.value,
    followVal: followVal.value,
    contactVal: contactVal.value,
    noteOk: noteVal.value === "NoteStick99",
    followOk: followVal.value === "FollowStick99",
    contactOk: contactVal.value === "contactOK",
  };
  fs.writeFileSync(out, JSON.stringify(payload, null, 2));
  console.log(JSON.stringify(payload, null, 2));
  app.quit();
}).catch((e)=>{ console.error(e); app.exit(1); });

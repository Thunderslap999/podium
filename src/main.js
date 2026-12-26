'use strict';
const { app, BrowserWindow, ipcMain, dialog, screen, Menu, shell, session, systemPreferences, webContents } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { Recorder } = require('./recorder');

const isMac = process.platform === 'darwin';
const TEST_DIR = process.env.PODIUM_TEST || '';
const DECK_PRELOAD = path.join(__dirname, 'deck-preload.js');
const UI_PRELOAD = path.join(__dirname, 'ui-preload.js');
const UI = f => path.join(__dirname, '..', 'ui', f);
const LIVE = ['audience', 'current', 'offscreen'];
const RES = { 720: [1280, 720], 1080: [1920, 1080], 1440: [2560, 1440], 2160: [3840, 2160] };

/* ------------------------------------------------------------------ settings */
const DEFAULTS = {
  recent: [],
  audienceDisplay: 'auto',
  presenterOnSingle: false,
  countdownMin: 3,
  timerMode: 'elapsed',
  resolution: '1080',
  fps: 30,
  micId: 'default',
  saveDir: '',
  autoAdvance: 0,
  loop: false,
  hideDeckControls: true,
  hideSelectors: '#hint, #navbtns, #notes, #cam, .reveal .controls',
  aspect: '16:9',
  notesSize: 30,
  layout: { next: true, notes: true, clock: true, timer: true }
};
let settings = { ...DEFAULTS };
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  try {
    const s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    settings = { ...DEFAULTS, ...s, layout: { ...DEFAULTS.layout, ...(s.layout || {}) } };
  } catch (e) { settings = { ...DEFAULTS }; }
  settings.recent = (settings.recent || []).filter(p => { try { return fs.existsSync(p); } catch (e) { return false; } });
}
function saveSettings() {
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch (e) {}
}
const aspectNum = () => ({ '16:9': 16 / 9, '16:10': 16 / 10, '4:3': 4 / 3, fill: 0 }[settings.aspect] ?? 16 / 9);
const saveDir = () => settings.saveDir || path.join(app.getPath('videos'), 'Podium');

/* ------------------------------------------------------------------ state */
const S = {
  deck: null, mode: null,
  index: 0, target: 0, count: 0, title: '', titles: [], deckNotes: [], deckMode: '',
  sidecar: {},
  roles: new Map(), states: new Map(),
  home: null, audience: null, presenter: null, offscreen: null,
  rec: null, auto: null, blank: null, waiters: [], ending: false
};

function isDeckUrl(u) {
  if (!S.deck || !u) return false;
  const norm = x => { let s = String(x).split('#')[0]; try { s = decodeURI(s); } catch (e) {} return process.platform === 'darwin' ? s : s.toLowerCase(); };
  return norm(u) === norm(S.deck.url);
}
const alive = id => { const wc = webContents.fromId(id); return wc && !wc.isDestroyed() ? wc : null; };
const idsOf = (...roles) => [...S.roles].filter(([id, r]) => roles.includes(r) && alive(id)).map(([id]) => id);
const sendCmd = (ids, cmd) => ids.forEach(id => { const wc = alive(id); if (wc) wc.send('deck:cmd', cmd); });
const sendOverlay = o => idsOf(...LIVE).forEach(id => alive(id).send('deck:overlay', o));
function leader() {
  for (const r of ['audience', 'current', 'offscreen', 'home-preview']) {
    const id = idsOf(r).find(i => S.states.has(i));
    if (id) return id;
  }
  return null;
}
const uiWindows = () => [S.home, S.presenter].filter(w => w && !w.isDestroyed());
function emit(ch, payload) { uiWindows().forEach(w => w.webContents.send(ch, payload)); }

function mergedNotes() {
  const n = Math.max(S.count, S.deckNotes.length);
  const out = [];
  for (let i = 0; i < n; i++) {
    if (S.sidecar[i] != null) out.push({ kind: 'text', v: S.sidecar[i], edited: true });
    else out.push({ kind: 'html', v: S.deckNotes[i] || '' });
  }
  return out;
}
function previewAspect() {
  if (S.mode === 'record') { const [w, h] = RES[settings.resolution] || RES[1080]; return w / h; }
  if (S.audience && !S.audience.isDestroyed()) { const b = S.audience.getContentBounds(); if (b.width && b.height) return b.width / b.height; }
  return aspectNum() || 16 / 9;
}
function state() {
  return {
    deck: S.deck, mode: S.mode, index: S.index, count: S.count, title: S.title, titles: S.titles,
    notes: mergedNotes(), deckMode: S.deckMode, aspect: previewAspect(), contentAspect: aspectNum(),
    settings, displays: screen.getAllDisplays().length, blank: S.blank,
    presenterVisible: !!(S.presenter && !S.presenter.isDestroyed() && S.presenter.isVisible()),
    test: !!TEST_DIR, platform: process.platform, saveDir: saveDir()
  };
}
let bTimer = null;
function broadcast() { clearTimeout(bTimer); bTimer = setTimeout(() => emit('state', state()), 16); }

/* ------------------------------------------------------------------ deck surfaces */
function deckConfig(role) {
  return {
    role,
    lockInput: true,
    forwardInput: role === 'audience',
    cursorHide: role === 'audience',
    aspect: aspectNum(),
    hide: settings.hideDeckControls ? settings.hideSelectors : ''
  };
}
function register(wc, role) {
  const id = wc.id;
  const known = S.roles.has(id);
  S.roles.set(id, role);
  S.states.delete(id);
  if (!known) {
    wc.once('destroyed', () => { S.roles.delete(id); S.states.delete(id); });
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e, url) => { if (!isDeckUrl(url)) e.preventDefault(); });
    wc.on('did-start-navigation', (e) => { if (e.isMainFrame && !e.isSameDocument) S.states.delete(id); });
  }
  wc.send('deck:config', deckConfig(role));
}
function reconfigureAll() { [...S.roles].forEach(([id, role]) => { const wc = alive(id); if (wc) wc.send('deck:config', deckConfig(role)); }); }

ipcMain.on('deck:hello', e => {
  const role = S.roles.get(e.sender.id);
  if (role) e.sender.send('deck:config', deckConfig(role));
});

ipcMain.on('deck:state', (e, st) => {
  const id = e.sender.id, role = S.roles.get(id);
  if (process.env.PODIUM_DEBUG) console.log('[state]', role, st.vw + 'x' + st.vh + '@' + st.dpr, st.mode, st.index + '/' + st.count, String((st.notes && st.notes[0]) || '').slice(0, 50));
  if (!role || !st) return;
  const first = !S.states.has(id);
  S.states.set(id, st);
  if (first) {
    if ((LIVE.includes(role) || role === 'home-preview') && st.index !== S.target && st.count) e.sender.send('deck:cmd', { type: 'go', index: S.target });
    if (role === 'next' && st.count) e.sender.send('deck:cmd', { type: 'go', index: Math.min(S.index + 1, st.count - 1) });
  }
  if (id === leader()) {
    const changed = st.index !== S.index || st.count !== S.count;
    S.index = Math.max(0, st.index); S.count = st.count; S.title = st.title || ''; S.deckMode = st.mode;
    if (st.titles) S.titles = st.titles;
    if (st.notes) S.deckNotes = st.notes;
    if (changed) onIndexChanged();
    broadcast();
  }
  S.waiters = S.waiters.filter(w => !w(id, role, st));
});

ipcMain.on('deck:userkey', (e, k) => {
  if (S.presenter && !S.presenter.isDestroyed()) S.presenter.webContents.send('key', k);
});

function onIndexChanged() {
  const nextIdx = Math.min(S.index + 1, Math.max(0, S.count - 1));
  sendCmd(idsOf('next'), { type: 'go', index: nextIdx });
  if (S.blank) setBlank(null);
  scheduleAuto();
}
function setBlank(color) { S.blank = color || null; sendOverlay({ type: 'blank', color: S.blank }); broadcast(); }
function scheduleAuto() {
  clearTimeout(S.auto);
  if (S.mode !== 'play' || !(settings.autoAdvance > 0)) return;
  S.auto = setTimeout(() => doNext(), settings.autoAdvance * 1000);
}
function doNext() {
  if (S.blank) return setBlank(null);
  if (S.count && S.index >= S.count - 1) { if (settings.loop && S.mode) doGo(0); return; }
  sendCmd(idsOf(...LIVE), { type: 'next' });
}
function doPrev() { if (S.blank) return setBlank(null); sendCmd(idsOf(...LIVE), { type: 'prev' }); }
function doGo(n) {
  if (S.blank) setBlank(null);
  n = Math.max(0, S.count ? Math.min(S.count - 1, n) : n);
  S.target = n;
  sendCmd(idsOf(...LIVE), { type: 'go', index: n });
}
function waitFor(pred, ms) {
  return new Promise(resolve => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; resolve(false); } }, ms);
    S.waiters.push((id, role, st) => { if (done) return true; if (pred(id, role, st)) { done = true; clearTimeout(t); resolve(true); return true; } return false; });
  });
}

/* ------------------------------------------------------------------ windows */
const uiPrefs = () => ({ preload: UI_PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true, backgroundThrottling: false });

function ensureHome() {
  if (quitting) return S.home;
  if (S.home && !S.home.isDestroyed()) { if (!S.mode) { S.home.show(); S.home.focus(); } return S.home; }
  S.home = new BrowserWindow({
    width: 1280, height: 820, minWidth: 980, minHeight: 640, show: false,
    title: 'Podium', backgroundColor: '#0f1113',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 20 },
    vibrancy: isMac ? 'sidebar' : undefined,
    autoHideMenuBar: true,
    webPreferences: uiPrefs()
  });
  S.home.loadFile(UI('home.html'));
  S.home.once('ready-to-show', () => { if (!S.mode) S.home.show(); });
  S.home.on('closed', () => { S.home = null; if (!S.mode && !isMac) app.quit(); });
  return S.home;
}

function deckWindow(role, display) {
  const b = display.bounds;
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    show: false, frame: false, fullscreen: true, backgroundColor: '#000000', autoHideMenuBar: true,
    title: S.deck.name,
    webPreferences: { preload: DECK_PRELOAD, partition: 'deck', contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  register(win.webContents, role);
  win.loadURL(S.deck.url);
  return win;
}

function presenterWindow(display, { hidden } = {}) {
  const b = display.bounds;
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    show: false, fullscreen: true, backgroundColor: '#0b0d0f', autoHideMenuBar: true,
    title: 'Podium — Presenter',
    webPreferences: uiPrefs()
  });
  win.loadFile(UI('presenter.html'));
  win.once('ready-to-show', () => { if (!hidden) { win.show(); win.focus(); } });
  win.on('closed', () => { if (S.presenter === win) { S.presenter = null; if (S.mode && !S.ending && !quitting) endShow(); } });
  win.on('show', broadcast); win.on('hide', broadcast);
  return win;
}

function pickDisplays() {
  const all = screen.getAllDisplays(), primary = screen.getPrimaryDisplay();
  let aud = settings.audienceDisplay !== 'auto' && all.find(d => String(d.id) === String(settings.audienceDisplay));
  if (!aud) aud = all.find(d => d.id !== primary.id) || primary;
  const pres = all.find(d => d.id !== aud.id) || primary;
  return { aud, pres, single: aud.id === pres.id };
}

function startShow(mode) {
  if (!S.deck) return;
  if (S.mode) endShow();
  S.mode = mode; S.ending = false;
  S.target = S.index;
  const { aud, pres, single } = pickDisplays();
  if (mode === 'play') {
    S.audience = deckWindow('audience', aud);
    S.audience.once('ready-to-show', () => {
      S.audience.show();
      const p = S.presenter;
      if (single && settings.presenterOnSingle && p && !p.isDestroyed()) { p.show(); p.moveTop(); p.focus(); }
      else S.audience.focus();
    });
    S.audience.on('closed', () => { S.audience = null; if (S.mode === 'play' && !S.ending && !quitting) endShow(); });
    S.presenter = presenterWindow(single ? aud : pres, { hidden: single && !settings.presenterOnSingle });
  } else {
    S.presenter = presenterWindow(screen.getPrimaryDisplay());
  }
  if (S.home && !S.home.isDestroyed()) S.home.hide();
  buildMenu(); broadcast(); scheduleAuto();
}

function endShow() {
  if (S.ending) return;
  S.ending = true;
  clearTimeout(S.auto);
  if (S.rec) { S.rec.cancel(); S.rec = null; }
  const last = S.index;
  for (const w of [S.audience, S.offscreen, S.presenter]) if (w && !w.isDestroyed()) w.destroy();
  S.audience = S.offscreen = S.presenter = null;
  S.mode = null; S.blank = null; S.target = last;
  sendCmd(idsOf('home-preview'), { type: 'go', index: last });
  ensureHome();
  S.ending = false;
  buildMenu(); broadcast();
}

function swapDisplays() {
  if (!S.presenter || S.presenter.isDestroyed()) return;
  const { single } = pickDisplays();
  if (single || !S.audience) {
    if (S.presenter.isVisible() && S.audience) { S.presenter.hide(); S.audience.focus(); }
    else { S.presenter.show(); S.presenter.focus(); }
  } else {
    const a = S.audience, p = S.presenter;
    const ab = screen.getDisplayMatching(a.getBounds()).bounds, pb = screen.getDisplayMatching(p.getBounds()).bounds;
    for (const [w, b] of [[a, pb], [p, ab]]) {
      w.setFullScreen(false);
      setTimeout(() => { w.setBounds(b); w.setFullScreen(true); }, isMac ? 700 : 50);
    }
  }
  broadcast();
}

/* ------------------------------------------------------------------ deck files */
function sidecarPath(p) { return p + '.notes.json'; }
function loadSidecar(p) {
  for (const f of [sidecarPath(p), path.join(app.getPath('userData'), 'notes', Buffer.from(p).toString('base64url') + '.json')]) {
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return j.notes || {}; } catch (e) {}
  }
  return {};
}
function saveSidecar() {
  const data = JSON.stringify({ version: 1, deck: path.basename(S.deck.path), notes: S.sidecar }, null, 2);
  try { fs.writeFileSync(sidecarPath(S.deck.path), data); }
  catch (e) {
    const dir = path.join(app.getPath('userData'), 'notes'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, Buffer.from(S.deck.path).toString('base64url') + '.json'), data);
  }
}

function openDeck(p) {
  if (!p) return;
  p = path.resolve(p);
  if (!fs.existsSync(p) || !/\.html?$/i.test(p)) { dialog.showErrorBox('Can’t open file', 'Podium opens .html presentations.\n\n' + p); return; }
  if (S.mode) endShow();
  try { p = fs.realpathSync.native(p); } catch (e) {}
  S.deck = { path: p, url: pathToFileURL(p).href, name: path.basename(p).replace(/\.html?$/i, '') };
  S.index = S.target = 0; S.count = 0; S.titles = []; S.deckNotes = []; S.title = ''; S.deckMode = '';
  S.sidecar = loadSidecar(p);
  const same = (a, b) => process.platform === 'darwin' ? a === b : a.toLowerCase() === b.toLowerCase();
  settings.recent = [p, ...settings.recent.filter(x => !same(x, p))].slice(0, 12);
  saveSettings();
  app.addRecentDocument(p);
  ensureHome();
  buildMenu(); broadcast();
}
async function openDialog() {
  const r = await dialog.showOpenDialog(S.home || undefined, { title: 'Open HTML presentation', properties: ['openFile'], filters: [{ name: 'HTML presentation', extensions: ['html', 'htm'] }] });
  if (!r.canceled && r.filePaths[0]) openDeck(r.filePaths[0]);
}

/* ------------------------------------------------------------------ IPC: UI */
ipcMain.handle('state', () => state());
ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (e, patch) => {
  const before = JSON.stringify([settings.hideDeckControls, settings.hideSelectors, settings.aspect]);
  settings = { ...settings, ...patch, layout: { ...settings.layout, ...(patch.layout || {}) } };
  saveSettings();
  if (JSON.stringify([settings.hideDeckControls, settings.hideSelectors, settings.aspect]) !== before) reconfigureAll();
  scheduleAuto(); broadcast();
  return settings;
});
ipcMain.handle('displays', () => {
  const primary = screen.getPrimaryDisplay();
  return screen.getAllDisplays().map((d, i) => ({ id: String(d.id), label: d.label || `Display ${i + 1}`, size: `${d.size.width}×${d.size.height}`, primary: d.id === primary.id, internal: !!d.internal }));
});
ipcMain.handle('open', (e, p) => p ? openDeck(p) : openDialog());
ipcMain.handle('recent:remove', (e, p) => { settings.recent = settings.recent.filter(x => x !== p); saveSettings(); broadcast(); });
ipcMain.handle('show:start', (e, mode) => startShow(mode));
ipcMain.handle('reveal', (e, p) => shell.showItemInFolder(p));
ipcMain.handle('openPath', (e, p) => shell.openPath(p));
ipcMain.handle('chooseDir', async () => {
  const r = await dialog.showOpenDialog(S.home || undefined, { properties: ['openDirectory', 'createDirectory'], defaultPath: saveDir() });
  if (r.canceled || !r.filePaths[0]) return null;
  settings.saveDir = r.filePaths[0]; saveSettings(); broadcast();
  return settings.saveDir;
});
ipcMain.handle('webview:register', (e, { role, id }) => {
  const wc = alive(id);
  if (!wc || !['home-preview', 'current', 'next'].includes(role)) return false;
  register(wc, role);
  return true;
});
ipcMain.handle('notes:save', (e, { index, text }) => {
  if (!S.deck) return;
  if (text == null || text === '') delete S.sidecar[index]; else S.sidecar[index] = String(text);
  saveSidecar(); broadcast();
});
ipcMain.handle('cmd', (e, c) => {
  switch (c && c.type) {
    case 'next': doNext(); break;
    case 'prev': doPrev(); break;
    case 'go': doGo(c.index | 0); break;
    case 'previewGo': S.target = c.index | 0; sendCmd(idsOf('home-preview'), { type: 'go', index: S.target }); break;
    case 'blank': setBlank(S.blank === c.color ? null : c.color); break;
    case 'swap': swapDisplays(); break;
    case 'end': endShow(); break;
  }
});
ipcMain.on('overlay', (e, o) => sendOverlay(o));
ipcMain.handle('mic:access', async () => {
  if (!isMac) return true;
  try { return await systemPreferences.askForMediaAccess('microphone'); } catch (e) { return false; }
});

/* ------------------------------------------------------------------ IPC: recording */
ipcMain.handle('rec:prepare', async () => {
  if (!S.deck || S.mode !== 'record') throw new Error('Not in record mode.');
  if (S.rec) { S.rec.cancel(); S.rec = null; }
  if (S.offscreen && !S.offscreen.isDestroyed()) S.offscreen.destroy();
  const [W, H] = RES[settings.resolution] || RES[1080];
  const win = new BrowserWindow({
    show: false, width: W, height: H, useContentSize: true, frame: false,
    webPreferences: { offscreen: true, preload: DECK_PRELOAD, partition: 'deck', contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  S.offscreen = win;
  register(win.webContents, 'offscreen');
  const rec = new Recorder({ win, width: W, height: H, fps: Number(settings.fps) || 30, outDir: saveDir(), name: S.deck.name });
  rec.onStatus = st => emit('rec', st);
  S.rec = rec;
  const synced = waitFor((id, role, st) => id === win.webContents.id && st.index === S.index, 8000);
  await win.loadURL(S.deck.url);
  await rec.settle();
  const cur = S.states.get(win.webContents.id);
  if (!(cur && cur.index === S.index)) await synced;
  await rec.nextFrame(1500);
  return { ok: true, width: W, height: H };
});
ipcMain.handle('rec:start', () => {
  if (!S.rec) throw new Error('Recorder not ready.');
  const t0 = S.rec.start();
  sendCmd(idsOf(...LIVE), { type: 'replay' });
  return t0;
});
ipcMain.on('rec:audio', (e, chunk) => { if (S.rec) S.rec.writeAudio(Buffer.from(chunk)); });
ipcMain.handle('rec:audioStarted', (e, ts) => { if (S.rec) S.rec.audioStart = ts; });
ipcMain.handle('rec:pause', () => S.rec && S.rec.pause());
ipcMain.handle('rec:resume', () => S.rec && S.rec.resume());
ipcMain.handle('rec:stop', async () => {
  if (!S.rec) throw new Error('Not recording.');
  const rec = S.rec;
  try { return await rec.finish(); }
  finally {
    if (S.rec === rec) S.rec = null;
    if (S.offscreen && !S.offscreen.isDestroyed()) S.offscreen.destroy();
    S.offscreen = null;
  }
});
ipcMain.handle('rec:cancel', () => {
  if (S.rec) { S.rec.cancel(); S.rec = null; }
  if (S.offscreen && !S.offscreen.isDestroyed()) S.offscreen.destroy();
  S.offscreen = null;
});

/* ------------------------------------------------------------------ test hooks */
ipcMain.on('test:shot', async (e, name) => {
  if (!TEST_DIR) return;
  try {
    const win = BrowserWindow.fromWebContents(e.sender);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(TEST_DIR, name + '.png'), img.toPNG());
  } catch (err) { console.log('capture failed', name, err.message); }
});
ipcMain.on('test:done', (e, result) => {
  if (!TEST_DIR) return;
  fs.writeFileSync(path.join(TEST_DIR, 'result.json'), JSON.stringify(result, null, 2));
  setTimeout(() => app.quit(), 300);
});

/* ------------------------------------------------------------------ menu */
function buildMenu() {
  const inShow = !!S.mode, hasDeck = !!S.deck;
  const recent = settings.recent.map(p => ({ label: path.basename(p), click: () => openDeck(p) }));
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File', submenu: [
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: openDialog },
        { label: 'Open Recent', submenu: recent.length ? recent : [{ label: 'No recent decks', enabled: false }] },
        { type: 'separator' },
        { label: 'Show in Finder', enabled: hasDeck, click: () => shell.showItemInFolder(S.deck.path) },
        { label: 'Open Recordings Folder', click: () => { fs.mkdirSync(saveDir(), { recursive: true }); shell.openPath(saveDir()); } },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'Play', submenu: [
        { label: 'Play Slideshow', accelerator: 'Alt+CmdOrCtrl+P', enabled: hasDeck && !inShow, click: () => startShow('play') },
        { label: 'Rehearse Slideshow', accelerator: 'Alt+CmdOrCtrl+R', enabled: hasDeck && !inShow, click: () => startShow('rehearse') },
        { label: 'Record Slideshow', accelerator: 'Shift+CmdOrCtrl+R', enabled: hasDeck && !inShow, click: () => startShow('record') },
        { type: 'separator' },
        { label: 'End Show', enabled: inShow, click: () => endShow() }
      ]
    },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }, { type: 'separator' }, { role: 'toggleDevTools', accelerator: 'Alt+CmdOrCtrl+I' }] },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------------------------------------------ app lifecycle */
let pendingOpen = process.argv.slice(1).find(a => /\.html?$/i.test(a) && fs.existsSync(a)) || null;
app.on('open-file', (e, p) => { e.preventDefault(); if (app.isReady()) openDeck(p); else pendingOpen = p; });

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (e, argv) => {
  const p = argv.find(a => /\.html?$/i.test(a) && fs.existsSync(a));
  if (p) openDeck(p); else ensureHome();
});

app.on('web-contents-created', (e, wc) => {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-attach-webview', (ev, wp, params) => {
    delete wp.preloadURL;
    wp.preload = DECK_PRELOAD;
    wp.contextIsolation = true; wp.sandbox = true; wp.nodeIntegration = false; wp.backgroundThrottling = false;
    if (process.env.PODIUM_DEBUG) console.log('[attach]', params.src, S.deck && S.deck.url);
    if (!isDeckUrl(params.src)) ev.preventDefault();
  });
});

app.whenReady().then(() => {
  loadSettings();
  const deckSession = session.fromPartition('deck');
  deckSession.setPermissionRequestHandler((wc, perm, cb) => cb(false));
  deckSession.setPermissionCheckHandler(() => false);
  buildMenu();
  ensureHome();
  if (pendingOpen) openDeck(pendingOpen);
  if (TEST_DIR) {
    setTimeout(async () => {
      try { if (S.home) fs.writeFileSync(path.join(TEST_DIR, 'home.png'), (await S.home.webContents.capturePage()).toPNG()); } catch (e) { console.log('home capture failed', e.message); }
      startShow(process.env.PODIUM_TEST_MODE || 'record');
    }, 5000);
  }
  screen.on('display-added', broadcast);
  screen.on('display-removed', broadcast);
});
app.on('activate', () => { if (!S.mode) ensureHome(); });
let quitting = false;
app.on('before-quit', () => { quitting = true; if (S.rec) { S.rec.cancel(); S.rec = null; } });
app.on('window-all-closed', () => { if (!isMac) app.quit(); });

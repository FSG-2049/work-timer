'use strict';
// Work Timer: the app. One small always-on-top timer window (LiveSplit look) and a Settings window.
// Counting happens here, once a second; the windows only draw and send what you click.
const { app, BrowserWindow, ipcMain, screen, shell, Menu, nativeTheme, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('./core');
const settingsMod = require('./settings');
const dataMod = require('./data');
const { Lease } = require('./lease');
const TM = require('./timer');

// Where your data lives: WORK_TIMER_DIR (tests), else the folder you picked in Settings, else Documents\work-timer.
// WORK_TIMER_HOME stands in for your user folder in tests, so a test never touches the real pointer file.
const HOME = process.env.WORK_TIMER_HOME || os.homedir();
const CUSTOM_DIR = !!(process.env.WORK_TIMER_DIR || process.env.WORK_TIMER_HOME);
const DATA = dataMod.resolveData(HOME, process.env.WORK_TIMER_DIR);
const DEFAULT_DATA = path.join(HOME, 'Documents', 'work-timer');
const WIDTH = 300;   // the timer's width before Size is applied

// A separate data folder (tests, a second profile) is a separate copy with its own window position, never the main one
if (CUSTOM_DIR) app.setPath('userData', path.join(app.getPath('userData'), 'profile-' + core.crc32(DATA.toLowerCase()).toString(16)));
if (!app.requestSingleInstanceLock()) app.exit(0);   // opened twice: the first one shows itself (below)
Menu.setApplicationMenu(null);

let win = null, settingsWin = null, tracker = null, remote = null, settings = null, win32 = null;
let lease = null;   // counting is shared with the Premiere / After Effects panel: whoever holds the lease counts
let lastSnap = null, contentH = 360;
let updateReady = null;   // the version electron-updater has downloaded, waiting for a restart

// ------------------------------------------------------------------ counting
function sample() {
  const fg = win32.foreground();
  const idle = require('electron').powerMonitor.getSystemIdleTime();
  return {
    exe: fg.exe, title: fg.title, idle,
    own: core.isOwn(fg.exe, fg.title, fg.pid, process.pid),   // clicking or typing in a timer window isn't leaving Premiere
    windows: (map) => win32.appWindows(map || core.APPS),
  };
}

function tick() {
  const now = Date.now() / 1000;
  if (!tracker && !remote) return;   // saved and switching folders: the restart is on its way
  try {
    if (lease.hold(now)) {   // ours (kept, or free and just taken): count, starting from what's on disk now
      if (!tracker) { tracker = new core.Tracker(DATA, settings, now); tracker.owner = lease.id; }
    } else if (tracker) tracker = null;   // lost it (this app was stuck): someone else counts now, so don't save over them
  } catch (e) { console.error(e); }
  try {
    if (settings.check()) applySettings();   // changed somewhere else (by hand, or by the panel)
    if (tracker) lastSnap = tracker.poll(now, sample());
    else lastSnap = remote.snapshot();
  } catch (e) { console.error(e); }
  push();
  if (tracker && settings.s.backups && now - backupCheck > 3600) {   // the daily backup zip (checked hourly, made once a day)
    backupCheck = now;
    try { dataMod.dailyBackup(DATA, now); } catch (e) { console.error('backup', e); }
  }
}
let backupCheck = Date.now() / 1000 - 3600 + 60;   // first check a minute after starting

function push() {
  if (win && !win.isDestroyed() && lastSnap) win.webContents.send('snap', lastSnap);
}

// ------------------------------------------------------------------ windows
const winFile = () => path.join(app.getPath('userData'), 'window.json');
function savedPos() { try { return JSON.parse(fs.readFileSync(winFile(), 'utf8')); } catch { return null; } }
function savePos() {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  const [x, y] = win.getPosition();
  try { fs.mkdirSync(path.dirname(winFile()), { recursive: true }); fs.writeFileSync(winFile(), JSON.stringify({ x, y })); } catch { /* next time */ }
}
const zoom = () => settings.s.size / 100;
const darkUI = () => (settings.s.appearance === 'system' ? nativeTheme.shouldUseDarkColors : settings.s.appearance !== 'light');

function fit() {   // window size = what the timer needs (rows, size); never changes on hover
  if (!win || win.isDestroyed()) return;
  const w = Math.round(WIDTH * zoom()), h = Math.round(contentH * zoom());
  const [cw, ch] = win.getContentSize();
  if (cw !== w || ch !== h) win.setContentSize(w, h);
}

function applySettings(tellSettingsWindow = true) {
  if (win && !win.isDestroyed()) {
    win.webContents.setZoomFactor(zoom());
    win.setAlwaysOnTop(settings.s.on_top, 'screen-saver');
    fit();
    win.webContents.send('settings', settings.s);
  }
  if (lastSnap) lastSnap = { ...lastSnap, display: settings.display() };
  push();
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.setBackgroundColor(darkUI() ? '#0f1012' : '#f3f4f6');
    if (tellSettingsWindow) settingsWin.webContents.send('settings', settingsState());
  }
}

function onScreen(pos, w, h) {
  if (!pos) return false;
  return screen.getAllDisplays().some(({ workArea: a }) => pos.x >= a.x - w / 2 && pos.y >= a.y && pos.x + w / 2 <= a.x + a.width && pos.y + 20 <= a.y + a.height);
}

function createTimer() {
  const pos = savedPos();
  const w = Math.round(WIDTH * zoom()), h = Math.round(contentH * zoom());
  const wa = screen.getPrimaryDisplay().workArea;
  const at = onScreen(pos, w, h) ? pos : { x: wa.x + wa.width - w - 24, y: wa.y + 80 };
  win = new BrowserWindow({
    x: at.x, y: at.y, width: w, height: h, useContentSize: true, show: false,
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    resizable: false, maximizable: false, fullscreenable: false, minimizable: true,
    alwaysOnTop: settings.s.on_top, title: 'Work Timer', icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  win.setAlwaysOnTop(settings.s.on_top, 'screen-saver');
  win.loadFile(path.join(__dirname, '..', 'renderer', 'timer.html'));
  win.webContents.on('did-finish-load', () => { win.webContents.setZoomFactor(zoom()); applySettings(); tellUpdate(); setTimeout(prewarmSettings, 2000); });
  win.once('ready-to-show', () => win.show());
  win.on('moved', savePos);
  win.on('closed', () => { win = null; app.quit(); });
}

// Settings opens instantly: a hidden copy is loaded ahead of time (a few seconds after start, and again after each
// close), so a click only has to show it, with fresh numbers, next to the timer.
const SET_W = 560, SET_H = 640;
let quitting = false;
function settingsSpot() {
  const tb = win && !win.isDestroyed() ? win.getBounds() : { x: 200, y: 200, width: 0 };
  const d = screen.getDisplayMatching(tb).workArea;
  const x = tb.x - SET_W - 12 >= d.x ? tb.x - SET_W - 12 : Math.min(tb.x + tb.width + 12, d.x + d.width - SET_W);
  return { x, y: Math.max(d.y, Math.min(tb.y, d.y + d.height - SET_H)) };
}
function makeSettings() {
  const at = settingsSpot();
  settingsWin = new BrowserWindow({
    x: at.x, y: at.y, width: SET_W, height: SET_H, useContentSize: true, show: false,
    frame: false, resizable: false, maximizable: false, fullscreenable: false, backgroundColor: darkUI() ? '#0f1012' : '#f3f4f6',
    alwaysOnTop: settings.s.on_top, title: 'Settings', icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  const sw = settingsWin;
  sw.ready = false; sw.showWhenReady = null;
  sw.once('ready-to-show', () => { sw.ready = true; if (sw.showWhenReady) sw.showWhenReady(); });   // a click that came while it loaded
  settingsWin.loadFile(path.join(__dirname, '..', 'renderer', 'settings.html'));
  settingsWin.on('closed', () => {
    settingsWin = null;
    if (!quitting) setTimeout(prewarmSettings, 500);   // ready for next time
  });
}
function prewarmSettings() { if (!quitting && !settingsWin && win && !win.isDestroyed()) makeSettings(); }
function openSettings() {
  if (!settingsWin || settingsWin.isDestroyed()) makeSettings();
  const sw = settingsWin;
  if (sw.isVisible()) { sw.focus(); return; }
  const at = settingsSpot();
  sw.setBounds({ x: at.x, y: at.y, width: SET_W, height: SET_H });
  sw.setAlwaysOnTop(settings.s.on_top);
  const show = () => { if (!sw.isDestroyed()) { sw.webContents.send('settings', settingsState()); tellUpdate(); sw.show(); sw.focus(); } };
  if (sw.ready) show(); else sw.showWhenReady = show;
}

function settingsState() {
  return {
    s: settings.s, themes: settingsMod.THEMES, appNames: settingsMod.APP_NAMES, presets: settingsMod.PRESETS,
    startup: { on: app.isPackaged && app.getLoginItemSettings().openAtLogin, available: app.isPackaged },
    data: DATA, defaultData: DEFAULT_DATA, isDefault: path.resolve(DATA).toLowerCase() === path.resolve(DEFAULT_DATA).toLowerCase(),
    folderLocked: !!process.env.WORK_TIMER_DIR, remote: !tracker, backups: dataMod.backupInfo(DATA), panel: panelState(), version: require('../package.json').version, update: updateStatus,
  };
}

// ------------------------------------------------------------------ the Premiere panel
// The installer carries a copy of the panel; Settings > General copies it into Adobe's extensions folder.
// WT_CEP_DIR (tests) installs somewhere else and leaves the registry alone.
const PANEL_ID = 'com.fsg.worktimer';
const panelSrc = () => (app.isPackaged ? path.join(process.resourcesPath, 'premiere-panel') : path.join(__dirname, '..', '..', 'premiere-panel'));
const panelDest = () => path.join(process.env.WT_CEP_DIR || path.join(process.env.APPDATA || '', 'Adobe', 'CEP', 'extensions'), PANEL_ID);
const panelVersion = (dir) => {
  try { return (/ExtensionBundleVersion="([^"]+)"/.exec(fs.readFileSync(path.join(dir, 'CSXS', 'manifest.xml'), 'utf8')) || [])[1] || ''; } catch (e) { return ''; }
};
function panelState() {
  const dest = panelDest();
  let linked = false;
  try { linked = fs.lstatSync(dest).isSymbolicLink(); } catch (e) {}
  return { installed: panelVersion(dest), available: panelVersion(panelSrc()), linked };
}
ipcMain.handle('panel:install', () => {
  const src = panelSrc(), dest = panelDest();
  try {
    if (!panelVersion(src)) throw new Error('The panel files are missing. Reinstall Work Timer.');
    if (panelState().linked) throw new Error('That folder is a link to your own copy. Left as is.');
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(src, dest, { recursive: true });
    // Adobe only loads panels from its own store unless this is on (one switch per CEP version)
    if (!process.env.WT_CEP_DIR) {
      for (let v = 9; v <= 16; v++) {
        require('child_process').execFileSync('reg', ['add', `HKCU\\Software\\Adobe\\CSXS.${v}`, '/v', 'PlayerDebugMode', '/t', 'REG_SZ', '/d', '1', '/f'], { windowsHide: true, stdio: 'ignore' });
      }
    }
    return { ...settingsState(), panelMsg: 'Done. Restart Premiere to load it.' };
  } catch (err) { return { ...settingsState(), panelMsg: `Couldn't install: ${err.message}`, panelErr: true }; }
});
ipcMain.handle('panel:remove', () => {
  try {
    if (panelState().linked) throw new Error('That folder is a link to your own copy. Left as is.');
    fs.rmSync(panelDest(), { recursive: true, force: true });
    return { ...settingsState(), panelMsg: 'Removed. Restart Premiere.' };
  } catch (err) { return { ...settingsState(), panelMsg: `Couldn't remove: ${err.message}`, panelErr: true }; }
});

// ------------------------------------------------------------------ updates
// Installed copies look for a newer release on GitHub (see "publish" in electron-builder.config.js) when they start,
// every 6 hours, and when you click Check for updates in Settings > About. A new version downloads quietly; then the
// right-click menu and Settings offer a restart. Running from source never checks.
let autoUpdater = null;
let updateStatus = { state: 'idle' };   // idle | checking | none | downloading | ready | error | source
function tellUpdate() {
  if (win && !win.isDestroyed()) win.webContents.send('update', updateReady);
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('update-status', updateStatus);
}
const setUpdate = (st) => { updateStatus = st; tellUpdate(); };

function startUpdates() {
  if (!app.isPackaged || process.env.WT_NO_UPDATE) { updateStatus = { state: 'source' }; return; }
  try { ({ autoUpdater } = require('electron-updater')); } catch (e) { console.error(e); updateStatus = { state: 'source' }; return; }
  autoUpdater.logger = null;   // no log file in the user's folder; errors go to the console
  autoUpdater.on('checking-for-update', () => { if (!updateReady) setUpdate({ state: 'checking' }); });
  autoUpdater.on('update-not-available', () => { if (!updateReady) setUpdate({ state: 'none', at: Date.now() }); });
  autoUpdater.on('update-available', (info) => setUpdate({ state: 'downloading', version: info.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => setUpdate({ ...updateStatus, state: 'downloading', percent: Math.round(p.percent || 0) }));
  autoUpdater.on('update-downloaded', (info) => { updateReady = info.version || true; setUpdate({ state: 'ready', version: info.version }); });
  autoUpdater.on('error', (e) => {
    console.error('update:', e && e.message);
    if (!updateReady) setUpdate({ state: 'error', at: Date.now() });
  });
  setTimeout(checkUpdates, 10 * 1000);             // not while the timer is still starting up
  setInterval(checkUpdates, 6 * 60 * 60 * 1000);   // the timer stays open all day: look again every 6 hours
}
function checkUpdates() {
  if (!autoUpdater || updateReady || ['checking', 'downloading'].includes(updateStatus.state)) return;
  autoUpdater.checkForUpdates().catch(() => {});   // the 'error' event reports it
}
ipcMain.handle('update:check', () => { checkUpdates(); return updateStatus; });
ipcMain.handle('update:status', () => updateStatus);
ipcMain.on('install-update', () => {
  if (!updateReady || !autoUpdater) return;
  savePos(); finish();                     // quitAndInstall skips nothing, but save first anyway
  autoUpdater.quitAndInstall(true, true);  // silent install, then start the new version
});

// Settings > About opens only these, in your browser.
const LINKS = {
  kofi: 'https://ko-fi.com/fsglol', x: 'https://x.com/FSGLoL', site: 'https://fsglol.com',
  github: 'https://github.com/FSG-2049/work-timer', manual: 'https://github.com/FSG-2049/work-timer/blob/main/docs/MANUAL.md',
  issues: 'https://github.com/FSG-2049/work-timer/issues', releases: 'https://github.com/FSG-2049/work-timer/releases',
};
ipcMain.on('open-link', (_e, key) => { if (LINKS[key]) shell.openExternal(LINKS[key]); });

// ------------------------------------------------------------------ what the windows ask for
ipcMain.on('cmd', (_e, cmd) => {
  const now = Date.now() / 1000;
  if (tracker) { tracker.command(cmd, now); lastSnap = tracker.writeLive(now); push(); }
  else { remote.command(cmd); setTimeout(tick, 1100); }
});
ipcMain.on('fit', (_e, h) => { contentH = Math.max(40, Math.min(1200, Math.ceil(h))); fit(); });
let drag = null;   // dragging the timer: the spot on it you grabbed stays under the mouse
ipcMain.on('drag', (_e, phase, cx, cy) => {
  if (!win || settings.s.lock_position) return;
  const m = screen.getCursorScreenPoint();
  if (phase === 'start') drag = { ox: Math.round(cx * zoom()), oy: Math.round(cy * zoom()), moved: false };
  else if (drag && (phase === 'move' || phase === 'end')) {
    if (phase === 'move') drag.moved = true;
    if (drag.moved) win.setPosition(m.x - drag.ox, m.y - drag.oy);
    if (phase === 'end') { drag = null; savePos(); }
  }
});
ipcMain.on('mouse-through', (e, on) => {
  if (process.env.WT_DEBUG) console.log('mouse-through', on);
  const w = BrowserWindow.fromWebContents(e.sender);
  if (w) w.setIgnoreMouseEvents(!!on, { forward: true });
});
ipcMain.on('minimize', () => win && win.minimize());
ipcMain.on('quit', () => app.quit());
ipcMain.on('open-settings', openSettings);
ipcMain.on('close-settings', () => settingsWin && settingsWin.close());
ipcMain.on('open-folder', () => {   // your splits files
  const dir = path.join(DATA, 'projects');
  shell.openPath(fs.existsSync(dir) ? dir : DATA);
});
ipcMain.handle('settings:get', () => settingsState());
ipcMain.handle('settings:set', (_e, patch) => { settings.set(patch); applySettings(false); return settingsState(); });
ipcMain.handle('settings:reset', () => { settings.reset(); applySettings(false); return settingsState(); });
ipcMain.handle('startup:set', (_e, on) => {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!on });
  return settingsState();
});
ipcMain.handle('snap', () => lastSnap);

// ---- timers: save the one you have to a file, open one (yours, or one you saved), the ones kept from before
/** The timer as it is now: the tracker's own, or (while the panel counts) the panel's, from timer.json. */
function currentTimer() {
  if (tracker) { tracker.flush(); return tracker.timer; }
  try { return TM.load(DATA, Date.now() / 1000, true); } catch (e) { return null; }   // read only: the panel owns it now
}
ipcMain.handle('timer:save', async (e) => {
  const t = currentTimer();
  if (!t) return { error: 'No timer yet.' };
  const name = TM.label(t).replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 80);
  const r = await dialog.showSaveDialog(parentWin(e), { title: 'Save timer', defaultPath: path.join(app.getPath('documents'), `${name}${TM.EXT}`),
    filters: [{ name: 'Work Timer timer', extensions: ['wttimer'] }] });
  if (r.canceled || !r.filePath) return null;
  try { fs.writeFileSync(r.filePath, TM.toFile(t), 'utf8'); } catch (err) { return { error: `Couldn't save: ${err.message}` }; }
  return { path: r.filePath, name: path.basename(r.filePath) };
});
ipcMain.handle('timer:open', async (e) => {
  const r = await dialog.showOpenDialog(parentWin(e), { title: 'Open timer', properties: ['openFile'],
    filters: [{ name: 'Work Timer timer', extensions: ['wttimer', 'json'] }] });
  if (r.canceled || !r.filePaths.length) return null;
  let t;
  try {
    if (fs.statSync(r.filePaths[0]).size > 20 * 1024 * 1024) return { error: 'File too large.' };
    t = TM.fromFile(fs.readFileSync(r.filePaths[0], 'utf8'));
  } catch (err) { return { error: err.message }; }
  const now = Date.now() / 1000, cmd = { cmd: 'load_timer', timer: t };   // the timer you have now is kept in timers\
  if (tracker) { tracker.command(cmd, now); lastSnap = tracker.writeLive(now); push(); } else { remote.command(cmd); setTimeout(tick, 1100); }
  return { name: TM.label(t) };
});
ipcMain.handle('timer:recent', () => TM.recent(DATA, 10));

// ---- planned splits: a LiveSplit splits file as a template
ipcMain.handle('templates:import-lss', async (e) => {
  const r = await dialog.showOpenDialog(parentWin(e), { title: 'Import LiveSplit splits', properties: ['openFile'],
    filters: [{ name: 'LiveSplit splits', extensions: ['lss'] }] });
  if (r.canceled || !r.filePaths.length) return null;
  try { return require('./runs').splitsFromLss(fs.readFileSync(r.filePaths[0], 'utf8')); } catch (err) { return { error: err.message }; }
});

// ---- your own apps: what's open now, or a program you browse to
ipcMain.handle('apps:running', () => {
  const have = new Set(Object.keys(settingsMod.appMap(settings.s)));
  return win32.runningApps().filter((a) => !have.has(a.exe));
});
ipcMain.handle('apps:browse', async (e) => {
  const r = await dialog.showOpenDialog(parentWin(e), { title: 'Add program', properties: ['openFile'],
    filters: [{ name: 'Programs', extensions: ['exe'] }] });
  return r.canceled || !r.filePaths.length ? null : path.basename(r.filePaths[0]).toLowerCase();
});

// ---- your data: export, import, where it's kept
const parentWin = (e) => BrowserWindow.fromWebContents(e.sender) || undefined;
ipcMain.handle('data:export', async (e, range, format) => {
  if (tracker) tracker.flush();
  const out = dataMod.exportData(DATA, range, format);
  if (!out.count && format !== 'json') return { empty: true };
  const filters = { csv: [{ name: 'CSV (Excel)', extensions: ['csv'] }], json: [{ name: 'Work Timer backup', extensions: ['json'] }],
    lss: [{ name: 'LiveSplit splits', extensions: ['lss'] }] }[format];
  const r = await dialog.showSaveDialog(parentWin(e), { title: 'Export', defaultPath: path.join(app.getPath('downloads'), out.name), filters });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, out.text, 'utf8');
  return { path: r.filePath, count: out.count };
});
ipcMain.on('data:show', (_e, p) => { if (typeof p === 'string' && fs.existsSync(p)) shell.showItemInFolder(p); });
let pendingImport = null;
ipcMain.handle('data:import-pick', async (e) => {
  const r = await dialog.showOpenDialog(parentWin(e), { title: 'Import', properties: ['openFile'],
    filters: [{ name: 'Work Timer data', extensions: ['wtsplits', 'json', 'csv'] }] });
  if (r.canceled || !r.filePaths.length) return null;
  try {
    const st = fs.statSync(r.filePaths[0]);
    if (st.size > 50 * 1024 * 1024) return { error: 'File too large (50 MB max).' };
    if (tracker) tracker.flush();
    pendingImport = dataMod.planImport(tracker ? tracker.store : DATA, fs.readFileSync(r.filePaths[0], 'utf8'), r.filePaths[0]);
  } catch (err) { pendingImport = null; return { error: err.message }; }
  const p = pendingImport;
  return { file: p.file, kind: p.kind, segments: p.segments, time: p.time, skipped: p.skipped, invalid: p.invalid, from: p.from, to: p.to };
});
ipcMain.handle('data:import-apply', () => {
  if (!pendingImport) return null;
  if (!tracker) return { error: 'The Premiere panel is counting right now. Close it to import here.' };
  const plan = pendingImport; pendingImport = null;
  const n = dataMod.applyImport(tracker.store, plan);   // through the timer's own copy, so nothing it holds is lost
  tracker.loadToday();
  tick();
  return n;
});
ipcMain.on('data:import-cancel', () => { pendingImport = null; });
ipcMain.handle('data:backup-now', () => {
  try { fs.rmSync(path.join(DATA, 'backups', `work-timer-${core.dayOf(Date.now() / 1000)}.zip`), { force: true }); } catch { /* fine */ }
  const f = dataMod.dailyBackup(DATA);
  return { path: f, ...dataMod.backupInfo(DATA) };
});
ipcMain.on('data:open-backups', () => { const d = path.join(DATA, 'backups'); shell.openPath(fs.existsSync(d) ? d : DATA); });
const NOT_COUNTING = 'The Premiere panel is counting right now. Close it, then change the folder here.';
ipcMain.handle('data:pick-folder', async (e) => {
  if (process.env.WORK_TIMER_DIR) return null;
  if (!tracker) return { error: NOT_COUNTING };
  const r = await dialog.showOpenDialog(parentWin(e), { title: 'Data folder', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  let dir = r.filePaths[0];
  if (path.resolve(dir).toLowerCase() === path.resolve(DATA).toLowerCase()) return { same: true };
  // a plain folder like OneDrive: keep things tidy in a "Work Timer" folder inside it (unless it already holds the data)
  if (!dataMod.hasData(dir) && fs.readdirSync(dir).length && path.basename(dir).toLowerCase() !== 'work timer') dir = path.join(dir, 'Work Timer');
  return { dir, hasData: dataMod.hasData(dir) };
});
ipcMain.handle('data:use-folder', (_e, dir) => {
  if (process.env.WORK_TIMER_DIR || typeof dir !== 'string' || !path.isAbsolute(dir)) return null;
  if (!tracker) return { error: NOT_COUNTING };
  finish();   // save everything first
  try {
    fs.mkdirSync(dir, { recursive: true });
    // a folder that already has data: yours is merged in (repeats skipped, nothing there changed); then any missing files are
    // copied (settings, splits). The old folder stays as it is.
    const merged = dataMod.hasData(dir) ? dataMod.mergeInto(DATA, dir) : 0;
    const copied = dataMod.copyData(DATA, dir);
    dataMod.setLocation(HOME, dir);
    setTimeout(() => { app.relaunch(); app.exit(0); }, 300);
    return { merged, copied };
  } catch (err) {   // couldn't use it: carry on counting where we were (tick() takes the lease again)
    remote = new core.Remote(DATA);
    return { error: `Can't use that folder: ${err.message}` };
  }
});
ipcMain.handle('update:get', () => updateReady);

// ------------------------------------------------------------------ start and stop
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

app.whenReady().then(() => {
  win32 = require('./win32');
  settings = new settingsMod.Live(DATA);
  lease = new Lease(DATA, 'app');
  win32.takeLock(core.lockName(DATA, CUSTOM_DIR));   // held for life: a Work Timer older than 1.2 sees it and only watches
  remote = new core.Remote(DATA);   // while the panel counts: show its numbers, send it commands (tick() takes over when it can)
  createTimer();
  tick();
  setInterval(tick, 1000);
  startUpdates();
  setInterval(() => {   // other apps that also want to be on top: stay above them
    if (win && !win.isDestroyed() && settings.s.on_top && !win.isMinimized()) win.setAlwaysOnTop(true, 'screen-saver');
  }, 5000);
});

/** Saves everything, says in live.json that counting is free, and hands the lease back (the panel takes over). */
function finish() {
  const now = Date.now() / 1000;
  if (tracker) {
    try { tracker.flush(); tracker.saveDay(now); tracker.owner = null; tracker.writeLive(now); } catch (e) { console.error(e); }
  }
  tracker = null; remote = null;
  if (lease) lease.release();
}
app.on('before-quit', () => { quitting = true; savePos(); finish(); });
app.on('window-all-closed', () => app.quit());

'use strict';
// The work timer's counting. The app and the Premiere panel read and write the same Documents\work-timer folder.
// Nothing in here touches Windows itself: main.js looks at the screen and hands the result to Tracker.poll().
const fs = require('fs');
const path = require('path');
const { Store, convertCsv } = require('./splits');
const runs = require('./runs');

const STATES = ['active', 'idle', 'away'];
const APPS = {
  'adobe premiere pro.exe': 'Premiere', 'afterfx.exe': 'After Effects', 'adobe media encoder.exe': 'Media Encoder',
  'photoshop.exe': 'Photoshop', 'audition.exe': 'Audition', 'resolve.exe': 'DaVinci Resolve',
};
const APP_ORDER = Object.values(APPS);
const FIELDS = ['time', 'seconds', 'app', 'client', 'project', 'state'];
const SEG_FIELDS = ['date', 'start', 'end', 'name', 'client', 'project', 'active', 'idle', 'away'];
const NO_PROJECT = '(no project open)';
const OWN_TITLES = new Set(['Work Timer', 'Work Timer settings']);
/** You're using a timer window (this one, or a second copy showing this one's numbers): not leaving Premiere. */
function isOwn(exe, title, pid, myPid) {
  return pid === myPid || (OWN_TITLES.has(title) && ['python.exe', 'pythonw.exe', 'work timer.exe', 'electron.exe'].includes((exe || '').toLowerCase()));
}
const ACTIVE_LIMIT = 60;  // no mouse/keyboard for this long while the app is in front = idle
const IDLE_LIMIT = 300;   // no input for 5 min = you've left the PC: nothing counts
const FLUSH = 15;         // changed splits files are saved at least this often (seconds)
const MAX_GAP = 5;        // a longer gap between polls (sleep, hibernate) isn't counted
const AUTOSAVE = 120;     // a full save at least this often (seconds), on top of the FLUSH saves

// ------------------------------------------------------------------ project and client from a window title
const PROJ_RX = /([A-Za-z]:[\\/][^*<>|"]+?\.(?:prproj|aep|aepx|psd|sesx))/i;
const NAME_RX = /([^\\/:*<>|"]+?\.(?:prproj|aep|aepx|psd|sesx))/i;
const BARE_RX = /^Adobe [A-Za-z ]+?(?:\s\d{4})?\s+-\s+([A-Za-z]:[\\/][^*<>|"]+?)\s*\*?$/;
const GENERIC = new Set(['clients', 'client', 'projects', 'project', 'video', 'videos', 'workspace', 'editing', 'edits',
  'work', 'documents', 'desktop', 'premiere', 'adobe', 'onedrive']);

const parts = (p) => p.split(/[\\/]+/).filter(Boolean);
const stem = (p) => path.win32.parse(p).name;

/** The first folder on the drive that isn't a generic one: F:\Northwind\Spring Ads\Launch -> Northwind,
 *  F:\Work\Acme\Promo.prproj -> Acme, C:\Users\me\Clients\Contoso\x -> Contoso. */
function clientOf(p) {
  let folders = parts(p).slice(1, -1);
  if (folders.length && folders[0].toLowerCase() === 'users') folders = folders.slice(2);
  for (const f of folders) if (!GENERIC.has(f.toLowerCase())) return f;
  const ps = parts(p);
  return ps.length > 2 ? ps[ps.length - 2] : '(unknown client)';
}

/** [client, project] from a title like 'Adobe Premiere Pro 2025 - F:\video\Acme\Promo.prproj *'. */
function parseTitle(app, title) {
  title = title || '';
  let m = PROJ_RX.exec(title);
  if (m) { const p = m[1].trim(); return [clientOf(p), stem(p)]; }
  const tail = title.split(' - ').pop();
  m = NAME_RX.exec(tail);
  if (m) return ['(unknown client)', stem(m[1].trim())];
  m = BARE_RX.exec(title);   // newer Premiere: 'Adobe Premiere - F:\Northwind\Spring Ads\Launch' (no .prproj)
  if (m) { const p = m[1].trim(); return [clientOf(p), parts(p).pop()]; }
  return [NO_PROJECT, ''];
}

/** [client, project] for the time: from the open project for the built-in apps; an app of your own is its own "client"
 *  (its time goes in its own splits file, e.g. Blender.wtsplits) unless its title names a project file. */
function projectOf(app, title) {
  const p = parseTitle(app, title);
  return p[0] === NO_PROJECT && !APP_ORDER.includes(app) ? [app, ''] : p;
}

/** One tick's [app, title, state], or null when nothing counts.
 *  active = tracked app in front and in use; idle = in front but untouched; away = open but you're in another window. */
function classify(fgApp, fgTitle, idleS, openWindows, activeLimit = ACTIVE_LIMIT, idleLimit = IDLE_LIMIT) {
  if (idleS > idleLimit) return null;
  if (fgApp) return [fgApp, fgTitle, idleS <= activeLimit ? 'active' : 'idle'];
  if (!openWindows || !openWindows.length) return null;
  const order = (a) => { const i = APP_ORDER.indexOf(a); return i < 0 ? 99 : i; };   // your own apps after the built-in ones
  const score = (w) => [!PROJ_RX.test(w[1]) && !NAME_RX.test(w[1]) ? 1 : 0, order(w[0])];
  const best = [...openWindows].sort((a, b) => { const x = score(a), y = score(b); return x[0] - y[0] || x[1] - y[1]; })[0];
  return [best[0], best[1], 'away'];
}

// ------------------------------------------------------------------ files (plain CSV, Excel-friendly)
const p2 = (n) => String(n).padStart(2, '0');
function iso(ts) {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}
const dayOf = (ts) => iso(ts).slice(0, 10);
const num1 = (x) => (Math.round(x * 10) / 10).toFixed(1);
const csvField = (v) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

function parseCsv(text) {
  const rows = [];
  let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); rows.push(row); row = []; f = '';
    } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows;
}

function load(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const rows = parseCsv(text.replace(/^\uFEFF/, ''));
  if (!rows.length) return [];
  const head = rows[0];
  return rows.slice(1).filter((r) => r.length > 1 || r[0] !== '').map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

function append(file, row, fields) {
  const isNew = !fs.existsSync(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, (isNew ? fields.join(',') + '\r\n' : '') + fields.map((k) => csvField(row[k])).join(',') + '\r\n', 'utf8');
}

function writeAll(file, rows, fields) {
  const tmp = file.replace(/\.csv$/, '.tmp');
  fs.writeFileSync(tmp, [fields.join(','), ...rows.map((r) => fields.map((k) => csvField(r[k])).join(','))].join('\r\n') + '\r\n', 'utf8');
  fs.renameSync(tmp, file);
}

function writeJson(file, obj) {
  const tmp = file.replace(/\.json$/, '.tmp');
  try { fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8'); fs.renameSync(tmp, file); } catch { /* the panel was reading it; next second */ }
}

/** Older files had no 'state' column: add it (old rows were all active time). */
function migrate(file) {
  const rows = load(file);
  if (rows.length && !('state' in rows[0])) writeAll(file, rows.map((r) => ({ ...r, state: 'active' })), FIELDS);
}

// ------------------------------------------------------------------ clocks
function hms(sec) { const s = Math.floor(Math.max(0, sec)); return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]; }
/** LiveSplit's split-row format: 0:45, 12:03, 1:02:03. */
function rowClock(sec) { const [h, m, s] = hms(sec); return h ? `${h}:${p2(m)}:${p2(s)}` : `${m}:${p2(s)}`; }
/** LiveSplit's timer format: ['1:02:03', '.45'], ['2:03', '.45'], ['3', '.45']. */
function clock(sec, hundredths = true, alwaysHours = false) {
  sec = Math.max(0, sec);
  const [h, m, s] = hms(sec), cs = Math.floor(sec * 100) % 100;
  const main = h || alwaysHours ? `${h}:${p2(m)}:${p2(s)}` : m || !hundredths ? `${m}:${p2(s)}` : `${s}`;
  return [main, hundredths ? `.${p2(cs)}` : ''];
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// ------------------------------------------------------------------ the tracker
const sameKey = (a, b) => (a ? a.join('\u0001') : '') === (b ? b.join('\u0001') : '');
const zeros = () => ({ active: 0, idle: 0, away: 0 });

/** Counts active / idle / away seconds (polled about once a second) and the named segments you split, the way
 *  LiveSplit counts splits. The only writer of time.csv and segments.csv; others send it commands through
 *  commands.txt and read its state from live.json. */
class Tracker {
  constructor(data, settings, now = Date.now() / 1000) {
    this.data = data;
    fs.mkdirSync(data, { recursive: true });
    this.settings = settings;
    this.store = new Store(data);
    convertCsv(data, this.store, load);   // the first start after the update: the old CSVs become splits files (once)
    this.cmdf = path.join(data, 'commands.txt');
    this.livef = path.join(data, 'live.json');
    this.day = dayOf(now);
    this.loadToday();
    this.cur = null;        // [state, app, client, project] right now, or null
    this.reason = 'none';   // why nothing counts: 'none' (no app open), 'left' (away from the PC), 'away_off'
    this.last = null;
    this.hold = null;       // you clicked the clock: 'pause' = nothing counts, 'run' = counts as active; null = automatic
    this.owner = null;      // the lease id of whoever runs this tracker (see lease.js), written into live.json
    this.auto = null;       // what the screen says, before your click
    this.seg = null;
    this.savedAt = 0;
    this.lastProj = this.lastProj || ['', '', ''];   // [app, client, project] last seen, so the title stays while you're away
    this.title = null;              // a name you typed for the title; null = the open project's name
    this.flushedAt = now;
    try {   // carry on a segment that was running when the timer was closed or crashed
      const live = JSON.parse(fs.readFileSync(this.livef, 'utf8'));
      this.title = live.title_custom ? live.title : null;
      // a handover between the app and a panel (or a quick restart) keeps your start/pause; a long gap clears it
      if (['pause', 'run'].includes(live.hold) && now - live.updated < 60) this.hold = live.hold;
      const s = live.segment;
      if (s && s.name) this.seg = { name: s.name, start: s.start || now, client: s.client || '', project: s.project || '', ...Object.fromEntries(STATES.map((k) => [k, +s[k] || 0])) };
    } catch { /* first run */ }
  }

  // ---- counting
  /** One poll. c = classify(...) result or null; own = you're clicking/typing in the timer itself. */
  step(now, c, own = false, reason = 'none') {
    const gap = this.last == null ? 0 : Math.max(0, Math.min(now - this.last, MAX_GAP));
    this.last = now;
    this.readCommands(now);
    if (this.cur && gap) {             // the time since the last poll belongs to the state we were in
      const st = this.cur[0];
      this.tot[st] += gap;
      if (this.seg) {
        this.seg[st] += gap;
        if (!this.seg.client && this.cur[2] !== NO_PROJECT) [this.seg.client, this.seg.project] = [this.cur[2], this.cur[3]];
      }
      this.store.addTime(this.day, this.cur[2], this.cur[3], this.cur[1], st, gap);   // into that project's splits file
    }
    const d = dayOf(now);
    if (d !== this.day) {              // midnight: today's numbers start again (a running segment carries on)
      this.flush();
      this.saveDay(now);
      this.day = d; this.tot = zeros(); this.segs = [];
      if (this.hold === 'run') this.hold = null;   // a start you forgot doesn't run on into the next day
    }
    let key;
    if (own && this.auto) key = this.auto;           // clicking the timer isn't leaving Premiere
    else if (c && c[2] === 'away' && !this.settings.s.count_away) { key = null; this.reason = 'away_off'; }
    else if (c) { const [app, title, state] = c; key = [state, app, ...projectOf(app, title)]; }
    else { key = null; this.reason = reason; }
    this.auto = key;
    if (this.hold === 'run' && key && key[0] === 'active' && !own) this.hold = null;   // you're editing now: back to automatic
    key = this.held(key);
    this.cur = key;
    if (key && key[2] !== NO_PROJECT) this.lastProj = key.slice(1);
    if (key) this.checkTemplate(key);
    if (now - this.flushedAt >= FLUSH) { this.flushedAt = now; this.flush(); }
  }

  /** Your start/pause on top of what the screen says. Started: active time on the project in front, else the last one. */
  held(key) {
    if (this.hold === 'pause') { this.reason = 'held'; return null; }
    if (this.hold !== 'run' || (key && key[0] === 'active')) return key;
    if (key && key[2] !== NO_PROJECT) return ['active', ...key.slice(1)];
    const [app, client, project] = this.lastProj;
    return ['active', app || (key && key[1]) || 'Work Timer', client || NO_PROJECT, client ? project : ''];
  }

  /** A click on the clock: pause it if it's counting, start it if it isn't. The next click hands it back to the screen. */
  toggle() {
    const counting = !!(this.cur && this.cur[0] === 'active'), autoOn = !!(this.auto && this.auto[0] === 'active');
    this.hold = counting ? (autoOn ? 'pause' : null) : (autoOn ? null : 'run');
    this.cur = this.held(this.auto);
    if (this.cur && this.cur[2] !== NO_PROJECT) this.lastProj = this.cur.slice(1);
  }

  /** A project seen for the first time gets your default template (only real projects from the built-in apps). */
  checkTemplate(key) {
    const k = `${key[2]}\u0000${key[3]}`;
    if (this._planChecked === k) return;
    const doc = this.store.find(key[2], key[3]);
    if (!doc) return;                      // its file appears with the first counted second; checked then
    this._planChecked = k;
    const st = this.settings.s, t = (st.templates || []).find((x) => x.name === st.template_default);
    if (t && t.splits.length && runs.shouldApplyTemplate(doc, APP_ORDER.includes(key[1]))) this.store.setPlan(key[2], key[3], t.splits);
  }

  /** A segment already running when you pick splits becomes the next planned split (keeping its time), so the run
   *  starts counting at once instead of the segment sitting outside it. */
  joinPlan(ap) {
    const doc = this.store.find(ap[0], ap[1]), plan = runs.planOf(doc), seg = this.seg;
    if (!plan || !seg || (seg.client && (seg.client !== doc.client || seg.project !== doc.project))) return;
    if (plan.some((n) => runs.norm(n) === runs.norm(seg.name))) return;
    const pos = runs.position(plan, doc, null);
    if (pos.next >= 0) seg.name = plan[pos.next];
  }

  /** The currency you used last, for pay typed without one. */
  lastCurrency() {
    let best = null;
    for (const d of this.store.docs()) if (d.pay && d.pay.currency && (!best || String(d.updated) > String(best.updated))) best = d;
    return best ? best.pay.currency : '$';
  }

  /** The project the timer is about: the one in front, else the last one you had open. */
  activeProject() {
    if (this.cur && this.cur[2] !== NO_PROJECT) return [this.cur[2], this.cur[3]];
    const [, c, p] = this.lastProj;
    return c ? [c, p] : null;
  }

  /** The run, budget and pay for the project in front (cached: comparisons only change when segments do). */
  projectView() {
    const ap = this.activeProject(), st = this.settings.s;
    const doc = ap ? this.store.find(ap[0], ap[1]) : null;
    const out = { pclient: ap ? ap[0] : '', pproject: ap ? ap[1] : '', run: null, budget: null, pay: null, basis: st.pay_time };
    if (doc) {
      const runSeg = this.seg && this.seg.client === doc.client && this.seg.project === doc.project ? this.seg : null;
      if (runs.planOf(doc)) {
        const ck = `${this.store.segVersion || 0}|${doc.client}|${doc.project}`;
        if (!this._comps || this._comps.k !== ck) this._comps = { k: ck, map: runs.comparisons(this.store.docs(), doc) };
        out.run = runs.runView(doc, runSeg, this._comps.map, st.compare);
      }
      const m = runs.money(doc, st.pay_time);
      out.budget = m.budget; out.pay = m.pay;
    }
    out.hasProject = !!doc;
    return out;
  }

  /** Saves the splits files that changed (whole and safely; at most FLUSH seconds of counting is ever unsaved). */
  flush() { this.store.save(); }

  /** Today's numbers and segments, from the splits files. */
  loadToday() {
    this.tot = this.store.dayTotals(this.day);
    this.segs = this.store.segments((d) => d === this.day).map(numSeg);
    const last = this.segs[this.segs.length - 1];   // after a restart: the project you were last on today
    if (!(this.lastProj && this.lastProj[1]) && last && last.client && last.client !== NO_PROJECT) this.lastProj = ['', last.client, last.project || ''];
  }

  /** Look at what main.js saw on screen and count. s = {exe, title, idle, own, windows: () => [[app, title], ...]} */
  poll(now, s) {
    this.settings.check();
    const st = this.settings.s;
    const apps = new Set(st.apps), stop = st.stop_after * 60;
    const map = { ...APPS, ...Object.fromEntries((st.custom_apps || []).map((a) => [a.exe, a.name])) };   // built-in + your own
    let fgApp = map[(s.exe || '').toLowerCase()];
    if (!apps.has(fgApp)) fgApp = null;
    const opened = fgApp || s.own ? [] : (s.windows ? s.windows(map) : []).filter((w) => apps.has(w[0]));
    const c = classify(fgApp, s.title, s.idle, opened, st.idle_after, stop);
    this.step(now, c, s.own && s.idle <= stop, s.idle > stop ? 'left' : 'none');
    const snap = this.writeLive(now);
    if (now - this.savedAt >= AUTOSAVE) this.saveDay(now);
    return snap;   // what live.json now says: the caller draws it without working it out again
  }

  // ---- segments
  command(cmd, now) {
    const name = String((cmd && cmd.name) || '').trim().slice(0, 60);
    const what = cmd && cmd.cmd;
    let changed = true;
    if (what === 'toggle') { this.toggle(); return; }
    if ((what === 'split' || what === 'end') && this.seg) {
      const s = this.seg;
      const row = { date: dayOf(s.start), start: iso(s.start), end: iso(now), name: s.name, client: s.client, project: s.project,
        ...Object.fromEntries(STATES.map((k) => [k, Math.round(s[k] * 10) / 10])) };
      this.store.addSegment(row);
      if (row.date === this.day) this.segs.push(row);
      this.seg = null;
    }
    if (what === 'split' && name) {
      this.seg = { name, start: now, client: '', project: '', ...zeros() };
      if (this.cur && this.cur[2] !== NO_PROJECT) [this.seg.client, this.seg.project] = [this.cur[2], this.cur[3]];
    } else if (what === 'rename' && name && this.seg) this.seg.name = name;
    else if (what === 'title') this.title = name || null;      // your own name for the title; empty = the project's
    else if (what === 'edit_running' && this.seg) {             // fix the running segment: name and/or times
      if (name) this.seg.name = name;
      for (const k of STATES) if (cmd[k] != null) this.seg[k] = Math.max(0, +cmd[k] || 0);
    } else if (what === 'set_total' && STATES.includes(cmd.state)) this.setTotal(cmd.state, Math.max(0, +cmd.value || 0), now);
    else if (what === 'edit_seg' || what === 'delete_seg' || what === 'insert_seg') this.editSegment(what, cmd, name);
    else if (what === 'set_plan' || what === 'set_budget' || what === 'set_pay') {   // for the project in front (or the last one open)
      const ap = this.activeProject();
      if (!ap) changed = false;
      else if (what === 'set_plan') {
        const t = cmd.template ? (this.settings.s.templates || []).find((x) => x.name === cmd.template) : null;
        this.store.setPlan(ap[0], ap[1], t ? t.splits : Array.isArray(cmd.splits) ? cmd.splits : null);
        this.joinPlan(ap);
      } else if (what === 'set_budget') {
        const sec = cmd.text != null ? runs.parseDuration(cmd.text) : Math.max(0, +cmd.seconds || 0);
        if (sec == null) changed = false; else this.store.setBudget(ap[0], ap[1], sec);
      } else {
        const pay = runs.parsePay(cmd.text, this.lastCurrency());
        if (pay == null) changed = false; else this.store.setPay(ap[0], ap[1], pay || null);
      }
    }
    else changed = what === 'split' || what === 'end';
    if (changed) this.saveDay(now);
  }

  /** Today's counter becomes `value`: the difference is saved as 'manual edit' time on the project you're on, so reports agree. */
  setTotal(st, value) {
    const diff = value - this.tot[st];
    if (Math.abs(diff) < 0.05) return;
    const [, client, project] = this.cur ? this.cur.slice(1) : this.lastProj;
    this.store.addTime(this.day, client || NO_PROJECT, project, 'manual edit', st, diff);
    this.tot[st] = value;
  }

  /** Change, delete or add one of today's finished segments (i = its place in today's list). A deleted one is kept
   *  in its splits file's "deleted" list, so nothing is lost. */
  editSegment(what, cmd, name) {
    let i = parseInt(cmd.i, 10);
    if (Number.isNaN(i)) return;
    if (what === 'insert_seg') {
      i = Math.max(0, Math.min(i, this.segs.length));
      const near = i > 0 ? this.segs[i - 1] : this.segs[0] || null;
      const start = near ? (i > 0 ? near.end : near.start) : '';
      this.segs.splice(i, 0, { date: this.day, start, end: start, name: name || 'Segment', client: near ? near.client : '',
        project: near ? near.project : '', ...Object.fromEntries(STATES.map((k) => [k, Math.round(Math.max(0, +cmd[k] || 0) * 10) / 10])) });
    } else if (i >= 0 && i < this.segs.length) {
      if (what === 'delete_seg') this.store.addDeleted(this.segs.splice(i, 1)[0]);
      else {
        const r = this.segs[i];
        if (name) r.name = name;
        for (const k of STATES) if (cmd[k] != null) r[k] = Math.round(Math.max(0, +cmd[k] || 0) * 10) / 10;
      }
    } else return;
    this.store.setDaySegments(this.day, this.segs);
  }

  /** Saves now (after a split or edit, at midnight and on closing). */
  saveDay(now) {
    this.savedAt = now;
    this.flush();
  }

  readCommands(now) {
    if (!fs.existsSync(this.cmdf)) return;
    const work = this.cmdf.replace(/\.txt$/, '.reading');
    let lines;
    try { fs.renameSync(this.cmdf, work); lines = fs.readFileSync(work, 'utf8').split(/\r?\n/); fs.unlinkSync(work); } catch { return; }
    for (const line of lines) {
      if (!line.trim()) continue;
      try { this.command(JSON.parse(line), now); } catch { /* a bad line */ }
    }
  }

  /** Segment names you've used, most recent first (for the quick picks). Re-read only when the file changes. */
  recentNames(n = 12) { return this.store.recentNames(n); }

  // ---- what the window and the Premiere panel show
  snapshot(now) {
    const [st, app, client, project] = this.cur || [null, '', '', ''];
    const [, lclient, lproject] = this.lastProj;
    const auto = project || lproject || (client === '' || client === NO_PROJECT ? '' : client) || lclient;
    return {
      updated: now, day: this.day, state: st, reason: st ? null : this.reason, hold: this.hold, owner: this.owner, app, client, project, totals: { ...this.tot },
      title: this.title || auto, title_custom: !!this.title, last_client: lclient,
      segment: this.seg ? { ...this.seg } : null,
      segments: this.segs.map((r, i) => ({ i, name: r.name, active: +r.active, idle: +r.idle, away: +r.away })).slice(-30),
      names: this.recentNames(), display: this.settings.display(), ...this.projectView(),
    };
  }

  /** Writes live.json and returns the snapshot it wrote. */
  writeLive(now) { const snap = this.snapshot(now); writeJson(this.livef, snap); return snap; }
}

const numSeg = (r) => ({ ...r, active: parseFloat(r.active) || 0, idle: parseFloat(r.idle) || 0, away: parseFloat(r.away) || 0 });
const segOut = (r) => ({ ...r, ...Object.fromEntries(STATES.map((k) => [k, num1(+r[k] || 0)])) });

/** The timer as a second window while another process is the tracker. */
class Remote {
  constructor(data) { this.data = data; }
  snapshot() { try { return JSON.parse(fs.readFileSync(path.join(this.data, 'live.json'), 'utf8')); } catch { return null; } }
  command(cmd) { fs.mkdirSync(this.data, { recursive: true }); fs.appendFileSync(path.join(this.data, 'commands.txt'), JSON.stringify(cmd) + '\n', 'utf8'); }
}

/** A counter as it is right now: the last saved value plus the time since, if that state is the current one. */
function shown(snap, key, now, seg) {
  const base = ((seg || snap.totals) || {})[key] || 0, age = now - snap.updated;
  return base + (snap.state === key && age < MAX_GAP ? Math.max(0, age) : 0);
}

/** CRC-32, for the lock name (zlib's CRC-32). */
function crc32(str) {
  let c, crc = 0xFFFFFFFF;
  for (const b of Buffer.from(str, 'utf8')) {
    c = (crc ^ b) & 0xFF;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/** Name of the "a tracker is running" lock, so only one tracker ever counts. */
function lockName(data, custom) {
  let name = 'Local\\fsg-work-timer';
  if (custom) name += '-' + crc32(path.win32.normalize(data).replace(/\\+$/, '').toLowerCase()).toString(16).padStart(8, '0');
  return name;
}

module.exports = {
  STATES, APPS, APP_ORDER, FIELDS, SEG_FIELDS, NO_PROJECT, MAX_GAP, FLUSH, AUTOSAVE,
  parseTitle, projectOf, clientOf, classify, isOwn, iso, dayOf, load, append, parseCsv, writeJson, clock, rowClock, hms,
  Tracker, Remote, shown, crc32, lockName,
};

'use strict';
// The work timer's counting. The app and the Premiere panel read and write the same Documents\work-timer folder.
// Nothing in here touches Windows itself: main.js looks at the screen and hands the result to Tracker.poll().
const fs = require('fs');
const path = require('path');
const { Store, convertCsv } = require('./splits');
const runs = require('./runs');
const TM = require('./timer');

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
const FLUSH = 5;          // changed splits files and the timer are saved at least this often (seconds)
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

/** Counts active / idle / away seconds (polled about once a second) into two places: the project files (by day, project
 *  and app, for reports) and the timer (what the clock shows, see timer.js). Segments, sub-splits, budget, pay and
 *  planned splits belong to the timer, so the project in front, midnight or a restart never change them. The only
 *  writer of the splits files and timer.json while it holds the lease; others send it commands through commands.txt
 *  and read its state from live.json. */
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
    this.lastProj = ['', '', ''];   // [app, client, project] last seen, so the title stays while you're away
    this.loadToday();
    this.cur = null;        // [state, app, client, project] right now, or null
    this.reason = 'none';   // why nothing counts: 'none' (no app open), 'left' (away from the PC), 'away_off', 'held'
    this.last = null;
    this.hold = null;       // you clicked the clock: 'pause' = nothing counts, 'run' = counts as active; null = automatic
    this.owner = null;      // the lease id of whoever runs this tracker (see lease.js), written into live.json
    this.auto = null;       // what the screen says, before your click
    this.savedAt = 0;
    this.flushedAt = now;
    this.tv = 0;            // goes up when the timer's segments or plan change (the run is worked out again)
    this.saver = new TM.Saver(data);
    let live = null;
    try { live = JSON.parse(fs.readFileSync(this.livef, 'utf8')); } catch { /* first run, or mid-write */ }
    const kept = TM.load(data, now);
    this.timer = kept || this.firstTimer(live, now);
    if (kept) this.catchUp(live, now);
    // a handover between the app and a panel (or a quick restart) keeps your start/pause; a long gap clears it
    if (live && ['pause', 'run'].includes(live.hold) && now - live.updated < 60) this.hold = live.hold;
    const tp = this.timer.project;
    if (tp && !this.lastProj[1]) this.lastProj = ['', tp.client, tp.project];
    this.saveTimer(now);
  }

  /** The running segment (kept in the timer). */
  get seg() { return this.timer.seg; }

  /** The first start with timers: the timer carries on from what the clock showed (today's time, today's segments, the
   *  segment that was running, the budget and pay of the project you were on), so nothing jumps. */
  firstTimer(live, now) {
    const t = TM.newTimer(now);
    const shown = live && live.day === this.day && live.totals ? live.totals : {};   // what the clock last showed (the splits files can be a few seconds behind)
    for (const k of STATES) t.totals[k] = Math.max(0, this.tot[k], +shown[k] || 0);
    t.name = live && live.title_custom && live.title ? String(live.title).slice(0, 60) : null;
    t.segments = this.segs.map((r) => { const s = TM.cleanSeg(r); this.store.updateSegment(r, s); return s; });
    if (live && live.segment) t.seg = TM.cleanRunning(live.segment, now);
    if (!this.lastProj[1] && live) {   // the project the clock was about
      const c = (live.segment && live.segment.client) || live.pclient || '', p = (live.segment && live.segment.client ? live.segment.project : live.pproject) || '';
      if (c && c !== NO_PROJECT) this.lastProj = ['', c, p];
    }
    const [, c, p] = this.lastProj;
    if (c && c !== NO_PROJECT) {
      this.bind(t, c, p);
      const doc = this.store.find(c, p);
      if (doc && doc.budget) t.budget = doc.budget;   // even with today's segments: the budget you had stays
      if (doc && doc.pay) t.pay = { ...doc.pay };
    }
    return t;
  }

  /** Time and segments counted while the timer wasn't being kept (by an older Work Timer or panel, or in the seconds
   *  between the last save of the timer and of the splits files) are added to it: the splits files are the record of
   *  everything counted, and the timer remembers how much of it it had already seen. */
  catchUp(live, now) {
    const t = this.timer, seen = t.seen;
    if (seen && seen.day <= this.day) {
      let d = seen.day;
      for (let n = 0; n < 62 && d <= this.day; n++) {
        const tot = d === this.day ? this.tot : this.store.dayTotals(d);
        for (const k of STATES) t.totals[k] += Math.max(0, tot[k] - (d === seen.day ? seen.totals[k] : 0));
        d = nextDay(d);
      }
    }
    const since = TM.iso(t.updated), have = new Set(t.segments.map((s) => `${s.start}|${s.name}`));
    let added = false;
    for (const r of this.store.segments((d) => d >= (seen ? seen.day : this.day))) {
      if (r.id || !(String(r.start) > since) || have.has(`${r.start}|${r.name}`)) continue;
      const s = TM.cleanSeg(r);
      t.segments.push(s); this.store.updateSegment(r, s); added = true;
    }
    if (added) t.segments.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    // a segment an older Work Timer started: it only kept it in live.json
    if (live && !live.timer_id && live.updated > t.updated && live.segment && live.segment.name) t.seg = TM.cleanRunning(live.segment, now);
  }

  /** The timer is about this project from now on (the first one it counts on): its title, and its planned splits if
   *  the timer has none yet. Time on other projects still counts (and goes into their own files). */
  bind(t, client, project) {
    t.project = { client, project };
    const doc = this.store.find(client, project);
    const fresh = !t.segments.length && !t.seg;
    if (doc && fresh && !t.plan && runs.planOf(doc)) t.plan = doc.plan.slice();
    if (doc && fresh && !t.budget && doc.budget) t.budget = doc.budget;   // a new timer on a project starts with its budget and pay
    if (doc && fresh && !t.pay && doc.pay) t.pay = { ...doc.pay };
    this.tv++;
  }

  // ---- counting
  /** One poll. c = classify(...) result or null; own = you're clicking/typing in the timer itself. */
  step(now, c, own = false, reason = 'none') {
    const gap = this.last == null ? 0 : Math.max(0, Math.min(now - this.last, MAX_GAP));
    this.last = now;
    this.readCommands(now);
    const t = this.timer;
    if (this.cur && gap) {             // the time since the last poll belongs to the state we were in
      const st = this.cur[0], seg = t.seg;
      this.tot[st] += gap;
      t.totals[st] += gap;
      if (seg) {
        seg[st] += gap;
        if (seg.sub) seg.sub[st] += gap;
        if (!seg.client && this.cur[2] !== NO_PROJECT) [seg.client, seg.project] = [this.cur[2], this.cur[3]];
      }
      this.store.addTime(this.day, this.cur[2], this.cur[3], this.cur[1], st, gap);   // into that project's splits file
      if (!t.project && this.cur[2] !== NO_PROJECT) this.bind(t, this.cur[2], this.cur[3]);
    }
    const d = dayOf(now);
    if (d !== this.day) {              // midnight: the day's own numbers start again (the timer carries on)
      this.flush(now);
      this.day = d; this.tot = zeros(); this.segs = [];
      if (this.hold === 'run') this.hold = null;   // a start you forgot doesn't run on into the next day
      this.saveTimer(now);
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
    if (now - this.flushedAt >= FLUSH) { this.flushedAt = now; this.flush(now); }
  }

  /** Your start/pause on top of what the screen says. Started: active time on the project in front, else the last one. */
  held(key) {
    if (this.hold === 'pause') { this.reason = 'held'; return null; }
    if (this.hold !== 'run' || (key && key[0] === 'active')) return key;
    if (key && key[2] !== NO_PROJECT) return ['active', ...key.slice(1)];
    const tp = this.timer.project;
    const [app, client, project] = this.lastProj[1] || !tp ? this.lastProj : ['', tp.client, tp.project];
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
    const st = this.settings.s, tpl = (st.templates || []).find((x) => x.name === st.template_default);
    if (!(tpl && tpl.splits.length && runs.shouldApplyTemplate(doc, APP_ORDER.includes(key[1])))) return;
    this.store.setPlan(key[2], key[3], tpl.splits);
    const t = this.timer, tp = t.project;
    if (tp && tp.client === doc.client && tp.project === doc.project && !t.plan && !t.segments.length && !t.seg) { t.plan = tpl.splits.slice(); this.tv++; }
  }

  /** The timer's segments as a splits doc, for the run view. */
  runDoc() { return { plan: this.timer.plan, days: [{ date: '', segments: this.timer.segments }] }; }

  /** A segment already running when you pick splits becomes the next planned split (keeping its time), so the run
   *  starts counting at once instead of the segment sitting outside it. */
  joinPlan() {
    const t = this.timer, plan = t.plan, seg = t.seg;
    if (!plan || !seg || plan.some((n) => runs.norm(n) === runs.norm(seg.name))) return;
    const pos = runs.position(plan, this.runDoc(), null);
    if (pos.next >= 0) seg.name = plan[pos.next];
  }

  /** The currency you used last, for pay typed without one. */
  lastCurrency() {
    if (this.timer.pay) return this.timer.pay.currency;
    let best = null;
    for (const d of this.store.docs()) if (d.pay && d.pay.currency && (!best || String(d.updated) > String(best.updated))) best = d;
    return best ? best.pay.currency : '$';
  }

  /** The project the timer is about (its own, else the one in front or the last one open), or null. */
  activeProject() {
    const tp = this.timer.project;
    if (tp) return [tp.client, tp.project];
    if (this.cur && this.cur[2] !== NO_PROJECT) return [this.cur[2], this.cur[3]];
    const [, c, p] = this.lastProj;
    return c ? [c, p] : null;
  }

  /** The run, budget and pay, all from the timer: the budget's "used" is the timer's own time, whatever was counted
   *  before the budget was set and whichever project was open. */
  timerView() {
    const t = this.timer, st = this.settings.s, tp = t.project;
    const out = { pclient: tp ? tp.client : '', pproject: tp ? tp.project : '', run: null, budget: null, pay: null, basis: st.pay_time, hasProject: true };
    if (t.plan) {
      const ck = `${this.store.segVersion || 0}|${this.tv}|${tp ? tp.client + '\u0000' + tp.project : ''}`;
      if (!this._comps || this._comps.k !== ck) this._comps = { k: ck, map: runs.comparisons(this.store.docs(), tp ? this.store.find(tp.client, tp.project) : null) };
      out.run = runs.runView(this.runDoc(), t.seg, this._comps.map, st.compare);
    }
    const used = st.pay_time === 'all' ? t.totals.active + t.totals.idle + t.totals.away : t.totals.active;
    if (t.budget) out.budget = { total: t.budget, used };
    if (t.pay) {
      const { amount, currency } = t.pay;
      out.pay = { amount, currency, used, actual: used >= 60 ? amount / (used / 3600) : null, planned: t.budget ? amount / (t.budget / 3600) : null };
    }
    return out;
  }

  /** Saves the splits files that changed and the timer (whole and safely; at most FLUSH seconds is ever unsaved). */
  flush(now = Date.now() / 1000) { this.store.save(); this.saveTimer(now); }

  /** Saves the timer, with how much of today's counted time it has seen (see catchUp). */
  saveTimer(now = Date.now() / 1000) {
    const t = this.timer;
    t.updated = now;
    t.seen = { day: this.day, totals: Object.fromEntries(STATES.map((k) => [k, Math.round(this.tot[k] * 10) / 10])) };
    try { this.saver.save(t, now); } catch (e) { console.error('timer save', e.message); }   // tried again at the next flush
  }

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

  // ---- segments and sub-splits
  startSeg(name, now) {
    const seg = { id: TM.rid(), name, start: now, client: '', project: '', ...zeros(), subs: [], sub: null };
    if (this.cur && this.cur[2] !== NO_PROJECT) [seg.client, seg.project] = [this.cur[2], this.cur[3]];
    this.timer.seg = seg;
    this.tv++;
  }
  /** Ends the running sub-split (it stays in its segment). */
  finishSub(now) {
    const seg = this.timer.seg, s = seg && seg.sub;
    if (!s) return;
    seg.subs.push(TM.cleanSub({ ...s, start: iso(s.start), end: iso(now) }));
    seg.sub = null;
    this.tv++;
  }
  /** Ends the running segment: into the timer's list and into its project's splits file. */
  finishSeg(now) {
    const t = this.timer, s = t.seg;
    if (!s) return;
    this.finishSub(now);
    const row = TM.cleanSeg({ ...s, date: dayOf(s.start), start: iso(s.start), end: iso(now) });
    this.store.addSegment(row);
    t.segments.push(row);
    if (row.date === this.day) this.segs.push(row);
    t.seg = null;
    this.tv++;
  }

  /** Puts another timer in place of this one. The one you leave is kept in timers\ first; if it can't be kept, nothing
   *  changes. Returns whether it changed. */
  replaceTimer(next, now) {
    this.finishSeg(now);
    try { TM.archive(this.data, this.timer, now); } catch (e) { console.error('timer archive', e.message); return false; }
    next.id = TM.rid();
    this.timer = next;
    this.hold = null;
    this._comps = null;
    this.tv++;
    if (!next.project && this.cur && this.cur[2] !== NO_PROJECT && next.totals.active + next.totals.idle + next.totals.away === 0) this.bind(next, this.cur[2], this.cur[3]);
    return true;
  }

  command(cmd, now) {
    const name = String((cmd && cmd.name) || '').trim().slice(0, 60);
    const what = cmd && cmd.cmd, t = this.timer;
    let changed = true;
    if (what === 'toggle') { this.toggle(); return; }
    if ((what === 'split' || what === 'end') && t.seg) this.finishSeg(now);
    if (what === 'split' && name) this.startSeg(name, now);
    else if (what === 'sub' && name) {                          // a sub-split inside the running segment
      if (!t.seg) this.startSeg(name, now);
      else { this.finishSub(now); t.seg.sub = { id: TM.rid(), name, start: now, ...zeros() }; this.tv++; }
    } else if (what === 'sub_end') { if (t.seg && t.seg.sub) this.finishSub(now); else changed = false; }
    else if (what === 'rename' && name && t.seg) { t.seg.name = name; this.tv++; }
    else if (what === 'title') t.name = name || null;          // your own name for the timer; empty = the project's
    else if (what === 'edit_running' && t.seg) {                // fix the running segment: name and/or times
      if (name) t.seg.name = name;
      for (const k of STATES) if (cmd[k] != null) t.seg[k] = Math.max(0, +cmd[k] || 0);
      this.tv++;
    } else if ((what === 'set_total' || what === 'set_time') && STATES.includes(cmd.state)) {
      const v = cmd.text != null ? runs.parseDuration(cmd.text) : Math.max(0, +cmd.value || 0);
      if (v == null) changed = false; else this.setTime(cmd.state, v);
    } else if (what === 'edit_seg' || what === 'delete_seg' || what === 'insert_seg') this.editSegment(what, cmd, name, now);
    else if (what === 'edit_sub' || what === 'delete_sub') this.editSub(what, cmd, name);
    else if (what === 'set_plan') {
      const tpl = cmd.template ? (this.settings.s.templates || []).find((x) => x.name === cmd.template) : null;
      const splits = tpl ? tpl.splits : Array.isArray(cmd.splits) ? cmd.splits : null;
      t.plan = splits && splits.length ? splits.map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 50) : null;
      if (t.project) this.store.setPlan(t.project.client, t.project.project, t.plan);   // the project's next timer starts with it too
      this.joinPlan();
      this.tv++;
    } else if (what === 'set_budget') {
      const sec = cmd.text != null ? runs.parseDuration(cmd.text) : Math.max(0, +cmd.seconds || 0);
      if (sec == null) changed = false;
      else { t.budget = Math.round(sec); if (t.project) this.store.setBudget(t.project.client, t.project.project, sec); }
    } else if (what === 'set_pay') {
      const pay = runs.parsePay(cmd.text, this.lastCurrency());
      if (pay == null) changed = false;
      else { t.pay = pay || null; if (t.project) this.store.setPay(t.project.client, t.project.project, pay || null); }
    } else if (what === 'new_timer') changed = this.replaceTimer(TM.newTimer(now, name || null), now);
    else if (what === 'load_timer' || what === 'restore_timer') {   // a saved timer (its contents), or one kept in timers\ (its file name)
      let next = null;
      try { next = what === 'load_timer' ? TM.cleanTimer(cmd.timer, now) : TM.readKept(this.data, cmd.file); } catch (e) { console.error('open timer', e.message); }
      changed = !!next && this.replaceTimer(next, now);
    } else changed = what === 'split' || what === 'end';
    if (changed) this.saveDay(now);
  }

  /** The timer's counter becomes `value` (Set time, or a double-click on the clock). The difference is also saved as
   *  'manual edit' time on the timer's project, so reports agree. */
  setTime(st, value) {
    const t = this.timer, diff = value - t.totals[st];
    if (Math.abs(diff) < 0.05) return;
    t.totals[st] = value;
    const p = this.activeProject();
    this.store.addTime(this.day, p ? p[0] : NO_PROJECT, p ? p[1] : '', 'manual edit', st, diff);
    this.tot[st] += diff;
  }

  /** Change, delete or add one of the timer's finished segments (i = its place in the timer's list). A deleted one is
   *  kept in its splits file's "deleted" list, so nothing is lost. */
  editSegment(what, cmd, name, now = Date.now() / 1000) {
    const list = this.timer.segments, tp = this.timer.project;
    let i = parseInt(cmd.i, 10);
    if (Number.isNaN(i)) return;
    if (what === 'insert_seg') {
      i = Math.max(0, Math.min(i, list.length));
      const near = i > 0 ? list[i - 1] : list[0] || null;
      const start = (near ? (i > 0 ? near.end : near.start) : '') || iso(now);
      const row = TM.cleanSeg({ date: start.slice(0, 10), start, end: start, name: name || 'Segment',
        client: near ? near.client : tp ? tp.client : '', project: near ? near.project : tp ? tp.project : '',
        ...Object.fromEntries(STATES.map((k) => [k, Math.max(0, +cmd[k] || 0)])) });
      list.splice(i, 0, row);
      this.store.addSegment(row);
    } else if (i >= 0 && i < list.length) {
      if (what === 'delete_seg') this.store.removeSegment(list.splice(i, 1)[0]);
      else {
        const r = list[i], before = { ...r };
        if (name) r.name = name;
        for (const k of STATES) if (cmd[k] != null) r[k] = Math.round(Math.max(0, +cmd[k] || 0) * 10) / 10;
        this.store.updateSegment(before, r);
      }
    } else return;
    this.tv++;
  }

  /** Rename, retime or delete a sub-split. i = its segment ('run' = the running one), j = its place ('run' = running). */
  editSub(what, cmd, name) {
    const t = this.timer, run = cmd.i === 'run';
    const seg = run ? t.seg : t.segments[parseInt(cmd.i, 10)];
    if (!seg) return;
    const before = run ? null : JSON.parse(JSON.stringify(seg));
    const fix = (s) => {
      if (name) s.name = name;
      for (const k of STATES) if (cmd[k] != null) s[k] = Math.round(Math.max(0, +cmd[k] || 0) * 10) / 10;
    };
    if (cmd.j === 'run') {
      if (!seg.sub) return;
      if (what === 'delete_sub') seg.sub = null; else fix(seg.sub);
    } else {
      const j = parseInt(cmd.j, 10);
      if (!(j >= 0 && j < seg.subs.length)) return;
      if (what === 'delete_sub') seg.subs.splice(j, 1); else fix(seg.subs[j]);
    }
    if (before) this.store.updateSegment(before, seg);
    this.tv++;
  }

  /** Saves now (after a split or edit, at midnight and on closing). */
  saveDay(now) {
    this.savedAt = now;
    this.flush(now);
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
    const t = this.timer, tp = t.project, seg = t.seg;
    const [st, app, client, project] = this.cur || [null, '', '', ''];
    const [, lclient, lproject] = this.lastProj;
    const auto = (tp && (tp.project || tp.client)) || project || lproject || (client === '' || client === NO_PROJECT ? '' : client) || lclient;
    const vals = (r) => ({ active: +r.active || 0, idle: +r.idle || 0, away: +r.away || 0 });
    return {
      updated: now, day: this.day, state: st, reason: st ? null : this.reason, hold: this.hold, owner: this.owner, app, client, project,
      totals: { ...t.totals }, today: { ...this.tot }, timer_id: t.id, timer_created: t.created,
      title: t.name || auto, title_custom: !!t.name, last_client: lclient,
      segment: seg ? { ...seg, subs: seg.subs.map((s, j) => ({ j, name: s.name, ...vals(s) })), sub: seg.sub ? { ...seg.sub } : null } : null,
      segments: t.segments.map((r, i) => ({ i, name: r.name, ...vals(r), subs: r.subs.map((s, j) => ({ j, name: s.name, ...vals(s) })) })).slice(-30),
      names: this.recentNames(), display: this.settings.display(), ...this.timerView(),
    };
  }

  /** Writes live.json and returns the snapshot it wrote. */
  writeLive(now) { const snap = this.snapshot(now); writeJson(this.livef, snap); return snap; }
}

/** The day after 'YYYY-MM-DD'. */
function nextDay(d) { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() + 1); return dayOf(x.getTime() / 1000); }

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

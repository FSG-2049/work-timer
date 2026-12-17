'use strict';
// Your times as splits files, one per project, like LiveSplit keeps one .lss per run:
//   <data>\projects\<Project> (<Client>).wtsplits
// Each is readable JSON: the project's split names, then one entry per day you worked on it (LiveSplit's attempts)
// holding all the time counted that day (by app and active/idle/away), its segments, and any you deleted.
// The timer saves them by itself (every few seconds and on every split or edit).
const fs = require('fs');
const path = require('path');

const STATES = ['active', 'idle', 'away'];
const FORMAT = 'work-timer-splits';
const EXT = '.wtsplits';
const NO_PROJECT = '(no project open)';
const MARKER = 'converted.json';   // in projects\: the old CSVs have been turned into splits files
const r1 = (x) => Math.round(x * 10) / 10;
const p2 = (n) => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
const zeros = () => ({ active: 0, idle: 0, away: 0 });
// start times are ISO strings: plain comparison sorts them the same as localeCompare, many times faster
const byStart = (a, b) => { const x = String(a.start), y = String(b.start); return x < y ? -1 : x > y ? 1 : 0; };

/** A file name Windows accepts, from the project and client. */
function fileName(client, project) {
  let n = project && client ? `${project} (${client})` : project || client || 'No project';
  if (client === NO_PROJECT && !project) n = 'No project';
  n = n.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/, '').trim().slice(0, 100) || 'Project';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) n = `_${n}`;
  return n;
}
const keyOf = (client, project) => `${(client || NO_PROJECT).toLowerCase()}\u0000${(project || '').toLowerCase()}`;
const clean = (client, project) => [client || NO_PROJECT, client ? project || '' : ''];

function newDoc(client, project, now) {
  return { format: FORMAT, version: 1, client, project, created: now, updated: now, splits: [], days: [] };
}
function readDoc(file) {
  const doc = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  if (!doc || doc.format !== FORMAT || !Array.isArray(doc.days)) throw new Error('not a Work Timer splits file');
  doc.splits = Array.isArray(doc.splits) ? doc.splits : [];
  doc.client = doc.client || NO_PROJECT; doc.project = doc.project || '';
  for (const d of doc.days) { d.time = d.time || {}; d.segments = d.segments || []; d.deleted = d.deleted || []; }
  return doc;
}

/** Write a file whole, safely: a temp file, then swap it in (retrying while OneDrive or a virus scanner holds it). */
function writeAtomic(file, text) {
  const tmp = `${file}.saving`;
  fs.writeFileSync(tmp, text, 'utf8');
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (i >= 8) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
      const until = Date.now() + 25 * (i + 1); while (Date.now() < until) { /* brief wait */ }
    }
  }
}

class Store {
  constructor(data) {
    this.data = data;
    this.dir = path.join(data, 'projects');
    this.files = new Map();   // key -> { file, doc, dirty }
    this.load();
  }

  load() {
    this.files.clear();
    let names = [];
    try { names = fs.readdirSync(this.dir).filter((n) => n.toLowerCase().endsWith(EXT)).sort(); } catch { return; }
    const groups = new Map();
    for (const n of names) {
      const file = path.join(this.dir, n);
      let doc;
      try { doc = readRetry(file); } catch { continue; }   // not ours or damaged: left alone
      const k = keyOf(doc.client, doc.project);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push({ file, doc });
    }
    for (const [k, list] of groups) {
      if (list.length === 1) { this.files.set(k, { ...list[0], dirty: false }); continue; }
      // Several files for one project (one couldn't be read once, so another was started; or a copy): all of it counts,
      // once. Copies of one file (same "created") keep the larger figure; files started separately are added up. The
      // others are folded into the one with the project's own file name and, once that's saved, renamed to .merged.
      const own = (fileName(list[0].doc.client === NO_PROJECT ? '' : list[0].doc.client, list[0].doc.project) + EXT).toLowerCase();
      const main = list.find((x) => path.basename(x.file).toLowerCase() === own) || [...list].sort((a, b) => a.file.length - b.file.length)[0];
      const byCreated = new Map();
      for (const x of [main, ...list.filter((y) => y !== main)]) {
        const c = String(x.doc.created || x.file);
        if (!byCreated.has(c)) byCreated.set(c, x.doc); else foldInto(byCreated.get(c), x.doc, true);
      }
      const [first, ...rest] = [...byCreated.values()];
      for (const d of rest) foldInto(first, d, false);
      this.files.set(k, { file: main.file, doc: first, dirty: true, retire: list.filter((y) => y !== main).map((y) => y.file) });
    }
  }

  /** The project's file (made the first time it's needed). */
  entry(client, project, now = stamp()) {
    [client, project] = clean(client, project);
    const k = keyOf(client, project);
    let e = this.files.get(k);
    if (!e) {
      const base = fileName(client, project);
      let file = path.join(this.dir, base + EXT);
      const used = new Set([...this.files.values()].map((x) => x.file.toLowerCase()));
      for (let i = 2; used.has(file.toLowerCase()) || fs.existsSync(file); i++) file = path.join(this.dir, `${base} ${i}${EXT}`);
      e = { file, doc: newDoc(client, project, now), dirty: true };
      this.files.set(k, e);
    }
    return e;
  }
  dayOf(e, date) {
    let d = e.doc.days.find((x) => x.date === date);
    if (!d) {
      d = { date, time: {}, segments: [], deleted: [] };
      e.doc.days.push(d);
      e.doc.days.sort((a, b) => a.date.localeCompare(b.date));
    }
    return d;
  }
  touch(e, segs = false) { e.dirty = true; e.doc.updated = stamp(); this.version = (this.version || 0) + 1; if (segs) this.segVersion = (this.segVersion || 0) + 1; }
  /** The project's file if it has one (never makes one). */
  find(client, project) { const e = this.files.get(keyOf(...clean(client, project))); return e ? e.doc : null; }
  /** The planned splits for a project (null takes the plan off, and it stays off). */
  setPlan(client, project, splits) {
    const e = this.entry(client, project);
    if (splits && splits.length) { e.doc.plan = splits.map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 50); delete e.doc.plan_off; }
    else { delete e.doc.plan; e.doc.plan_off = true; }
    this.touch(e, true);
  }
  /** What the project pays: {amount, currency}, or null to clear it. */
  setPay(client, project, pay) {
    const e = this.entry(client, project);
    if (pay && pay.amount > 0) e.doc.pay = { amount: pay.amount, currency: pay.currency || '$' }; else delete e.doc.pay;
    this.touch(e, true);
  }
  /** The project's time budget in seconds (0 = none). */
  setBudget(client, project, seconds) {
    const e = this.entry(client, project);
    if (seconds > 0) e.doc.budget = Math.round(seconds); else delete e.doc.budget;
    this.touch(e, true);
  }

  /** Time counted: `seconds` of `state` in `app` on `date`, for this client/project (can be negative: a correction). */
  addTime(date, client, project, app, state, seconds) {
    if (!seconds || !STATES.includes(state)) return;
    const e = this.entry(client, project), d = this.dayOf(e, date);
    const t = d.time[app || 'Other'] || (d.time[app || 'Other'] = zeros());
    t[state] = r1((t[state] || 0) + seconds);
    this.touch(e);
  }
  addSegment(row) {
    const e = this.entry(row.client, row.project), d = this.dayOf(e, row.date);
    d.segments.push(segOf(row));
    if (row.name && !e.doc.splits.includes(row.name)) e.doc.splits.push(row.name);
    this.touch(e, true);
  }
  /** A segment in its project's file: by its id, else by its start and name. */
  locate(row) {
    const e = this.files.get(keyOf(...clean(row.client, row.project)));
    const d = e && e.doc.days.find((x) => x.date === (row.date || String(row.start || '').slice(0, 10)));
    if (!d) return null;
    let i = row.id ? d.segments.findIndex((s) => s.id === row.id) : -1;
    if (i < 0) i = d.segments.findIndex((s) => s.start === row.start && s.name === row.name);
    return i < 0 ? null : { e, d, i };
  }
  /** A segment changed (name, times, sub-splits): changed in its file too (added if it isn't there). */
  updateSegment(before, after) {
    const f = this.locate(before);
    if (!f) { this.addSegment(after); return; }
    f.d.segments[f.i] = segOf(after);
    if (after.name && !f.e.doc.splits.includes(after.name)) f.e.doc.splits.push(after.name);
    this.touch(f.e, true);
  }
  /** A segment deleted: moved to its day's "deleted" list (kept, never thrown away). */
  removeSegment(row) {
    const f = this.locate(row);
    if (!f) { this.addDeleted(row); return; }
    const [s] = f.d.segments.splice(f.i, 1);
    f.d.deleted.push({ ...s, deleted: stamp() });
    this.touch(f.e, true);
  }
  addDeleted(row) {
    const e = this.entry(row.client, row.project), d = this.dayOf(e, row.date);
    d.deleted.push({ ...segOf(row), deleted: stamp() });
    this.touch(e, true);
  }
  /** Today's finished segments, as the timer has them now (after an edit, delete or insert). */
  setDaySegments(date, rows) {
    const groups = new Map();
    for (const r of rows) {
      const k = keyOf(...clean(r.client, r.project));
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    for (const [k, e] of this.files) {
      const d = e.doc.days.find((x) => x.date === date);
      if (!d && !groups.has(k)) continue;
      const day = d || this.dayOf(e, date), next = (groups.get(k) || []).map(segOf);
      if (JSON.stringify(day.segments) !== JSON.stringify(next)) { day.segments = next; this.touch(e, true); }
      for (const s of next) if (s.name && !e.doc.splits.includes(s.name)) e.doc.splits.push(s.name);
      groups.delete(k);
    }
    for (const g of groups.values()) for (const r of g) this.addSegment(r);
  }

  // ---- reading
  /** Every segment as a flat row (date, start, end, name, client, project, active, idle, away). */
  segments(filter = () => true) {
    const out = [];
    for (const { doc } of this.files.values()) for (const d of doc.days) if (filter(d.date))
      for (const s of d.segments) out.push({ date: d.date, ...s, client: doc.client === NO_PROJECT ? '' : doc.client, project: doc.project });
    return out.sort(byStart);
  }
  /** Every day's time as flat rows (date, app, client, project, state, seconds), the shape the reports use. */
  time(filter = () => true) {
    const out = [];
    for (const { doc } of this.files.values()) for (const d of doc.days) if (filter(d.date))
      for (const [app, t] of Object.entries(d.time)) for (const st of STATES) if (t[st])
        out.push({ date: d.date, app, client: doc.client, project: doc.project, state: st, seconds: t[st] });
    return out;
  }
  dayTotals(date) {
    const tot = zeros();
    for (const r of this.time((d) => d === date)) tot[r.state] += r.seconds;
    return tot;
  }
  /** Split names, most recently used first. */
  recentNames(n = 12) {   // asked every second: worked out again only when segments change (not on every counted second)
    const v = this.segVersion || 0;
    if (this._names && this._names.v === v && this._names.n === n) return this._names.list;
    // where each name was used last in the sorted list, then newest first
    const last = new Map(), all = this.segments();
    all.forEach((s, i) => { if (s.name) last.set(s.name, i); });
    const list = [...last].sort((a, b) => b[1] - a[1]).slice(0, n).map((x) => x[0]);
    this._names = { v, n, list };
    return list;
  }
  docs() { return [...this.files.values()].map((e) => e.doc); }
  hasData() { return this.files.size > 0; }

  // ---- saving
  save() {
    let n = 0;
    for (const e of this.files.values()) {
      if (!e.dirty) continue;
      try {
        fs.mkdirSync(this.dir, { recursive: true });
        writeAtomic(e.file, JSON.stringify(e.doc, null, 1) + '\n');
        e.dirty = false; n++;
        for (const f of e.retire || []) {   // folded into this file: renamed, not deleted
          try { fs.renameSync(f, fs.existsSync(`${f}.merged`) ? `${f}.${Date.now()}.merged` : `${f}.merged`); } catch (err) { console.error('retire', f, err.message); }
        }
        e.retire = null;
      } catch (err) { console.error('save', e.file, err.message); }   // stays dirty: tried again next time
    }
    return n;
  }

  // ---- bringing data in (import, another folder, the old CSVs)
  /** Merges other splits docs in. Segments already here (same start and name) are skipped. For a day's time, the larger
   *  figure is kept per app and state: importing a backup twice, or an older one, never counts anything twice.
   *  Returns { segments, days } added (days = day/app/state figures that grew). With dry=true nothing changes. */
  merge(docs, dry = false) {
    const res = { segments: 0, time: 0, skipped: 0, from: null, to: null };
    const sim = dry ? new Map() : null;   // key -> doc copy for a dry run
    for (const src of docs) {
      const [client, project] = clean(src.client === NO_PROJECT ? '' : src.client, src.project);
      let e;
      if (dry) {
        const k = keyOf(client, project);
        if (!sim.has(k)) { const have = this.files.get(k); sim.set(k, { doc: have ? JSON.parse(JSON.stringify(have.doc)) : newDoc(client, project, '') }); }
        e = sim.get(k);
      } else e = this.entry(client, project);
      for (const sd of src.days || []) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(sd.date || '')) continue;
        const d = this.dayOf(e, sd.date);
        let changed = false;
        for (const [app, t] of Object.entries(sd.time || {})) {
          const mine = d.time[app] || (d.time[app] = zeros());
          for (const st of STATES) {
            const v = +t[st] || 0;
            if (Math.abs(v) > Math.abs(mine[st] || 0) + 0.05) { mine[st] = r1(v); changed = true; res.time++; }
          }
          if (!STATES.some((st) => mine[st])) delete d.time[app];
        }
        const have = new Set(d.segments.map((s) => `${s.start}|${s.name}`));
        for (const s of sd.segments || []) {
          const k = `${s.start}|${s.name}`;
          if (have.has(k)) { res.skipped++; continue; }
          have.add(k); d.segments.push(segOf(s)); res.segments++; changed = true;
          if (s.name && !e.doc.splits.includes(s.name)) e.doc.splits.push(s.name);
        }
        if (!dry && !e.doc.plan && !e.doc.plan_off && Array.isArray(src.plan)) e.doc.plan = src.plan.slice(0, 50);   // a plan comes along
        if (!dry && !e.doc.budget && src.budget > 0) e.doc.budget = src.budget;
        if (!dry && !e.doc.pay && src.pay && src.pay.amount > 0) e.doc.pay = { amount: +src.pay.amount, currency: String(src.pay.currency || '$') };
        d.segments.sort((a, b) => String(a.start).localeCompare(String(b.start)));
        const del = new Set(d.deleted.map((s) => `${s.start}|${s.name}`));
        for (const s of sd.deleted || []) if (!del.has(`${s.start}|${s.name}`)) { d.deleted.push(s); changed = true; }
        if (changed) {
          if (!res.from || sd.date < res.from) res.from = sd.date;
          if (!res.to || sd.date > res.to) res.to = sd.date;
          if (!dry) this.touch(e, true);
        }
        if (!d.segments.length && !Object.keys(d.time).length && !d.deleted.length) e.doc.days = e.doc.days.filter((x) => x !== d);
      }
      if (!dry && !e.doc.days.length && !e.doc.splits.length) this.files.delete(keyOf(client, project));
    }
    return res;
  }
}

const times = (r) => Object.fromEntries(STATES.map((k) => [k, r1(Math.max(0, parseFloat(r[k]) || 0))]));
/** A segment as it's kept in a splits file. id and sub-splits only when it has them (older files have neither). */
const segOf = (r) => {
  const s = { name: String(r.name || '').slice(0, 60), start: r.start || '', end: r.end || '', ...times(r) };
  if (r.id) s.id = String(r.id).slice(0, 20);
  if (Array.isArray(r.subs) && r.subs.length) s.subs = r.subs.slice(0, 100).map((x) => ({ name: String(x.name || '').slice(0, 60), start: x.start || '', end: x.end || '', ...times(x) }));
  return s;
};

/** Reads a splits file, trying again for a moment if something (OneDrive, a virus scanner) holds it. */
function readRetry(file) {
  for (let i = 0; ; i++) {
    try { return readDoc(file); } catch (e) {
      if (i >= 4 || !(e && /EBUSY|EPERM|EACCES/.test(e.code || ''))) throw e;
      const until = Date.now() + 40 * (i + 1); while (Date.now() < until) { /* brief wait */ }
    }
  }
}

/** One project's file folded into another: a copy keeps the larger figure, a file started separately holds other time,
 *  so its time is added. Segments are joined, repeats skipped. */
function foldInto(into, from, copy) {
  for (const sd of from.days || []) {
    let d = into.days.find((x) => x.date === sd.date);
    if (!d) { d = { date: sd.date, time: {}, segments: [], deleted: [] }; into.days.push(d); }
    for (const [app, t] of Object.entries(sd.time || {})) {
      const mine = d.time[app] || (d.time[app] = zeros());
      for (const st of STATES) { const v = +t[st] || 0; mine[st] = r1(copy ? Math.max(mine[st] || 0, v) : (mine[st] || 0) + v); }
    }
    const have = new Set(d.segments.map((s) => s.id || `${s.start}|${s.name}`));
    for (const s of sd.segments || []) if (!have.has(s.id || `${s.start}|${s.name}`)) d.segments.push(s);
    const del = new Set(d.deleted.map((s) => `${s.start}|${s.name}`));
    for (const s of sd.deleted || []) if (!del.has(`${s.start}|${s.name}`)) d.deleted.push(s);
    d.segments.sort(byStart);
  }
  into.days.sort((a, b) => a.date.localeCompare(b.date));
  for (const n of from.splits || []) if (!into.splits.includes(n)) into.splits.push(n);
  if (!into.plan && !into.plan_off && Array.isArray(from.plan)) into.plan = from.plan;
  if (!into.budget && from.budget) into.budget = from.budget;
  if (!into.pay && from.pay) into.pay = from.pay;
}

/** Flat rows (the old CSV shape, or an export) as splits docs, ready to merge. */
function docsFromRows(segments = [], time = [], deleted = []) {
  const docs = new Map();
  const get = (client, project) => {
    [client, project] = clean(client, project);
    const k = keyOf(client, project);
    if (!docs.has(k)) docs.set(k, newDoc(client, project, ''));
    return docs.get(k);
  };
  const day = (doc, date) => {
    let d = doc.days.find((x) => x.date === date);
    if (!d) { d = { date, time: {}, segments: [], deleted: [] }; doc.days.push(d); }
    return d;
  };
  for (const r of time) {
    const date = String(r.date || r.time || '').slice(0, 10), st = STATES.includes(r.state) ? r.state : 'active', s = parseFloat(r.seconds);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(s)) continue;
    const d = day(get(r.client, r.project), date), app = r.app || 'Other';
    const t = d.time[app] || (d.time[app] = zeros());
    t[st] = (t[st] || 0) + s;
  }
  for (const r of segments) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date || '') || !String(r.name || '').trim()) continue;
    const doc = get(r.client, r.project);
    day(doc, r.date).segments.push(segOf(r));
    if (!doc.splits.includes(r.name)) doc.splits.push(r.name);
  }
  for (const r of deleted) if (/^\d{4}-\d{2}-\d{2}$/.test(r.date || '')) day(get(r.client, r.project), r.date).deleted.push(segOf(r));
  for (const doc of docs.values()) {
    doc.days.sort((a, b) => a.date.localeCompare(b.date));
    for (const d of doc.days) {
      for (const t of Object.values(d.time)) for (const st of STATES) t[st] = r1(t[st]);
      d.segments.sort((a, b) => String(a.start).localeCompare(String(b.start)));
    }
  }
  return [...docs.values()];
}

/** First start after the update: the old time.csv / segments.csv become splits files (once; the CSVs are left as they are). */
function convertCsv(data, store, loadCsv) {
  const marker = path.join(store.dir, MARKER);
  if (fs.existsSync(marker)) return null;
  const f = (n) => path.join(data, n);
  if (!['time.csv', 'segments.csv'].some((n) => fs.existsSync(f(n)))) return null;
  const time = loadCsv(f('time.csv')), segs = loadCsv(f('segments.csv')), del = loadCsv(f('segments-deleted.csv'));
  const res = store.merge(docsFromRows(segs, time, del));
  store.save();
  fs.mkdirSync(store.dir, { recursive: true });
  fs.writeFileSync(marker, JSON.stringify({ converted: stamp(), from: ['time.csv', 'segments.csv', 'segments-deleted.csv'],
    rows: { time: time.length, segments: segs.length, deleted: del.length },
    note: 'Your old CSV files were turned into these splits files once. The CSVs are kept as they were and no longer written.' }, null, 1));
  return res;
}

module.exports = { Store, FORMAT, EXT, NO_PROJECT, STATES, fileName, readDoc, docsFromRows, convertCsv, writeAtomic };

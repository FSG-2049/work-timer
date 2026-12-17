'use strict';
// The timer: what the big clock shows. It belongs to no day and to no project in front: it counts whenever the tracker
// counts, keeps its own segments (with sub-splits), budget, pay and planned splits, and only goes back to 0 when you
// say so (New timer) or open another one. Opening, closing or switching projects, midnight, a restart, a crash or a
// handover between the app and the Premiere panel never reset it.
//
// Kept as <data>\timer.json, written whole and safely every few seconds and after every change, with a copy no more
// than a minute old in timer.json.bak. Timers you leave (New timer, opening another) are kept in <data>\timers\, so
// none is ever lost; Save timer / Open timer write and read the same format (.wttimer).
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('./splits');

const STATES = ['active', 'idle', 'away'];
const FORMAT = 'work-timer-timer';
const EXT = '.wttimer';
const KEEP = 60;          // timers kept in timers\
const BAK_EVERY = 60;     // seconds between copies to timer.json.bak
const zeros = () => ({ active: 0, idle: 0, away: 0 });
const r1 = (x) => Math.round(x * 10) / 10;
const num = (x) => { const v = parseFloat(x); return Number.isFinite(v) ? Math.max(0, v) : 0; };
const str = (x, n = 60) => String(x == null ? '' : x).trim().slice(0, n);
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const p2 = (n) => String(n).padStart(2, '0');
const iso = (ts) => {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
};

function newTimer(now, name = null) {
  return { format: FORMAT, version: 1, id: rid(), name, created: now, updated: now, totals: zeros(), segments: [], seg: null,
    budget: 0, pay: null, plan: null, project: null, seen: null };
}

const times = (s, round) => Object.fromEntries(STATES.map((k) => [k, round ? r1(num(s && s[k])) : num(s && s[k])]));
/** A finished sub-split. */
const cleanSub = (s) => ({ id: str(s.id, 20) || rid(), name: str(s.name) || 'Sub-split', start: str(s.start, 25), end: str(s.end, 25), ...times(s, true) });
/** A finished segment: where it is in the splits files (date, client, project), its times and its sub-splits. */
function cleanSeg(s) {
  return { id: str(s.id, 20) || rid(), name: str(s.name) || 'Segment', date: /^\d{4}-\d{2}-\d{2}$/.test(s.date || '') ? s.date : String(s.start || '').slice(0, 10),
    start: str(s.start, 25), end: str(s.end, 25), client: str(s.client, 200), project: str(s.project, 200), ...times(s, true),
    subs: Array.isArray(s.subs) ? s.subs.filter((x) => x && typeof x === 'object').slice(0, 100).map(cleanSub) : [] };
}
/** The running segment (start is a time in seconds) and its running sub-split, if any. */
function cleanRunning(s, now) {
  if (!s || typeof s !== 'object' || !str(s.name)) return null;
  const start = Number.isFinite(+s.start) && +s.start > 0 ? +s.start : now;
  const sub = s.sub && typeof s.sub === 'object' && str(s.sub.name)
    ? { id: str(s.sub.id, 20) || rid(), name: str(s.sub.name), start: Number.isFinite(+s.sub.start) && +s.sub.start > 0 ? +s.sub.start : start, ...times(s.sub) } : null;
  return { id: str(s.id, 20) || rid(), name: str(s.name), start, client: str(s.client, 200), project: str(s.project, 200), ...times(s),
    subs: Array.isArray(s.subs) ? s.subs.filter((x) => x && typeof x === 'object').slice(0, 100).map(cleanSub) : [], sub };
}

/** A timer as read from a file (ours, a saved one, or one you picked): anything missing or broken gets a safe value. */
function cleanTimer(raw, now = Date.now() / 1000) {
  if (!raw || typeof raw !== 'object' || raw.format !== FORMAT) throw new Error('Not a Work Timer timer file.');
  const t = newTimer(now);
  t.id = str(raw.id, 20) || t.id;
  t.name = str(raw.name) || null;
  t.created = +raw.created > 0 ? +raw.created : now;
  t.updated = +raw.updated > 0 ? +raw.updated : now;
  t.totals = times(raw.totals);
  t.segments = Array.isArray(raw.segments) ? raw.segments.filter((x) => x && typeof x === 'object').slice(-2000).map(cleanSeg) : [];
  t.seg = cleanRunning(raw.seg, now);
  t.budget = num(raw.budget) ? Math.round(num(raw.budget)) : 0;
  t.pay = raw.pay && num(raw.pay.amount) > 0 ? { amount: Math.round(num(raw.pay.amount) * 100) / 100, currency: str(raw.pay.currency, 3) || '$' } : null;
  t.plan = Array.isArray(raw.plan) && raw.plan.length ? raw.plan.map((x) => str(x)).filter(Boolean).slice(0, 50) : null;
  if (t.plan && !t.plan.length) t.plan = null;
  t.project = raw.project && str(raw.project.client, 200) ? { client: str(raw.project.client, 200), project: str(raw.project.project, 200) } : null;
  t.seen = raw.seen && /^\d{4}-\d{2}-\d{2}$/.test(raw.seen.day || '') ? { day: raw.seen.day, totals: times(raw.seen.totals) } : null;
  return t;
}

const file = (data) => path.join(data, 'timer.json');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));

const locked = (e) => !!(e && /EBUSY|EPERM|EACCES|EMFILE/.test(e.code || ''));
/** Reads a timer file. null if it isn't there or is damaged; throws if something holds it (try again later). */
function readTimer(f, now) {
  let last = null;
  for (let i = 0; i < 4; i++) {   // a virus scanner or OneDrive holding it a moment
    try { return cleanTimer(readJson(f), now); } catch (e) {
      if (e && e.code === 'ENOENT') return null;
      if (!locked(e)) return null;   // damaged, or not a timer
      last = e;
      const until = Date.now() + 40 * (i + 1); while (Date.now() < until) { /* brief wait */ }
    }
  }
  throw last;
}

/** The current timer, or null if there is none yet. A damaged timer.json falls back to the copy in timer.json.bak and
 *  is moved aside (timer.broken-….json), never written over. A file that something holds (OneDrive, a virus scanner)
 *  is not damaged: this throws, and the tracker tries again a second later, so the timer is never started again from
 *  nothing. readOnly: change nothing on disk (for a window that isn't counting). */
function load(data, now = Date.now() / 1000, readOnly = false) {
  const f = file(data);
  if (!fs.existsSync(f) && !fs.existsSync(`${f}.bak`)) return null;
  const t = readTimer(f, now);
  if (t) return t;
  const bak = readTimer(`${f}.bak`, now);
  if (!readOnly && fs.existsSync(f)) fs.renameSync(f, path.join(data, `timer.broken-${iso(now).replace(/[:T]/g, '')}.json`));   // if this fails, don't go on
  return bak;
}

/** Writes the timer (if it changed); every BAK_EVERY seconds the same text also goes to timer.json.bak. */
class Saver {
  constructor(data) { this.data = data; this.last = ''; this.bakAt = 0; }
  save(timer, now = Date.now() / 1000) {
    const text = JSON.stringify(timer, null, 1) + '\n';
    if (text === this.last) return false;
    fs.mkdirSync(this.data, { recursive: true });
    writeAtomic(file(this.data), text);
    this.last = text;
    if (now - this.bakAt >= BAK_EVERY) { try { writeAtomic(`${file(this.data)}.bak`, text); this.bakAt = now; } catch (e) { /* next time */ } }
    return true;
  }
}

/** What to call a timer in lists and file names. */
const label = (t) => t.name || (t.project && (t.project.project || t.project.client)) || 'Timer';
const safeName = (s) => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/, '').trim().slice(0, 80) || 'Timer';

/** Keeps a timer you're leaving in timers\ (the newest KEEP are kept). Returns its file. Empty timers aren't kept. */
function archive(data, timer, now = Date.now() / 1000) {
  const tot = timer.totals.active + timer.totals.idle + timer.totals.away;
  if (tot < 1 && !timer.segments.length && !timer.seg) return null;
  const dir = path.join(data, 'timers');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${iso(now).replace('T', ' ').replace(/:/g, '')} ${safeName(label(timer))}${EXT}`);
  writeAtomic(f, JSON.stringify({ ...timer, updated: now }, null, 1) + '\n');
  try {
    const old = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith(EXT)).sort();
    for (const n of old.slice(0, Math.max(0, old.length - KEEP))) fs.unlinkSync(path.join(dir, n));
  } catch (e) { /* tidy next time */ }
  return f;
}

/** The timers kept in timers\, newest first: { file, name, totals, segments, updated }. */
function recent(data, n = 10) {
  const dir = path.join(data, 'timers');
  let names = [];
  try { names = fs.readdirSync(dir).filter((x) => x.toLowerCase().endsWith(EXT)).sort().reverse(); } catch (e) { return []; }
  const out = [];
  for (const name of names) {
    if (out.length >= n) break;
    try {
      const t = cleanTimer(readJson(path.join(dir, name)));
      out.push({ file: name, name: label(t), totals: t.totals, segments: t.segments.length, updated: t.updated });
    } catch (e) { /* not one of ours */ }
  }
  return out;
}

/** One kept timer, by its file name in timers\ (nothing outside that folder). */
function readKept(data, name) {
  const dir = path.join(data, 'timers'), f = path.join(dir, path.basename(String(name || '')));
  if (!f.toLowerCase().endsWith(EXT)) throw new Error('Not a timer file.');
  return cleanTimer(readJson(f));
}

/** A timer for Save timer… (the running segment stays running when it's opened again). */
const toFile = (timer) => JSON.stringify(timer, null, 1) + '\n';
/** A timer from a file you picked. */
function fromFile(text, now = Date.now() / 1000) {
  let raw;
  try { raw = JSON.parse(String(text).replace(/^﻿/, '')); } catch (e) { throw new Error('That file isn\'t a Work Timer timer.'); }
  return cleanTimer(raw, now);
}

module.exports = { FORMAT, EXT, STATES, newTimer, cleanTimer, cleanSeg, cleanSub, cleanRunning, load, Saver, archive, recent, readKept,
  toFile, fromFile, label, rid, iso, file };

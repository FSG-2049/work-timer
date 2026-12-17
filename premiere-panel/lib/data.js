'use strict';
// Your data, in and out: export (Excel CSV, a full JSON backup, or a LiveSplit .lss), import (merge a splits file, backup or
// CSV in, skipping what's already there), the daily backup zip, and moving to another folder. Your times live in the
// splits files (src/splits.js); a folder that still has only the old CSVs is read through them.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const core = require('./core');
const SP = require('./splits');

const STATES = core.STATES;
const p2 = (n) => String(n).padStart(2, '0');
const RANGES = ['today', 'week', 'month', 'all'];

// ------------------------------------------------------------------ what's in a range
function inRange(range, now) {
  const today = core.dayOf(now);
  if (range === 'today') return (d) => d === today;
  if (range === 'week') { const from = core.dayOf(now - 6 * 86400); return (d) => d >= from && d <= today; }
  if (range === 'month') return (d) => d.startsWith(today.slice(0, 7));
  return () => true;
}
function rangeLabel(range, now) {
  const d = new Date(now * 1000);
  if (range === 'today') return core.dayOf(now);
  if (range === 'week') return `${core.dayOf(now - 6 * 86400)} to ${core.dayOf(now)}`;
  if (range === 'month') return `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getMonth()]} ${d.getFullYear()}`;
  return 'All time';
}

const csvOf = (dir) => ({ time: core.load(path.join(dir, 'time.csv')), segments: core.load(path.join(dir, 'segments.csv')),
  deleted: core.load(path.join(dir, 'segments-deleted.csv')) });
const converted = (dir) => fs.existsSync(path.join(dir, 'projects', 'converted.json'));
const hasCsv = (dir) => ['time.csv', 'segments.csv'].some((n) => fs.existsSync(path.join(dir, n)));

/** Everything in a folder, as a Store: its splits files, plus the old CSVs if they haven't been converted yet
 *  (merged in memory only; nothing is written until you save). */
function readAll(dir) {
  const st = new SP.Store(dir);
  if (!converted(dir) && hasCsv(dir)) { const c = csvOf(dir); st.merge(SP.docsFromRows(c.segments, c.time, c.deleted)); }
  return st;
}
const storeOf = (x) => (typeof x === 'string' ? readAll(x) : x);

function collect(data, range, now) {
  const ok = inRange(range, now), st = storeOf(data);
  return { store: st, ok, segments: st.segments(ok), time: st.time(ok) };
}

// ------------------------------------------------------------------ export
const csvField = (v) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (rows, fields) => [fields.join(','), ...rows.map((r) => fields.map((k) => csvField(r[k])).join(','))].join('\r\n') + '\r\n';

/** {text, count, ext, name}: the file to save. format: 'csv' (segments, opens in Excel), 'json' (everything), 'lss' (LiveSplit). */
function exportData(data, range, format, now = Date.now() / 1000) {
  const { segments, time, store, ok } = collect(data, range, now);
  const stamp = `${range === 'all' ? 'everything' : range}-${core.dayOf(now)}`;
  if (format === 'json') {
    // version 2: the splits files themselves (only the days in the range)
    const projects = store.docs().map((d) => ({ ...d, days: d.days.filter((x) => ok(x.date)) })).filter((d) => d.days.length);
    const obj = { app: 'Work Timer', kind: 'backup', version: 2, exported: core.iso(now), range: rangeLabel(range, now), projects };
    return { text: JSON.stringify(obj, null, 1), count: segments.length, ext: 'json', name: `work-timer-${stamp}.json` };
  }
  if (format === 'lss') return { text: lss(segments, rangeLabel(range, now)), count: segments.length, ext: 'lss', name: `work-timer-${stamp}.lss` };
  // CSV with a byte-order mark, so Excel reads names with accents right; the same columns import back in
  return { text: '﻿' + csv(segments, core.SEG_FIELDS), count: segments.length, ext: 'csv', name: `work-timer-${stamp}.csv` };
}

// LiveSplit: each day is an attempt, each segment name is a split. Its times are your active time; the
// "Personal Best" splits are your average per segment, and the best segment is your quickest day for it.
function lssTime(sec) {
  sec = Math.max(0, sec);
  const days = Math.floor(sec / 86400), rest = sec - days * 86400;
  const h = Math.floor(rest / 3600), m = Math.floor(rest / 60) % 60, s = rest % 60;
  const frac = s.toFixed(7).padStart(10, '0');
  return `${days ? days + '.' : ''}${p2(h)}:${p2(m)}:${frac}`;
}
function lssDate(isoLocal) {   // LiveSplit wants UTC, MM/dd/yyyy HH:mm:ss
  const d = new Date(isoLocal);
  if (Number.isNaN(d.getTime())) return '';
  return `${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())}/${d.getUTCFullYear()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
}
const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

function lss(segments, label) {
  const names = [], days = new Map();   // day -> {name -> active seconds}, plus first start / last end
  for (const r of segments) {
    if (!names.includes(r.name)) names.push(r.name);
    if (!days.has(r.date)) days.set(r.date, { per: new Map(), start: r.start, end: r.end || r.start });
    const d = days.get(r.date);
    d.per.set(r.name, (d.per.get(r.name) || 0) + (parseFloat(r.active) || 0));
    if (r.start && r.start < d.start) d.start = r.start;
    if (r.end && r.end > d.end) d.end = r.end;
  }
  const order = [...days.keys()].sort();
  const attempts = order.map((day, i) => {
    const d = days.get(day), total = [...d.per.values()].reduce((a, b) => a + b, 0);
    return `    <Attempt id="${i + 1}" started="${lssDate(d.start)}" isStartedSynced="True" ended="${lssDate(d.end)}" isEndedSynced="True">\n      <RealTime>${lssTime(total)}</RealTime>\n    </Attempt>`;
  });
  let cum = 0;
  const segs = names.map((name) => {
    const per = order.map((day, i) => [i + 1, days.get(day).per.get(name)]).filter(([, v]) => v != null);
    const avg = per.reduce((a, [, v]) => a + v, 0) / Math.max(1, per.length);
    const best = Math.min(...per.map(([, v]) => v));
    cum += avg;
    return `    <Segment>\n      <Name>${xml(name)}</Name>\n      <Icon />\n      <SplitTimes>\n        <SplitTime name="Personal Best">\n          <RealTime>${lssTime(cum)}</RealTime>\n        </SplitTime>\n      </SplitTimes>\n`
      + `      <BestSegmentTime>\n        <RealTime>${lssTime(best)}</RealTime>\n      </BestSegmentTime>\n      <SegmentHistory>\n`
      + per.map(([id, v]) => `        <Time id="${id}">\n          <RealTime>${lssTime(v)}</RealTime>\n        </Time>`).join('\n') + (per.length ? '\n' : '')
      + '      </SegmentHistory>\n    </Segment>';
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Run version="1.7.0">\n  <GameIcon />\n  <GameName>Work Timer</GameName>\n  <CategoryName>${xml(label)}</CategoryName>\n`
    + '  <LayoutPath>\n  </LayoutPath>\n  <Metadata>\n    <Run id="" />\n    <Platform usesEmulator="False">\n    </Platform>\n    <Region>\n    </Region>\n    <Variables />\n  </Metadata>\n'
    + `  <Offset>00:00:00</Offset>\n  <AttemptCount>${order.length}</AttemptCount>\n  <AttemptHistory>\n${attempts.join('\n')}${attempts.length ? '\n' : ''}  </AttemptHistory>\n`
    + `  <Segments>\n${segs.join('\n')}${segs.length ? '\n' : ''}  </Segments>\n  <AutoSplitterSettings />\n</Run>\n`;
}

// ------------------------------------------------------------------ import
const DAY_RX = /^\d{4}-\d{2}-\d{2}$/;
const num = (v) => { const x = parseFloat(v); return Number.isFinite(x) && x >= 0 ? x : null; };

function cleanSeg(r) {
  if (!r || !DAY_RX.test(String(r.date || '')) || !String(r.name || '').trim()) return null;
  const out = { date: r.date, start: String(r.start || ''), end: String(r.end || ''), name: String(r.name).trim().slice(0, 60),
    client: String(r.client || ''), project: String(r.project || '') };
  for (const k of STATES) { const v = num(r[k] == null || r[k] === '' ? 0 : r[k]); if (v == null) return null; out[k] = v.toFixed(1); }
  return out;
}
function cleanTime(r) {
  if (!r || !/^\d{4}-\d{2}-\d{2}T/.test(String(r.time || '')) || !STATES.includes(r.state)) return null;
  const s = parseFloat(r.seconds);
  if (!Number.isFinite(s)) return null;     // manual-edit rows can be negative: keep them
  return { time: r.time, seconds: s.toFixed(1), app: String(r.app || ''), client: String(r.client || ''), project: String(r.project || ''), state: r.state };
}

/** Read a file you picked and work out what importing it would add. Nothing is written.
 *  Takes a splits file (.wtsplits), a backup (JSON, old or new), or a CSV (an export, segments.csv or time.csv). */
function planImport(target, text, fileName = '') {
  text = String(text || '').replace(/^\uFEFF/, '');
  let docs, kind, invalid = 0;
  const fromRows = (segs, times) => {
    const s = [], t = [];
    for (const raw of segs) { const r = cleanSeg(raw); if (r) s.push(r); else invalid++; }
    for (const raw of times) { const r = cleanTime(raw); if (r) t.push(r); else invalid++; }
    return SP.docsFromRows(s, t);
  };
  if (/^\s*[{[]/.test(text)) {
    let obj;
    try { obj = JSON.parse(text); } catch { throw new Error("Couldn't read this file."); }
    if (obj && obj.format === SP.FORMAT) { docs = [obj]; kind = `the splits file for ${obj.project || obj.client || 'a project'}`; }
    else if (obj && Array.isArray(obj.projects)) { docs = obj.projects.filter((d) => d && d.format === SP.FORMAT); kind = 'a Work Timer backup'; }
    else if (obj && (Array.isArray(obj.segments) || Array.isArray(obj.time))) { docs = fromRows(obj.segments || [], obj.time || []); kind = 'an older Work Timer backup'; }
    else throw new Error('Not a Work Timer file.');
  } else {
    const rows = core.parseCsv(text);
    if (!rows.length) throw new Error('File is empty.');
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const objs = rows.slice(1).filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
    if (head.includes('name') && head.includes('start')) { docs = fromRows(objs, []); kind = 'segments (CSV)'; }
    else if (head.includes('seconds') && head.includes('state')) { docs = fromRows([], objs); kind = 'time rows (time.csv)'; }
    else throw new Error('Unknown CSV. Use a Work Timer export, segments.csv or time.csv.');
  }
  const res = storeOf(target).merge(docs, true);
  return { file: path.basename(fileName), kind, docs, segments: res.segments, time: res.time, skipped: res.skipped, invalid, from: res.from, to: res.to };
}

/** Add what planImport found (merged in: nothing already there is changed or counted twice). target: a Store or a folder. */
function applyImport(target, plan) {
  const st = storeOf(target);
  const res = st.merge(plan.docs);
  st.save();
  return { segments: res.segments, time: res.time };
}

// ------------------------------------------------------------------ daily backup
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crcBuf(buf) { let c = 0xFFFFFFFF; for (const b of buf) c = CRC[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

/** A .zip (deflate) of [{name, data}] — no extra library needed. */
function zip(files, when = new Date()) {
  const dosTime = (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2);
  const dosDate = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const locals = [], centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8'), body = zlib.deflateRawSync(f.data), crc = crcBuf(f.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime, 12); ch.writeUInt16LE(dosDate, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, body); centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const BACKUP_FILES = ['paid.csv', 'settings.json', 'timer.json'];   // plus every splits file in projects\ and every kept timer in timers\
const BACKUP_RX = /^work-timer-(\d{4}-\d{2}-\d{2})\.zip$/;

/** Once a day: backups\work-timer-<date>.zip of your data (every splits file). Keeps the newest `keep`.
 *  Returns the zip's path if one was made now, else null. */
function dailyBackup(data, now = Date.now() / 1000, keep = 14) {
  const dir = path.join(data, 'backups'), file = path.join(dir, `work-timer-${core.dayOf(now)}.zip`);
  if (fs.existsSync(file)) return null;
  const files = [];
  for (const n of BACKUP_FILES) { try { files.push({ name: n, data: fs.readFileSync(path.join(data, n)) }); } catch { /* not there yet */ } }
  try {
    for (const n of fs.readdirSync(path.join(data, 'projects'))) if (n.endsWith(SP.EXT)) files.push({ name: `projects/${n}`, data: fs.readFileSync(path.join(data, 'projects', n)) });
  } catch { /* none yet */ }
  try {
    for (const n of fs.readdirSync(path.join(data, 'timers'))) if (n.endsWith('.wttimer')) files.push({ name: `timers/${n}`, data: fs.readFileSync(path.join(data, 'timers', n)) });
  } catch { /* none yet */ }
  if (!files.length) return null;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file + '.tmp', zip(files, new Date(now * 1000)));
  fs.renameSync(file + '.tmp', file);
  const old = fs.readdirSync(dir).filter((n) => BACKUP_RX.test(n)).sort().reverse().slice(keep);
  for (const n of old) { try { fs.unlinkSync(path.join(dir, n)); } catch { /* in use: next time */ } }
  return file;
}

function backupInfo(data) {
  try {
    const list = fs.readdirSync(path.join(data, 'backups')).filter((n) => BACKUP_RX.test(n)).sort();
    return { count: list.length, last: list.length ? BACKUP_RX.exec(list[list.length - 1])[1] : null };
  } catch { return { count: 0, last: null }; }
}

// ------------------------------------------------------------------ where the data lives
const DATA_FILES = ['paid.csv', 'settings.json', 'live.json', 'timer.json'];
const hasData = (dir) => hasCsv(dir) || new SP.Store(dir).hasData();

/** Adds everything in `from` that `to` doesn't have yet (merged: repeats skipped, nothing counted twice). */
function mergeInto(from, to) {
  const dst = new SP.Store(to), res = dst.merge(readAll(from).docs());
  dst.save();
  return res.segments + res.time;
}

/** Copies your data into a new folder (the old folder is left as it was). Skips files the new folder already has. */
function copyData(from, to) {
  fs.mkdirSync(to, { recursive: true });
  let n = 0;
  for (const f of DATA_FILES) {
    const a = path.join(from, f), b = path.join(to, f);
    if (fs.existsSync(a) && !fs.existsSync(b)) { fs.copyFileSync(a, b); n++; }
  }
  try {   // the timers you kept
    const td = path.join(from, 'timers'), to2 = path.join(to, 'timers');
    for (const f of fs.readdirSync(td)) {
      if (!f.endsWith('.wttimer') || fs.existsSync(path.join(to2, f))) continue;
      fs.mkdirSync(to2, { recursive: true }); fs.copyFileSync(path.join(td, f), path.join(to2, f)); n++;
    }
  } catch { /* none */ }
  const src = readAll(from), dst = new SP.Store(to);   // the splits files (and old CSVs, if never converted), merged in
  const res = dst.merge(src.docs());
  n += dst.save();
  if (res.segments || res.time) fs.mkdirSync(dst.dir, { recursive: true });
  return n;
}

/** The folder in use: WORK_TIMER_DIR, else the one named in Documents\work-timer\location.json, else Documents\work-timer. */
function resolveData(home, env) {
  if (env) return env;
  const base = path.join(home, 'Documents', 'work-timer');
  try {
    const p = JSON.parse(fs.readFileSync(path.join(base, 'location.json'), 'utf8')).data;
    if (p && typeof p === 'string' && path.isAbsolute(p) && fs.existsSync(p)) return p;   // gone (unplugged drive, removed): the default
  } catch { /* no pointer: the default */ }
  return base;
}
function setLocation(home, dir) {
  const base = path.join(home, 'Documents', 'work-timer');
  fs.mkdirSync(base, { recursive: true });
  const f = path.join(base, 'location.json');
  if (path.resolve(dir).toLowerCase() === path.resolve(base).toLowerCase()) { try { fs.unlinkSync(f); } catch { /* none */ } return; }
  fs.writeFileSync(f, JSON.stringify({ data: dir, note: 'Work Timer keeps your data in this folder instead.' }, null, 1));
}

module.exports = { readAll, RANGES, exportData, lss, planImport, applyImport, zip, dailyBackup, backupInfo, copyData, mergeInto, hasData, resolveData, setLocation, rangeLabel };

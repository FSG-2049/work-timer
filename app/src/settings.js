'use strict';
// The timer's settings: Documents\work-timer\settings.json, shared with the Premiere panel. Anything missing or broken falls back to the default.
const fs = require('fs');
const path = require('path');

const THEMES = {   // active, idle, away, background
  'Speedrun classic': { active: '#00CC36', idle: '#D8AF1F', away: '#CC1200', bg: '#000000' },
  Soft: { active: '#4ADE80', idle: '#FACC15', away: '#F87171', bg: '#111214' },
  'High contrast': { active: '#00FF55', idle: '#FFD400', away: '#FF3B30', bg: '#000000' },
};
const APP_NAMES = ['Premiere', 'After Effects', 'Media Encoder', 'Photoshop', 'Audition', 'DaVinci Resolve'];
const PRESETS = ['Importing', 'Syncing', 'Cutting', 'Sound', 'Colour', 'Graphics', 'Captions', 'Exporting', 'Revisions'];
const DEFAULTS = {
  apps: ['Premiere', 'After Effects'], custom_apps: [], idle_after: 60, stop_after: 5, count_away: true,
  theme: 'Speedrun classic', colors: {}, hundredths: true, always_hours: false,
  rows: 7, bars: true, presets: PRESETS,
  on_top: true, lock_position: false, size: 100,
  // how it looks around the timer colours: 'system' follows Windows' dark/light setting
  appearance: 'dark', transparent: false,
  // which parts show (all off but the timer = "timer only")
  show_title: true, show_timer: true, show_modes: true, show_segments: true, show_percent: true, split_on_hover: true,
  backups: true,   // a zip of your data once a day (the newest 14 are kept)
  // planned splits: templates ({name, splits}) and the one new projects start with ('' = none)
  templates: [], template_default: '', compare: 'average',   // compare splits against your 'average' or 'best' (active time)
  pay_time: 'active',   // budget and $/h count 'active' time only, or 'all' (active + idle + away)
  show_budget: true, show_pay: true,
};
const APPEARANCES = ['system', 'dark', 'light'];
const LAYOUTS = {   // the quick picks in Settings > Layout
  Full: { show_title: true, show_timer: true, show_modes: true, show_segments: true },
  Compact: { show_title: true, show_timer: true, show_modes: true, show_segments: false },
  'Timer only': { show_title: false, show_timer: true, show_modes: false, show_segments: false },
};
const LIMITS = { idle_after: [15, 600], stop_after: [1, 60], rows: [3, 15], size: [75, 200] };
const isHex = (c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c);

function clean(raw) {
  const s = JSON.parse(JSON.stringify(DEFAULTS));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return s;
  for (const [k, v] of Object.entries(raw)) {
    if (!(k in DEFAULTS)) continue;
    const d = DEFAULTS[k];
    if (typeof d === 'boolean') { if (typeof v === 'boolean') s[k] = v; }
    else if (typeof d === 'number') {
      if (typeof v === 'number' && Number.isFinite(v)) { const [lo, hi] = LIMITS[k] || [v, v]; s[k] = Math.trunc(Math.min(Math.max(v, lo), hi)); }
    } else if (k === 'apps') { if (Array.isArray(v)) s[k] = v.map(String); }   // checked below, once your own apps are known
    else if (k === 'custom_apps') { if (Array.isArray(v)) s[k] = cleanCustom(v); }
    else if (k === 'presets') { if (Array.isArray(v)) s[k] = v.map((x) => String(x).trim().slice(0, 40)).filter(Boolean).slice(0, 30); }
    else if (k === 'theme') { if (v in THEMES) s[k] = v; }
    else if (k === 'appearance') { if (APPEARANCES.includes(v)) s[k] = v; }
    else if (k === 'compare') { if (['average', 'best'].includes(v)) s[k] = v; }
    else if (k === 'pay_time') { if (['active', 'all'].includes(v)) s[k] = v; }
    else if (k === 'template_default') { if (typeof v === 'string') s[k] = v.slice(0, 40); }   // checked below
    else if (k === 'templates') { if (Array.isArray(v)) s[k] = cleanTemplates(v); }

    else if (k === 'colors') {
      if (v && typeof v === 'object') s[k] = Object.fromEntries(['active', 'idle', 'away', 'bg'].filter((c) => isHex(v[c])).map((c) => [c, v[c]]));
    }
  }
  if (!s.templates.some((t) => t.name === s.template_default)) s.template_default = '';
  const known = new Set([...APP_NAMES, ...s.custom_apps.map((a) => a.name)]);
  s.apps = [...new Set(s.apps)].filter((a) => known.has(a));
  return s;
}

/** Templates: [{name, splits: [names]}], names unique, at most 20 templates of 50 splits. */
function cleanTemplates(list) {
  const out = [], seen = new Set();
  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const name = String(t.name || '').trim().slice(0, 40);
    const splits = (Array.isArray(t.splits) ? t.splits : []).map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 50);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase()); out.push({ name, splits });
    if (out.length >= 20) break;
  }
  return out;
}

/** Your own apps: [{name, exe}], exe = the program's file name (e.g. blender.exe). Built-in ones can't be added twice. */
const BUILT_IN_EXES = ['adobe premiere pro.exe', 'afterfx.exe', 'adobe media encoder.exe', 'photoshop.exe', 'audition.exe', 'resolve.exe'];
function cleanCustom(list) {
  const out = [], exes = new Set(BUILT_IN_EXES), names = new Set(APP_NAMES.map((n) => n.toLowerCase()));
  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    const exe = String(a.exe || '').trim().toLowerCase().split(/[\\/]/).pop();
    const name = String(a.name || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    if (!/^[^<>:"|?*]+\.exe$/.test(exe) || !name || exes.has(exe) || names.has(name.toLowerCase()) || name === NO_PROJECT_NAME) continue;
    exes.add(exe); names.add(name.toLowerCase());
    out.push({ name, exe });
    if (out.length >= 20) break;
  }
  return out;
}
const NO_PROJECT_NAME = '(no project open)';
/** exe -> app name for everything that can count: the built-in apps plus your own. */
function appMap(s) { return { ...require('./core').APPS, ...Object.fromEntries((s.custom_apps || []).map((a) => [a.exe, a.name])) }; }

const file = (data) => path.join(data, 'settings.json');
function load(data) { try { return clean(JSON.parse(fs.readFileSync(file(data), 'utf8'))); } catch { return clean({}); } }
function save(data, s) {
  fs.mkdirSync(data, { recursive: true });
  const tmp = file(data).replace(/\.json$/, '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(clean(s), null, 2), 'utf8');
  fs.renameSync(tmp, file(data));
}
/** The theme's colours with your own on top. */
const colors = (s) => ({ ...(THEMES[s.theme] || THEMES['Speedrun classic']), ...(s.colors || {}) });

/** Settings that re-read themselves when the file changes (the panel or a text editor may change them). */
class Live {
  constructor(data) { this.data = data; this.mtime = undefined; this.s = null; this.check(); if (!this.s) this.s = clean({}); }
  /** Re-reads settings.json if it changed. A file caught half-written (the panel or Settings saving it that moment) is
   *  read again next time; what you had stays in use meanwhile, so it never falls back to the defaults (and a later
   *  save never writes the defaults over your settings). */
  check() {
    let m = null;
    try { m = fs.statSync(file(this.data)).mtimeMs; } catch { /* none (yet) */ }
    if (m === this.mtime) return false;
    if (m == null) { this.mtime = m; if (this.s) return false; this.s = clean({}); return true; }
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file(this.data), 'utf8').replace(/^\uFEFF/, '')); } catch {
      if (this.s) return false;   // try again next second
      raw = {};
    }
    this.mtime = m; this.s = clean(raw);
    return true;
  }
  set(patch) { this.s = clean({ ...this.s, ...patch }); save(this.data, this.s); this.check(); return this.s; }
  reset() { this.s = clean({}); save(this.data, this.s); this.check(); return this.s; }
  /** The look settings, for the timer and the Premiere panel. */
  display() {
    const s = this.s;
    return { colors: colors(s), hundredths: s.hundredths, always_hours: s.always_hours, bars: s.bars, presets: s.presets, rows: s.rows,
      appearance: s.appearance, transparent: s.transparent, show_title: s.show_title, show_timer: s.show_timer, show_modes: s.show_modes,
      show_segments: s.show_segments, show_percent: s.show_percent, split_on_hover: s.split_on_hover,
      compare: s.compare, pay_time: s.pay_time, show_budget: s.show_budget, show_pay: s.show_pay, templates: s.templates.map((t) => t.name) };
  }
}

module.exports = { appMap, cleanCustom, THEMES, APP_NAMES, PRESETS, DEFAULTS, LIMITS, APPEARANCES, LAYOUTS, clean, load, save, colors, Live };

'use strict';
// The timer only changes when you say so: never at midnight, on a project switch, a restart, a crash or a handover.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../src/core');
const S = require('../src/settings');
const TM = require('../src/timer');
const { Store } = require('../src/splits');
const runs = require('../src/runs');

const T0 = new Date(2026, 11, 10, 10, 0, 0).getTime() / 1000;
const PR = 'Adobe Premiere Pro 2025 - F:\\Work\\Acme\\Promo.prproj *';
const PR2 = 'Adobe Premiere Pro 2025 - F:\\Work\\Globex\\Launch.prproj';
const AE = 'Adobe After Effects 2025 - F:\\Work\\Acme\\Promo comps.aep';
const A = ['Premiere', PR, 'active'];
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wt-timer-'));
const tracker = (dir, now = T0) => new core.Tracker(dir, new S.Live(dir), now);
const run = (tr, from, secs, c) => { for (let t = from; t <= from + secs; t++) tr.step(t, c); };
const near = (a, b, d = 1.01) => Math.abs(a - b) < d;

test('midnight does not reset the timer or the running segment', () => {
  const late = new Date(2026, 11, 10, 23, 59, 0).getTime() / 1000, tr = tracker(tmp(), late);
  tr.command({ cmd: 'split', name: 'Cutting' }, late);
  run(tr, late, 120, A);   // 23:59:00 to 00:01:00
  assert.strictEqual(tr.day, '2026-12-11');
  assert.ok(near(tr.timer.totals.active, 120), 'the clock kept going');
  assert.ok(tr.tot.active <= 61, 'the day\'s own figure did start again');
  assert.ok(near(tr.seg.active, 120));
  assert.ok(near(tr.snapshot(late + 120).totals.active, 120), 'and that is what the clock shows');
});

test('opening, closing and switching projects never reset it', () => {
  const tr = tracker(tmp());
  run(tr, T0, 60, A);
  tr.command({ cmd: 'set_budget', text: '2h' }, T0 + 60);
  run(tr, T0 + 61, 30, ['Premiere', 'Adobe Premiere Pro 2025', 'active']);   // project closed
  run(tr, T0 + 92, 30, ['Premiere', PR2, 'active']);                          // another project opened
  run(tr, T0 + 123, 30, ['After Effects', AE, 'active']);                     // its comps in After Effects
  const s = tr.snapshot(T0 + 153);
  assert.ok(near(s.totals.active, 150, 4), `kept counting (${s.totals.active})`);
  assert.strictEqual(s.title, 'Promo', 'still the project it started on');
  assert.strictEqual(s.budget.total, 7200, 'the budget stays');
  assert.ok(near(s.budget.used, s.totals.active, 0.01), 'and it uses the timer\'s time');
  tr.flush();
  const back = new Store(tr.data);
  assert.ok(back.find('Globex', 'Launch').days[0].time.Premiere.active > 25, 'the other project\'s time is still in its own file');
});

test('budget takes all the timer\'s time, including before it was set and before a project was open', () => {
  const tr = tracker(tmp());
  tr.command({ cmd: 'toggle' }, T0);   // started by hand, no project open
  run(tr, T0 + 1, 100, null);
  run(tr, T0 + 102, 50, A);
  tr.command({ cmd: 'set_budget', text: '1h' }, T0 + 152);
  const s = tr.snapshot(T0 + 152);
  assert.ok(near(s.budget.used, 150, 3), `used ${s.budget.used}`);
  assert.ok(near(s.budget.used, s.totals.active, 0.01));
});

test('a restart, a crash or a lost live.json keeps the timer, the running segment and its sub-split', () => {
  const dir = tmp(), tr = tracker(dir);
  tr.command({ cmd: 'split', name: 'Cutting' }, T0);
  tr.command({ cmd: 'sub', name: 'Act 1' }, T0);
  run(tr, T0, 40, A);
  tr.command({ cmd: 'title', name: 'Promo v2' }, T0 + 40);
  run(tr, T0 + 41, 10, A);   // the last FLUSH seconds may be unsaved (a crash)
  fs.rmSync(path.join(dir, 'live.json'), { force: true });
  const again = tracker(dir, T0 + 300);
  assert.ok(again.timer.totals.active >= 40 - 0.1, `kept (${again.timer.totals.active})`);
  assert.strictEqual(again.seg.name, 'Cutting');
  assert.strictEqual(again.seg.sub.name, 'Act 1');
  assert.strictEqual(again.snapshot(T0 + 300).title, 'Promo v2');
});

test('a damaged timer.json falls back to its copy and is moved aside, never written over', () => {
  const dir = tmp(), tr = tracker(dir);
  run(tr, T0, 30, A);
  tr.flush(T0 + 30);
  fs.writeFileSync(path.join(dir, 'timer.json'), '{"format":"work-timer-timer", "tota');
  const again = tracker(dir, T0 + 40);
  assert.ok(again.timer.totals.active > 0, 'from timer.json.bak');
  assert.ok(fs.readdirSync(dir).some((n) => /^timer\.broken-.*\.json$/.test(n)), 'the damaged one is kept aside');
});

test('a timer.json something holds is not damaged: nothing is moved aside and nothing starts again from 0', () => {
  const dir = tmp(), tr = tracker(dir);
  run(tr, T0, 30, A);
  tr.flush(T0 + 30);
  const real = fs.readFileSync, busy = (f) => /timer\.json(\.bak)?$/.test(String(f));
  fs.readFileSync = function (f, ...rest) { if (busy(f)) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return real.call(this, f, ...rest); };
  try { assert.throws(() => tracker(dir, T0 + 40), /busy/); } finally { fs.readFileSync = real; }
  assert.ok(!fs.readdirSync(dir).some((n) => n.startsWith('timer.broken')), 'not moved aside');
  assert.ok(tracker(dir, T0 + 41).timer.totals.active >= 29, 'once free, it opens as it was');
});

test('time counted while the timer wasn\'t kept (an older panel, or the seconds after its last save) is caught up', () => {
  const dir = tmp(), tr = tracker(dir);
  run(tr, T0, 60, A);
  tr.flush(T0 + 60);
  const before = tr.timer.totals.active;
  // an older Work Timer counts 10 more minutes into the splits files and knows nothing of timer.json
  const other = new Store(dir);
  other.addTime('2026-12-10', 'Acme', 'Promo', 'Premiere', 'active', 600);
  other.addSegment({ date: '2026-12-10', start: core.iso(T0 + 100), end: core.iso(T0 + 700), name: 'Old panel cut', client: 'Acme', project: 'Promo', active: 600, idle: 0, away: 0 });
  other.save();
  const again = tracker(dir, T0 + 800);
  assert.ok(near(again.timer.totals.active, before + 600, 0.2), `${again.timer.totals.active}`);
  assert.deepStrictEqual(again.timer.segments.map((s) => s.name), ['Old panel cut']);
  const third = tracker(dir, T0 + 900);   // and only once
  assert.ok(near(third.timer.totals.active, before + 600, 0.2));
  assert.strictEqual(third.timer.segments.length, 1);
});

test('the first start with timers carries on what the clock showed', () => {
  const dir = tmp();
  const st = new Store(dir);
  st.addTime('2026-12-10', 'Acme', 'Promo', 'Premiere', 'active', 1800);
  st.addSegment({ date: '2026-12-10', start: core.iso(T0 - 1800), end: core.iso(T0 - 600), name: 'Sync', client: 'Acme', project: 'Promo', active: 1200, idle: 0, away: 0 });
  st.setBudget('Acme', 'Promo', 3 * 3600);
  st.save();
  fs.writeFileSync(path.join(dir, 'live.json'), JSON.stringify({ updated: T0 - 5, title: 'Promo', title_custom: false,
    segment: { name: 'Cutting', start: T0 - 600, client: 'Acme', project: 'Promo', active: 590, idle: 0, away: 0 } }));
  const tr = tracker(dir);
  assert.strictEqual(tr.timer.totals.active, 1800);
  assert.deepStrictEqual(tr.timer.segments.map((s) => s.name), ['Sync']);
  assert.strictEqual(tr.seg.name, 'Cutting');
  assert.strictEqual(tr.timer.budget, 3 * 3600);
  assert.ok(fs.existsSync(path.join(dir, 'timer.json')));
});

test('Set time puts a saved time back; it survives a restart and reports agree', () => {
  const dir = tmp(), tr = tracker(dir);
  run(tr, T0, 10, A);
  tr.command({ cmd: 'set_time', state: 'active', text: '3:24:10' }, T0 + 10);
  assert.strictEqual(tr.timer.totals.active, 12250);
  tr.command({ cmd: 'set_time', state: 'active', text: 'nonsense' }, T0 + 11);
  assert.strictEqual(tr.timer.totals.active, 12250, 'unreadable: unchanged');
  const again = tracker(dir, T0 + 20);
  assert.strictEqual(again.timer.totals.active, 12250);
  assert.ok(again.store.find('Acme', 'Promo').days[0].time['manual edit'].active > 12000);
});

test('sub-splits: inside the running segment, kept with it, editable, and in the splits file', () => {
  const dir = tmp(), tr = tracker(dir);
  tr.command({ cmd: 'split', name: 'Cutting' }, T0);
  run(tr, T0, 10, A);
  tr.command({ cmd: 'sub', name: 'Act 1' }, T0 + 10);
  run(tr, T0 + 11, 20, A);
  tr.command({ cmd: 'sub', name: 'Act 2' }, T0 + 31);
  run(tr, T0 + 32, 10, A);
  let s = tr.snapshot(T0 + 42);
  assert.deepStrictEqual(s.segment.subs.map((x) => x.name), ['Act 1']);
  assert.strictEqual(s.segment.sub.name, 'Act 2');
  assert.ok(near(s.segment.active, 42, 2), 'the segment has all its time; sub-splits are parts of it');
  tr.command({ cmd: 'sub_end' }, T0 + 42);
  tr.command({ cmd: 'split', name: 'Sound' }, T0 + 43);
  s = tr.snapshot(T0 + 43);
  assert.deepStrictEqual(s.segments[0].subs.map((x) => x.name), ['Act 1', 'Act 2']);
  assert.strictEqual(s.segment.subs.length, 0, 'the next segment starts with none');
  tr.command({ cmd: 'edit_sub', i: 0, j: 1, name: 'Act Two', active: 5 }, T0 + 44);
  tr.command({ cmd: 'delete_sub', i: 0, j: 0 }, T0 + 45);
  tr.flush(T0 + 45);
  const seg = new Store(dir).find('Acme', 'Promo').days[0].segments[0];
  assert.deepStrictEqual(seg.subs.map((x) => [x.name, x.active]), [['Act Two', 5]]);
  const view = runs.runView({ plan: ['Cutting', 'Sound'], days: [{ segments: tr.timer.segments }] }, tr.seg, new Map());
  assert.deepStrictEqual(view.items[0].subs.map((x) => x.name), ['Act Two']);
});

test('New timer keeps the old one; it can be opened again, and a saved file opens too', () => {
  const dir = tmp(), tr = tracker(dir);
  tr.command({ cmd: 'split', name: 'Cutting' }, T0);
  run(tr, T0, 50, A);
  tr.command({ cmd: 'new_timer' }, T0 + 50);
  assert.strictEqual(tr.timer.totals.active, 0, 'a new timer starts at 0');
  tr.command({ cmd: 'set_budget', text: '3h' }, T0 + 50);
  tr.command({ cmd: 'new_timer' }, T0 + 50);
  assert.strictEqual(tr.timer.budget, 3 * 3600, 'a new timer on the project keeps its budget');
  assert.strictEqual(tr.seg, null);
  const kept = TM.recent(dir);
  assert.strictEqual(kept.length, 1);
  assert.ok(near(kept[0].totals.active, 50));
  assert.strictEqual(kept[0].segments, 1, 'the running segment was ended into it');
  run(tr, T0 + 51, 20, A);
  const saved = TM.toFile(tr.timer);
  tr.command({ cmd: 'restore_timer', file: kept[0].file }, T0 + 72);
  assert.ok(near(tr.timer.totals.active, 50), 'the old one is back');
  assert.strictEqual(TM.recent(dir).length, 2, 'and the one you left is kept');
  tr.command({ cmd: 'load_timer', timer: JSON.parse(saved) }, T0 + 73);
  assert.ok(near(tr.timer.totals.active, 20));
  tr.command({ cmd: 'restore_timer', file: '..\\..\\settings.json' }, T0 + 74);
  assert.ok(near(tr.timer.totals.active, 20), 'nothing outside timers\\ opens');
  assert.throws(() => TM.fromFile('{"format":"something else"}'));
});

test('two files for one project (one couldn\'t be read once) are both counted, and only once', () => {
  const dir = tmp(), pj = path.join(dir, 'projects');
  fs.mkdirSync(pj, { recursive: true });
  const doc = (created, secs, start) => ({ format: 'work-timer-splits', version: 1, client: 'Acme', project: 'Promo', created, updated: created, splits: [],
    days: [{ date: '2026-12-10', time: { Premiere: { active: secs, idle: 0, away: 0 } }, segments: [{ name: 'Cut', start, end: start, active: secs, idle: 0, away: 0 }], deleted: [] }] });
  fs.writeFileSync(path.join(pj, 'Promo (Acme).wtsplits'), JSON.stringify(doc('2026-12-01T10:00:00', 100, '2026-12-10T09:00:00')));
  fs.writeFileSync(path.join(pj, 'Promo (Acme) 2.wtsplits'), JSON.stringify(doc('2026-12-10T11:00:00', 50, '2026-12-10T11:00:00')));
  fs.writeFileSync(path.join(pj, 'Promo (Acme) - Copy.wtsplits'), JSON.stringify(doc('2026-12-01T10:00:00', 80, '2026-12-10T09:00:00')));
  const st = new Store(dir);
  assert.strictEqual(st.dayTotals('2026-12-10').active, 150, 'the separate one is added; the copy is not counted twice');
  st.save();
  assert.deepStrictEqual(fs.readdirSync(pj).filter((n) => n.endsWith('.wtsplits')), ['Promo (Acme).wtsplits']);
  assert.strictEqual(new Store(dir).dayTotals('2026-12-10').active, 150, 'still 150 after a restart');
  assert.strictEqual(fs.readdirSync(pj).filter((n) => n.endsWith('.merged')).length, 2, 'nothing deleted');
});

test('settings caught half-written are read again, never replaced by the defaults', () => {
  const dir = tmp();
  S.save(dir, S.clean({ rows: 12, count_away: false }));
  const live = new S.Live(dir);
  fs.writeFileSync(path.join(dir, 'settings.json'), '{"rows": 12, "count_aw');   // mid-write
  live.check();
  assert.strictEqual(live.s.rows, 12);
  assert.strictEqual(live.s.count_away, false);
  S.save(dir, S.clean({ rows: 9 }));
  const t = Date.now() / 1000 + 5; fs.utimesSync(path.join(dir, 'settings.json'), t, t);
  live.check();
  assert.strictEqual(live.s.rows, 9, 'the finished file is read');
});

'use strict';
// The tracker's rules.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../src/core');
const S = require('../src/settings');

const T0 = new Date(2026, 11, 10, 10, 0, 0).getTime() / 1000;
const PR = 'Adobe Premiere Pro 2025 - F:\\Work\\Acme\\Promo.prproj *';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wt-'));
const tracker = (dir, now = T0) => new core.Tracker(dir, new S.Live(dir), now);
const run = (tr, from, secs, c) => { for (let t = from; t <= from + secs; t++) tr.step(t, c); };

test('project and client from window titles', () => {
  assert.deepStrictEqual(core.parseTitle('Premiere', PR), ['Acme', 'Promo']);
  assert.deepStrictEqual(core.parseTitle('Premiere', 'Adobe Premiere - F:\\Northwind\\Spring Ads\\Launch'), ['Northwind', 'Launch']);
  assert.deepStrictEqual(core.parseTitle('Premiere', 'Adobe Premiere Pro 2025 - C:\\Users\\me\\Clients\\Contoso\\Teaser.prproj'), ['Contoso', 'Teaser']);
  assert.deepStrictEqual(core.parseTitle('Premiere', 'Adobe Premiere Pro 2025 - Promo.prproj'), ['(unknown client)', 'Promo']);
  assert.deepStrictEqual(core.parseTitle('Premiere', 'Adobe Premiere Pro 2025'), ['(no project open)', '']);
});

test('classify: active, idle, away, left', () => {
  assert.strictEqual(core.classify('Premiere', PR, 5, [])[2], 'active');
  assert.strictEqual(core.classify('Premiere', PR, 90, [])[2], 'idle');
  assert.strictEqual(core.classify('Premiere', PR, 90, [], 120)[2], 'active');
  assert.strictEqual(core.classify(null, 'Discord', 5, [['After Effects', 'x'], ['Premiere', PR]])[1], PR, 'the one with a project wins');
  assert.strictEqual(core.classify(null, 'Discord', 400, [['Premiere', PR]]), null, 'left the PC: nothing counts');
  assert.strictEqual(core.classify(null, 'Discord', 5, []), null);
});

test('counts each second to the state it was in; a sleep gap is not counted', () => {
  const tr = tracker(tmp());
  run(tr, T0, 10, ['Premiere', PR, 'active']);
  run(tr, T0 + 11, 60, ['Premiere', PR, 'idle']);
  assert.strictEqual(tr.tot.active, 11);
  assert.strictEqual(tr.tot.idle, 60);
  tr.step(T0 + 3600, ['Premiere', PR, 'idle']);   // woke up an hour later
  assert.ok(tr.tot.idle <= 65);
});

test('segments: split, rename, end, and the numbers survive a restart', () => {
  const dir = tmp(), tr = tracker(dir);
  tr.command({ cmd: 'split', name: 'Cutting' }, T0);
  run(tr, T0, 30, ['Premiere', PR, 'active']);
  tr.command({ cmd: 'split', name: 'Sound' }, T0 + 30);
  run(tr, T0 + 31, 10, ['Premiere', PR, 'active']);
  tr.command({ cmd: 'rename', name: 'Mix' }, T0 + 41);
  assert.strictEqual(tr.segs.length, 1);
  assert.strictEqual(tr.segs[0].name, 'Cutting');
  assert.strictEqual(tr.segs[0].client, 'Acme');
  assert.ok(Math.abs(tr.segs[0].active - 30) < 1.01);
  tr.flush(); tr.writeLive(T0 + 41);
  const again = tracker(dir, T0 + 42);
  assert.strictEqual(again.segs.length, 1);
  assert.strictEqual(again.seg.name, 'Mix', 'the running segment carries on');
  assert.ok(Math.abs(again.tot.active - tr.tot.active) < 0.2);
  const doc = JSON.parse(fs.readFileSync(path.join(dir, 'projects', 'Promo (Acme).wtsplits'), 'utf8'));
  assert.strictEqual(doc.format, 'work-timer-splits');
  assert.deepStrictEqual(doc.splits, ['Cutting']);
  assert.strictEqual(doc.days[0].date, '2026-12-10');
  assert.ok(Math.abs(doc.days[0].time.Premiere.active - tr.tot.active) < 0.2, 'all counted time is in the project file');
  assert.ok(!fs.existsSync(path.join(dir, 'time.csv')) && !fs.existsSync(path.join(dir, 'segments.csv')), 'no CSVs any more');
});

test('set_total saves a correction; edit, delete and insert segments', () => {
  const dir = tmp(), tr = tracker(dir);
  run(tr, T0, 10, ['Premiere', PR, 'active']);
  tr.command({ cmd: 'set_total', state: 'active', value: 3600 }, T0 + 11);
  assert.strictEqual(tr.tot.active, 3600);
  assert.strictEqual(tracker(dir, T0 + 12).tot.active, 3600, 'reports agree after a restart');
  for (const n of ['A', 'B']) { tr.command({ cmd: 'split', name: n }, T0 + 20); }
  tr.command({ cmd: 'end' }, T0 + 30);
  tr.command({ cmd: 'edit_seg', i: 0, name: 'Alpha', idle: 90 }, T0 + 31);
  tr.command({ cmd: 'insert_seg', i: 1, name: 'Forgot' }, T0 + 32);
  tr.command({ cmd: 'delete_seg', i: 2 }, T0 + 33);
  assert.deepStrictEqual(tr.timer.segments.map((r) => r.name), ['Alpha', 'Forgot']);
  tr.flush();
  const back = new (require('../src/splits').Store)(dir);
  assert.deepStrictEqual(back.segments().map((r) => r.name), ['Alpha', 'Forgot']);
  assert.strictEqual(back.segments()[0].idle, 90);
  assert.strictEqual(back.docs()[0].days[0].deleted[0].name, 'B');
  assert.strictEqual(back.docs()[0].days[0].time['manual edit'].active, 3590);
});

test('midnight starts a new day; title override sticks', () => {
  const tr = tracker(tmp());
  tr.command({ cmd: 'title', name: 'My edit' }, T0);
  run(tr, T0, 5, ['Premiere', PR, 'active']);
  const late = new Date(2026, 11, 10, 23, 59, 58).getTime() / 1000;
  run(tr, late, 4, ['Premiere', PR, 'active']);
  assert.strictEqual(tr.day, '2026-12-11');
  assert.ok(tr.tot.active <= 3);
  assert.strictEqual(tr.snapshot(late + 4).title, 'My edit');
  tr.command({ cmd: 'title', name: '' }, late + 5);
  assert.strictEqual(tr.snapshot(late + 5).title, 'Promo');
});

test('settings: away time off, bad values fall back', () => {
  const dir = tmp();
  S.save(dir, { ...S.DEFAULTS, count_away: false });
  const tr = tracker(dir);
  run(tr, T0, 3, ['Premiere', PR, 'away']);
  assert.strictEqual(tr.tot.away, 0);
  assert.strictEqual(tr.snapshot(T0 + 3).reason, 'away_off');
  fs.writeFileSync(path.join(dir, 'settings.json'), '{"idle_after": 99999, "rows": "lots", "theme": "Nope", "colors": {"active": "red", "idle": "#123456"}}');
  const s = S.load(dir);
  assert.strictEqual(s.idle_after, 600);
  assert.strictEqual(s.rows, 7);
  assert.strictEqual(s.theme, 'Speedrun classic');
  assert.deepStrictEqual(S.colors(s).idle, '#123456');
  fs.writeFileSync(path.join(dir, 'settings.json'), 'not json');
  assert.strictEqual(S.load(dir).rows, 7);
});

test('poll uses the settings: only chosen apps count', () => {
  const dir = tmp();
  S.save(dir, { ...S.DEFAULTS, apps: ['After Effects'] });
  const tr = tracker(dir);
  for (let t = T0; t <= T0 + 3; t++) tr.poll(t, { exe: 'Adobe Premiere Pro.exe', title: PR, idle: 1, own: false, windows: () => [] });
  assert.strictEqual(tr.tot.active, 0);
});

test('commands from the panel are read from commands.txt', () => {
  const dir = tmp(), tr = tracker(dir);
  new core.Remote(dir).command({ cmd: 'split', name: 'From panel' });
  tr.step(T0, null);
  assert.strictEqual(tr.seg.name, 'From panel');
  assert.ok(!fs.existsSync(path.join(dir, 'commands.txt')));
});

test('CSV quoting and clocks', () => {
  const dir = tmp(), f = path.join(dir, 'x.csv');
  core.append(f, { a: 'Cut, "rough"', b: '1' }, ['a', 'b']);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'a,b\r\n"Cut, ""rough""",1\r\n');
  assert.deepStrictEqual(core.load(f), [{ a: 'Cut, "rough"', b: '1' }]);
  assert.deepStrictEqual(core.clock(3723.45), ['1:02:03', '.45']);
  assert.deepStrictEqual(core.clock(125.5, false), ['2:05', '']);
  assert.deepStrictEqual(core.clock(5.5), ['5', '.50']);
  assert.strictEqual(core.rowClock(45), '0:45');
});

test('lock name', () => {
  assert.strictEqual(core.lockName('C:\\x', false), 'Local\\fsg-work-timer');
  assert.strictEqual(core.crc32('hello'), 0x3610a686);
});

test('the other timer window counts as your own', () => {
  assert.ok(core.isOwn('pythonw.exe', 'Work Timer', 1, 2));
  assert.ok(core.isOwn('Work Timer.exe', 'Work Timer settings', 1, 2));
  assert.ok(!core.isOwn('chrome.exe', 'Work Timer', 1, 2), 'a web page with that title is not the timer');
  assert.ok(core.isOwn('chrome.exe', 'YouTube', 2, 2));
});

test('your own apps count, in a splits file of their own; the built-in list is unchanged', () => {
  const dir = tmp();
  S.save(dir, S.clean({ apps: ['Premiere', 'Blender'], custom_apps: [{ name: 'Blender', exe: 'blender.exe' }] }));
  const tr = tracker(dir);
  for (let t = T0; t <= T0 + 5; t++) tr.poll(t, { exe: 'blender.exe', title: 'scene.blend - Blender 4.2', idle: 1, own: false });
  assert.strictEqual(tr.tot.active, 5);
  assert.strictEqual(tr.snapshot(T0 + 5).title, 'Blender');
  for (let t = T0 + 6; t <= T0 + 8; t++) tr.poll(t, { exe: 'notepad.exe', title: 'x', idle: 1, own: false, windows: (map) => (map['blender.exe'] ? [['Blender', 'scene.blend - Blender']] : []) });
  assert.strictEqual(tr.tot.away, 2, 'open behind another window: away');
  tr.flush();
  assert.ok(fs.existsSync(path.join(dir, 'projects', 'Blender.wtsplits')));
  S.save(dir, S.clean({ ...S.load(dir), apps: ['Premiere'] }));   // switched off: no longer counts
  const t2 = tracker(dir, T0 + 20);
  for (let t = T0 + 20; t <= T0 + 23; t++) t2.poll(t, { exe: 'blender.exe', title: 'x', idle: 1, own: false });
  assert.strictEqual(t2.tot.active, tr.tot.active, 'switched off: nothing more counted');
});

test('a click on the clock: pause while it counts, start while it doesn\'t, the next click hands back', () => {
  const dir = tmp(), tr = tracker(dir), A = ['Premiere', PR, 'active'], AWAY = ['Premiere', PR, 'away'];
  run(tr, T0, 10, A);
  tr.command({ cmd: 'toggle' }, T0 + 10);                      // pause while editing
  assert.strictEqual(tr.snapshot(T0 + 10).hold, 'pause');
  run(tr, T0 + 11, 20, A);
  assert.ok(Math.abs(tr.tot.active - 10) < 1.01, 'nothing counts while paused, even in Premiere');
  assert.strictEqual(tr.snapshot(T0 + 31).reason, 'held');
  run(tr, T0 + 32, 5, AWAY);                                    // still paused in another window
  tr.command({ cmd: 'toggle' }, T0 + 37);                      // not counting: a click starts it
  assert.strictEqual(tr.hold, 'run');
  run(tr, T0 + 38, 20, AWAY);
  assert.ok(Math.abs(tr.tot.active - 30) < 2.01, 'started: away time counts as active');
  assert.strictEqual(tr.snapshot(T0 + 58).project, 'Promo', 'on the project you were on');
  tr.command({ cmd: 'toggle' }, T0 + 58);                      // counting only because you started it: back to automatic
  assert.strictEqual(tr.hold, null);
  const before = tr.tot.active;
  run(tr, T0 + 59, 10, AWAY);
  assert.ok(Math.abs(tr.tot.active - before) < 1.01, 'automatic again: away is away');
  tr.command({ cmd: 'toggle' }, T0 + 70);                      // start with no project in front at all
  run(tr, T0 + 71, 5, null);
  assert.strictEqual(tr.snapshot(T0 + 76).state, 'active');
  // clicking the timer window (own) doesn't turn a start into a pause
  tr.step(T0 + 77, null, true);
  tr.command({ cmd: 'toggle' }, T0 + 77);
  assert.strictEqual(tr.hold, null);
});

test('a start hands back once you\'re editing; a pause stays', () => {
  const tr = tracker(tmp()), A = ['Premiere', PR, 'active'], AWAY = ['Premiere', PR, 'away'];
  run(tr, T0, 3, AWAY);
  tr.command({ cmd: 'toggle' }, T0 + 3);   // start for a call
  run(tr, T0 + 4, 5, AWAY);
  assert.strictEqual(tr.hold, 'run');
  run(tr, T0 + 10, 3, A);                   // back in Premiere, editing
  assert.strictEqual(tr.hold, null, 'automatic again');
  tr.command({ cmd: 'toggle' }, T0 + 13);  // so the next click pauses
  run(tr, T0 + 14, 3, AWAY); run(tr, T0 + 18, 3, A);
  assert.strictEqual(tr.hold, 'pause', 'a pause survives switching windows');
});

test('a start you forgot ends at midnight', () => {
  const late = new Date(2026, 11, 10, 23, 59, 50).getTime() / 1000, tr = tracker(tmp(), late);
  run(tr, late, 2, ['Premiere', PR, 'away']);
  tr.command({ cmd: 'toggle' }, late + 2);
  run(tr, late + 3, 20, null);
  assert.strictEqual(tr.hold, null);
  assert.strictEqual(tr.cur, null);
});

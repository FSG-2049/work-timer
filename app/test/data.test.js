'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib');
const core = require('../src/core');
const D = require('../src/data');
const SP = require('../src/splits');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wt-data-'));
const NOW = new Date('2026-12-10T15:00:00').getTime() / 1000;
const seg = (date, start, name, active, extra = {}) => ({ date, start: `${date}T${start}`, end: `${date}T${start}`, name, client: 'Northwind', project: 'Launch', active: active.toFixed(1), idle: '0.0', away: '0.0', ...extra });
function fill(dir) {
  for (const r of [seg('2026-12-10', '09:00:00', 'Cutting', 600), seg('2026-12-10', '10:00:00', 'Sound, mix', 300),
    seg('2026-12-08', '09:00:00', 'Cutting', 900), seg('2026-11-02', '09:00:00', 'Colour', 100)]) core.append(path.join(dir, 'segments.csv'), r, core.SEG_FIELDS);
  core.append(path.join(dir, 'time.csv'), { time: '2026-12-10T09:00:15', seconds: '15.0', app: 'Premiere', client: 'Northwind', project: 'Launch', state: 'active' }, core.FIELDS);
}

test('export ranges and formats (an old CSV-only folder is read too)', () => {
  const d = tmp(); fill(d);
  assert.strictEqual(D.exportData(d, 'today', 'csv', NOW).count, 2);
  assert.strictEqual(D.exportData(d, 'week', 'csv', NOW).count, 3);
  assert.strictEqual(D.exportData(d, 'month', 'csv', NOW).count, 3);
  assert.strictEqual(D.exportData(d, 'all', 'csv', NOW).count, 4);
  const c = D.exportData(d, 'all', 'csv', NOW);
  assert.ok(c.text.startsWith('\uFEFFdate,start,end,name'));
  assert.ok(c.text.includes('"Sound, mix"'));
  assert.strictEqual(c.name, 'work-timer-everything-2026-12-10.csv');
  const j = JSON.parse(D.exportData(d, 'all', 'json', NOW).text);
  assert.strictEqual(j.kind, 'backup'); assert.strictEqual(j.version, 2);
  assert.strictEqual(j.projects.length, 1); assert.strictEqual(j.projects[0].format, 'work-timer-splits');
  assert.strictEqual(j.projects[0].days.reduce((n, x) => n + x.segments.length, 0), 4);
  assert.strictEqual(JSON.parse(D.exportData(d, 'today', 'json', NOW).text).projects[0].days.length, 1);
});

test('LiveSplit file: days are attempts, names are splits', () => {
  const d = tmp(); fill(d);
  const x = D.exportData(d, 'week', 'lss', NOW).text;
  assert.match(x, /<AttemptCount>2<\/AttemptCount>/);
  assert.strictEqual((x.match(/<Segment>/g) || []).length, 2);
  assert.match(x, /<Name>Cutting<\/Name>/);
  assert.match(x, /<BestSegmentTime>\s*<RealTime>00:10:00\.0000000<\/RealTime>/);   // quickest day for Cutting: 600 s
  assert.match(x, /<RealTime>00:12:30\.0000000<\/RealTime>/);                         // average Cutting: 750 s
});

test('import merges, skips what is already there, and round-trips its own exports', () => {
  const a = tmp(), b = tmp(); fill(a);
  for (const fmt of ['csv', 'json']) {
    const e = D.exportData(a, 'all', fmt, NOW);
    const again = D.planImport(a, e.text, e.name);
    assert.strictEqual(again.segments, 0, fmt); assert.strictEqual(again.time, 0, fmt); assert.ok(again.skipped >= 4, fmt);
  }
  const e = D.exportData(a, 'all', 'json', NOW);
  const plan = D.planImport(b, e.text, e.name);
  assert.strictEqual(plan.segments, 4); assert.strictEqual(plan.time, 1);
  assert.strictEqual(plan.from, '2026-11-02'); assert.strictEqual(plan.to, '2026-12-10');
  assert.ok(!fs.existsSync(path.join(b, 'projects')), 'planning writes nothing');
  D.applyImport(b, plan);
  const st = new SP.Store(b);
  assert.strictEqual(st.segments().length, 4);
  assert.strictEqual(st.segments().find((r) => r.name === 'Sound, mix').active, 300);
  assert.strictEqual(st.dayTotals('2026-12-10').active, 15);
  assert.strictEqual(D.planImport(b, e.text).segments, 0);   // twice: nothing new
  // a single splits file, straight from the projects folder
  const c = tmp(), file = fs.readdirSync(st.dir).find((n) => n.endsWith('.wtsplits'));
  const one = D.planImport(c, fs.readFileSync(path.join(st.dir, file), 'utf8'), file);
  assert.match(one.kind, /splits file for Launch/); assert.strictEqual(one.segments, 4);
});

test('import refuses junk and counts bad rows', () => {
  const d = tmp();
  assert.throws(() => D.planImport(d, 'a,b\n1,2\n'), /Unknown CSV/);
  assert.throws(() => D.planImport(d, '{ nope'), /Couldn't read/);
  assert.throws(() => D.planImport(d, '{"hello": 1}'), /Not a Work Timer file/);
  const p = D.planImport(d, 'date,start,end,name,client,project,active,idle,away\r\nyesterday,x,y,Cut,,,1,0,0\r\n2026-12-01,2026-12-01T09:00:00,,Cut,,,abc,0,0\r\n2026-12-01,2026-12-01T10:00:00,,Cut,,,5,0,0\r\n');
  assert.strictEqual(p.invalid, 2); assert.strictEqual(p.segments, 1);
});

test('daily backup: one zip a day of the splits files, readable, keeps the newest 14', () => {
  const d = tmp(); fill(d);
  const st = new SP.Store(d); SP.convertCsv(d, st, core.load);
  const f = D.dailyBackup(d, NOW);
  assert.ok(f && f.endsWith('work-timer-2026-12-10.zip'));
  assert.strictEqual(D.dailyBackup(d, NOW), null);
  const buf = fs.readFileSync(f);
  assert.strictEqual(buf.readUInt32LE(0), 0x04034b50);
  const nameLen = buf.readUInt16LE(26), size = buf.readUInt32LE(18);   // first entry: the splits file
  assert.strictEqual(buf.subarray(30, 30 + nameLen).toString(), 'projects/Launch (Northwind).wtsplits');
  assert.strictEqual(JSON.parse(zlib.inflateRawSync(buf.subarray(30 + nameLen, 30 + nameLen + size)).toString()).project, 'Launch');
  for (let i = 1; i <= 20; i++) D.dailyBackup(d, NOW + i * 86400);
  assert.strictEqual(D.backupInfo(d).count, 14);
  assert.strictEqual(D.backupInfo(d).last, '2026-12-30');
});

test('save folder: pointer file, copy without overwriting, missing folder falls back', () => {
  const home = tmp(), to = path.join(tmp(), 'OneDrive', 'Work Timer');
  const base = path.join(home, 'Documents', 'work-timer');
  assert.strictEqual(D.resolveData(home), base);
  assert.strictEqual(D.resolveData(home, 'X:\\env'), 'X:\\env');
  fs.mkdirSync(base, { recursive: true }); fill(base);
  assert.ok(D.copyData(base, to) >= 1);
  assert.strictEqual(new SP.Store(to).segments().length, 4, 'the old CSVs arrive as splits files');
  assert.strictEqual(D.copyData(base, to), 0);
  assert.ok(D.hasData(to));
  D.setLocation(home, to);
  assert.strictEqual(D.resolveData(home), to);
  fs.rmSync(to, { recursive: true });
  assert.strictEqual(D.resolveData(home), base);   // the folder is gone (unplugged drive): back to the default, never stuck
  fs.mkdirSync(to, { recursive: true });
  D.setLocation(home, base);
  assert.strictEqual(D.resolveData(home), base);
  assert.ok(!fs.existsSync(path.join(base, 'location.json')));
});

test('merging into a folder that already has data adds only what is new', () => {
  const a = tmp(), b = tmp(); fill(a);
  const st = new SP.Store(b);   // b already has one of a's segments, and one of its own
  st.addSegment(seg('2026-12-10', '09:00:00', 'Cutting', 600)); st.addSegment(seg('2026-10-01', '09:00:00', 'Old job', 50)); st.save();
  assert.strictEqual(D.mergeInto(a, b), 4);   // 3 segments + 1 time figure
  const names = new SP.Store(b).segments().map((r) => r.name).sort();
  assert.deepStrictEqual(names, ['Colour', 'Cutting', 'Cutting', 'Old job', 'Sound, mix']);
  assert.strictEqual(D.mergeInto(a, b), 0);
});

test('splits files: names Windows accepts, one file per client and project', () => {
  assert.strictEqual(SP.fileName('Northwind', 'Launch'), 'Launch (Northwind)');
  assert.strictEqual(SP.fileName('A/B', 'x:y?'), 'x-y- (A-B)');
  assert.strictEqual(SP.fileName('', 'CON'), '_CON');
  assert.strictEqual(SP.fileName(SP.NO_PROJECT, ''), 'No project');
  const d = tmp(), st = new SP.Store(d);
  st.addTime('2026-12-10', 'A', 'x?', 'Premiere', 'active', 5);
  st.addTime('2026-12-10', 'A', 'x*', 'Premiere', 'active', 7);   // cleans to the same name: still two projects
  st.save();
  const again = new SP.Store(d);
  assert.strictEqual(again.docs().length, 2);
  assert.strictEqual(again.dayTotals('2026-12-10').active, 12);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const R = require('../src/runs');
const SP = require('../src/splits');
const core = require('../src/core');
const S = require('../src/settings');

const PLAN = ['Sync', 'Rough cut', 'Edit', 'Export'];
const seg = (name, active, start = '2026-12-01T09:00:00') => ({ name, start, end: start, active, idle: 0, away: 0 });
const doc = (project, segs, plan = PLAN) => ({ format: SP.FORMAT, client: 'C', project, plan, days: [{ date: '2026-12-01', time: {}, segments: segs, deleted: [] }] });

test('position comes from the segments: running split, next, done', () => {
  assert.deepStrictEqual(R.position(PLAN, doc('a', []), null), { current: -1, next: 0, done: false });
  assert.deepStrictEqual(R.position(PLAN, doc('a', [seg('Sync', 60)]), { name: 'rough CUT ' }), { current: 1, next: 2, done: false });
  assert.deepStrictEqual(R.position(PLAN, doc('a', [seg('Sync', 60), seg('Rough cut', 9)]), null), { current: -1, next: 2, done: false });
  assert.deepStrictEqual(R.position(PLAN, doc('a', PLAN.map((n) => seg(n, 1))), null), { current: -1, next: -1, done: true });
  assert.deepStrictEqual(R.position(PLAN, doc('a', [seg('Edit', 0)]), null), { current: -1, next: 3, done: false }, 'skipping ahead: Split goes after the furthest one');
});

test('going back to an earlier split: later ones keep their time, Split still moves forward', () => {
  const d = doc('a', [seg('Sync', 60), seg('Rough cut', 600), seg('Edit', 900)]);
  assert.deepStrictEqual(R.position(PLAN, d, { name: 'Sync' }), { current: 0, next: 3, done: false });
  const v = R.runView(d, seg('Sync', 30), new Map());
  assert.deepStrictEqual(v.items.map((x) => [x.state, x.time]), [['current', 90], ['done', 600], ['done', 900], ['next', 0]]);
  assert.strictEqual(v.next, 'Export');
  const gap = doc('b', [seg('Sync', 60), seg('Edit', 900)]);   // skipped Rough cut: Split goes after Edit, Rough cut stays to do
  assert.strictEqual(R.runView(gap, null, new Map()).next, 'Export');
  assert.strictEqual(R.runView(gap, null, new Map()).items[1].state, 'next');
});

test('comparisons: other projects only, unfinished splits left out, best ignores zero', () => {
  const finished = doc('done', [seg('Sync', 100), seg('Rough cut', 600), seg('Edit', 0), seg('Export', 50)]);
  const halfway = doc('half', [seg('Sync', 300), seg('Rough cut', 60)]);   // Rough cut still going there: not counted
  const noPlan = doc('old', [seg('Sync', 200), seg('Rough cut', 1200)], null);
  const mine = doc('mine', [seg('Sync', 9999)]);
  const c = R.comparisons([finished, halfway, noPlan, mine], mine);
  assert.deepStrictEqual(c.get('sync'), { avg: 200, best: 100, n: 3 });
  assert.deepStrictEqual(c.get('rough cut'), { avg: 900, best: 600, n: 2 });
  assert.ok(!c.has('edit'), 'zero time never counts');
  const v = R.runView(doc('mine', [seg('Sync', 150)]), seg('Rough cut', 1000), c, 'average');
  assert.deepStrictEqual(v.items.map((x) => [x.state, x.delta]), [['done', -50], ['current', 100], ['next', null], ['next', null]]);
  assert.strictEqual(v.next, 'Edit');
  const b = R.runView(doc('mine', [seg('Sync', 150)]), seg('Rough cut', 10), c, 'best');
  assert.deepStrictEqual(b.items.slice(0, 2).map((x) => x.delta), [50, null], 'running and still ahead: no difference yet');
});

test('templates: only new real projects from built-in apps; LiveSplit import', () => {
  assert.ok(R.shouldApplyTemplate({ client: 'Northwind', project: 'X', days: [] }, true));
  assert.ok(!R.shouldApplyTemplate({ client: 'Northwind', project: 'X', days: [] }, false), 'your own apps: no');
  assert.ok(!R.shouldApplyTemplate({ client: '(no project open)', project: '', days: [] }, true));
  assert.ok(!R.shouldApplyTemplate({ client: 'E', project: 'X', days: [{ segments: [seg('a', 1)] }] }, true), 'has segments already');
  assert.ok(!R.shouldApplyTemplate({ client: 'E', project: 'X', plan_off: true, days: [] }, true), 'you took the plan off');
  const t = R.splitsFromLss(fs.readFileSync(path.join(__dirname, 'sample.lss'), 'utf8'));
  assert.deepStrictEqual(t.splits, ['Ingest & backup', 'Selects', 'Assembly', 'Music & sound', 'Colour', 'Deliver']);
  assert.strictEqual(t.name, 'Wedding film – Highlight');
  assert.throws(() => R.splitsFromLss('<html></html>'), /Not a LiveSplit/);
});

test('the tracker: default template, Split follows the plan, budget and pay', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-run-'));
  S.save(dir, S.clean({ templates: [{ name: 'Edit', splits: PLAN }], template_default: 'Edit' }));
  const T0 = new Date(2026, 11, 10, 10).getTime() / 1000, PR = 'Adobe Premiere Pro 2025 - F:\\Work\\Acme\\Promo.prproj';
  const tr = new core.Tracker(dir, new S.Live(dir), T0);
  for (let t = T0; t <= T0 + 2; t++) tr.step(t, ['Premiere', PR, 'active']);
  let snap = tr.snapshot(T0 + 2);
  assert.deepStrictEqual(snap.run.items.map((x) => x.name), PLAN, 'the new project got the default template');
  assert.strictEqual(snap.run.next, 'Sync');
  tr.command({ cmd: 'split', name: snap.run.next }, T0 + 2);
  for (let t = T0 + 3; t <= T0 + 62; t++) tr.step(t, ['Premiere', PR, 'active']);
  snap = tr.snapshot(T0 + 62);
  assert.strictEqual(snap.run.items[0].state, 'current'); assert.strictEqual(snap.run.next, 'Rough cut');
  tr.command({ cmd: 'split', name: snap.run.next }, T0 + 62);
  assert.strictEqual(tr.snapshot(T0 + 62).run.items[0].state, 'done');
  tr.command({ cmd: 'set_budget', text: '1h' }, T0 + 62);
  tr.command({ cmd: 'set_pay', text: '€50' }, T0 + 62);
  snap = tr.snapshot(T0 + 62);
  assert.strictEqual(snap.budget.total, 3600); assert.ok(Math.abs(snap.budget.used - 62) < 1);
  assert.strictEqual(snap.pay.currency, '€'); assert.strictEqual(snap.pay.planned, 50, '€50 over a 1 h budget');
  assert.ok(Math.abs(snap.pay.actual - 50 / (62 / 3600)) < 30, 'actual: €50 over 62 s');
  tr.command({ cmd: 'set_pay', text: 'abc' }, T0 + 62);
  assert.strictEqual(tr.snapshot(T0 + 62).pay.amount, 50, 'unreadable: nothing changes');
  assert.strictEqual(snap.client, 'Acme', 'the snapshot keeps its own client');
  tr.command({ cmd: 'set_plan', splits: null }, T0 + 63);
  assert.strictEqual(tr.snapshot(T0 + 63).run, null);
  tr.flush();
  const back = new SP.Store(dir).docs()[0];
  assert.strictEqual(back.plan_off, true); assert.strictEqual(back.budget, 3600); assert.deepStrictEqual(back.pay, { amount: 50, currency: '€' });
});

test('typed budgets and pay', () => {
  for (const [t, s] of [['6h', 21600], ['4:30', 16200], ['90m', 5400], ['1h 30m', 5400], ['1.5', 5400], ['0', 0], ['', 0], ['soon', null], ['4:75', null]])
    assert.strictEqual(R.parseDuration(t), s, t);
  assert.deepStrictEqual(R.parsePay('$1,200'), { amount: 1200, currency: '$' });
  assert.deepStrictEqual(R.parsePay('500€'), { amount: 500, currency: '€' });
  assert.deepStrictEqual(R.parsePay('1.200,50 €'), { amount: 1200.5, currency: '€' });
  assert.deepStrictEqual(R.parsePay('500', '£'), { amount: 500, currency: '£' });
  assert.strictEqual(R.parsePay('0'), 0);
  assert.strictEqual(R.parsePay('abc'), null);
});

test('rates: actual from time spent, planned from the budget, on either time basis', () => {
  const d = { budget: 10 * 3600, pay: { amount: 500, currency: '$' }, days: [{ time: { Premiere: { active: 4 * 3600, idle: 3600, away: 0 } } }] };
  const a = R.money(d, 'active'), all = R.money(d, 'all');
  assert.strictEqual(a.pay.actual, 125); assert.strictEqual(a.pay.planned, 50); assert.strictEqual(a.budget.used, 4 * 3600);
  assert.strictEqual(all.pay.actual, 100); assert.strictEqual(all.budget.used, 5 * 3600);
  assert.strictEqual(R.money({ pay: { amount: 500 }, days: [{ time: { P: { active: 20 } } }] }).pay.actual, null, 'under a minute: no rate yet');
});

test('picking splits while a segment runs: it becomes the next planned split and keeps its time', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-join-'));
  S.save(dir, S.clean({ templates: [{ name: 'Edit', splits: PLAN }] }));
  const T0 = new Date(2026, 11, 10, 10).getTime() / 1000, PR = 'Adobe Premiere Pro 2025 - F:\\x\\Acme\\Promo.prproj';
  const tr = new core.Tracker(dir, new S.Live(dir), T0);
  tr.command({ cmd: 'split', name: 'Editing' }, T0);
  for (let t = T0; t <= T0 + 30; t++) tr.step(t, ['Premiere', PR, 'active']);
  tr.command({ cmd: 'set_plan', template: 'Edit' }, T0 + 30);
  for (let t = T0 + 31; t <= T0 + 40; t++) tr.step(t, ['Premiere', PR, 'active']);
  const run = tr.snapshot(T0 + 40).run;
  assert.deepStrictEqual(run.items.map((x) => [x.name, x.state, Math.round(x.time)]), [['Sync', 'current', 40], ['Rough cut', 'next', 0], ['Edit', 'next', 0], ['Export', 'next', 0]]);
  assert.strictEqual(run.next, 'Rough cut');
});

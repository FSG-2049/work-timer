'use strict';
// One counter at a time, between the app and the panels, in any order they're opened and closed.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../src/core');
const S = require('../src/settings');
const { Lease, STALE } = require('../src/lease');

const T0 = new Date(2026, 11, 10, 10, 0, 0).getTime() / 1000;
const PR = 'Adobe Premiere Pro 2025 - F:\\Work\\Acme\\Promo.prproj *';
const A = ['Premiere', PR, 'active'];
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wt-lease-'));

/** What the app and the panel each do once a second: hold the lease and count, or watch. */
class Side {
  constructor(dir, who) { this.dir = dir; this.lease = new Lease(dir, who); this.tr = null; }
  tick(now, c = A) {
    if (this.lease.hold(now)) {
      if (!this.tr) { this.tr = new core.Tracker(this.dir, new S.Live(this.dir), now); this.tr.owner = this.lease.id; }
      this.tr.step(now, c); this.tr.writeLive(now);
    } else if (this.tr) this.tr = null;   // lost it
  }
  stop(now) {   // a clean close: save, say it's free, hand the lease back
    if (this.tr) { this.tr.flush(); this.tr.saveDay(now); this.tr.owner = null; this.tr.writeLive(now); this.tr = null; }
    this.lease.release();
  }
}

test('the first one counts; the other watches, then takes over at once when it closes', () => {
  const dir = tmp(), app = new Side(dir, 'app'), panel = new Side(dir, 'panel');
  for (let t = T0; t <= T0 + 30; t++) { app.tick(t); panel.tick(t); }
  assert.ok(app.tr && !panel.tr, 'only the app counts');
  app.tr.command({ cmd: 'split', name: 'Cutting' }, T0 + 30);
  for (let t = T0 + 31; t <= T0 + 40; t++) { app.tick(t); panel.tick(t); }
  app.tr.command({ cmd: 'toggle' }, T0 + 40);   // you paused it
  app.stop(T0 + 40);
  panel.tick(T0 + 41);
  assert.ok(panel.tr, 'the panel took over the next second');
  assert.strictEqual(panel.tr.hold, 'pause', 'your pause carried over');
  assert.strictEqual(panel.tr.seg && panel.tr.seg.name, 'Cutting', 'the running segment carried on');
  panel.tr.command({ cmd: 'toggle' }, T0 + 41);   // start again
  for (let t = T0 + 42; t <= T0 + 60; t++) { app.tick(t); panel.tick(t); }   // the app reopened meanwhile: it waits
  assert.ok(!app.tr);
  assert.ok(Math.abs(panel.tr.tot.active - 59) < 3, `active continues without a double count (${panel.tr.tot.active})`);
  panel.stop(T0 + 60);
  app.tick(T0 + 61);
  assert.ok(app.tr, 'and back to the app');
  app.stop(T0 + 61);
  const doc = JSON.parse(fs.readFileSync(path.join(dir, 'projects', 'Promo (Acme).wtsplits'), 'utf8'));
  const active = doc.days.reduce((n, d) => n + Object.values(d.time || {}).reduce((m, x) => m + (x.active || 0), 0), 0);
  assert.ok(Math.abs(active - 59) < 3, `the file has every second once (${active})`);
});

test('opened at the same moment: exactly one counts', () => {
  const dir = tmp(), sides = [new Side(dir, 'app'), new Side(dir, 'panel'), new Side(dir, 'panel')];
  for (let t = T0; t <= T0 + 5; t++) for (const s of sides) s.tick(t);
  assert.strictEqual(sides.filter((s) => s.tr).length, 1);
});

test('a counter that died: the next one takes over once its lock is stale', () => {
  const dir = tmp(), app = new Side(dir, 'app'), panel = new Side(dir, 'panel');
  const realNow = Date.now() / 1000;   // lock ages are file times, so this one runs on the real clock
  app.tick(realNow);
  assert.ok(app.tr);
  const old = realNow - STALE - 2;   // the app froze or crashed: nothing touched since
  fs.utimesSync(path.join(dir, 'tracker.lock'), old, old);
  const live = JSON.parse(fs.readFileSync(path.join(dir, 'live.json'), 'utf8')); live.updated = old;
  fs.writeFileSync(path.join(dir, 'live.json'), JSON.stringify(live));
  panel.tick(realNow);
  assert.ok(panel.tr, 'taken over');
  app.tick(realNow + 1);
  assert.ok(!app.tr, 'and the old one, if it wakes up, stops');
});

test('an older app (no lease) that is counting: the panel leaves it alone', () => {
  const dir = tmp(), panel = new Side(dir, 'panel');
  fs.writeFileSync(path.join(dir, 'live.json'), JSON.stringify({ updated: T0, state: 'active', totals: {} }));
  panel.tick(T0 + 1);
  assert.ok(!panel.tr);
  panel.tick(T0 + STALE + 5);   // it closed (live.json went stale)
  assert.ok(panel.tr);
});

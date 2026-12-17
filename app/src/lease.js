'use strict';
// One counter at a time per data folder. The app and the Premiere / After Effects panels can each count, and any
// of them may be open or closed in any order: whoever holds the lease counts and writes live.json; the others show
// those numbers and send their clicks through commands.txt. When the holder stops (or dies), the next one takes over
// and loads everything fresh from disk, so nothing is counted twice or written over.
//
// The lease is the file tracker.lock, created exclusively and touched every second. A lock untouched for STALE
// seconds belonged to a counter that died; it is taken over. live.json says who counts ("owner"): an owner of null
// means it was handed back just now. A fresh live.json with no "owner" at all comes from a Work Timer older than
// 1.2, which doesn't know the lease: that counts as taken.
const fs = require('fs');
const path = require('path');

const STALE = 15;   // seconds: a counter busy for less (a heavy export, a slow disk) keeps counting

class Lease {
  constructor(data, who) {
    this.file = path.join(data, 'tracker.lock');
    this.live = path.join(data, 'live.json');
    this.id = `${who}:${process.pid}:${Math.random().toString(36).slice(2, 10)}`;
    this.held = false;
  }

  /** Keeps the lease (true) or takes it if it's free (true), else false. Call once a second. */
  hold(now = Date.now() / 1000) {
    if (this.held) {
      if (this.ownerOfLock() === this.id) { this.touch(now); return true; }
      this.held = false;   // someone took it (we were stuck too long): stop counting
      return false;
    }
    if (this.othersCounting(now)) return false;
    this.clearStale(now);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const fd = fs.openSync(this.file, 'wx');
      fs.writeSync(fd, JSON.stringify({ id: this.id, pid: process.pid }));
      fs.closeSync(fd);
      this.held = true;
      return true;
    } catch (e) { return false; }
  }

  /** Hands the lease back (after the last save). */
  release() {
    if (!this.held) return;
    this.held = false;
    try { if (this.ownerOfLock() === this.id) fs.unlinkSync(this.file); } catch (e) { /* gone */ }
  }

  ownerOfLock() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')).id; } catch (e) { return null; } }

  touch(now) { try { fs.utimesSync(this.file, now, now); } catch (e) { /* next second */ } }

  /** A counter we can see in live.json: a fresh one that isn't ours and wasn't just handed back. */
  othersCounting(now) {
    let live;
    try { live = JSON.parse(fs.readFileSync(this.live, 'utf8')); } catch (e) { return false; }
    if (!live || !(now - live.updated < STALE)) return false;
    if (!('owner' in live)) return true;   // an older app without the lease
    return live.owner != null && live.owner !== this.id && this.lockFresh(now);
  }

  lockFresh(now) { try { return now - fs.statSync(this.file).mtimeMs / 1000 < STALE; } catch (e) { return false; } }

  /** A lock nobody has touched for STALE seconds: moved aside (only one taker can move it) and removed. */
  clearStale(now) {
    if (this.lockFresh(now)) return;
    const aside = `${this.file}.${this.id.replace(/[^a-z0-9]/gi, '')}`;
    try {
      fs.renameSync(this.file, aside);
      if (now - fs.statSync(aside).mtimeMs / 1000 < STALE) fs.renameSync(aside, this.file);   // was just re-taken: put it back
      else fs.unlinkSync(aside);
    } catch (e) { /* none, or someone else got there first */ }
  }
}

module.exports = { Lease, STALE };

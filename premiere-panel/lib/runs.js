'use strict';
// Planned splits, LiveSplit-style. A project can have a plan (its split names in order, usually from a template); the
// timer then shows the project's whole run (all days): finished splits with how they compare to your other projects,
// the current one live, and what's next. Where you are in the run is worked out from the segments themselves (never a
// stored counter), so edits and imports can't put it out of step.
const STATES = ['active', 'idle', 'away'];
const norm = (s) => String(s || '').trim().toLowerCase();

const planOf = (doc) => (doc && Array.isArray(doc.plan) && doc.plan.length ? doc.plan.map(String) : null);

/** name -> active seconds, over every day of the project (plus the running segment, if it's on this project). */
function splitTotals(doc, running) {
  const t = new Map();
  for (const d of (doc && doc.days) || []) for (const s of d.segments || []) t.set(norm(s.name), (t.get(norm(s.name)) || 0) + (+s.active || 0));
  if (running) t.set(norm(running.name), (t.get(norm(running.name)) || 0) + (+running.active || 0));
  return t;
}
const touched = (doc, running) => {   // names that have any segment at all (even 0 s), so a split you just ended counts as done
  const n = new Set();
  for (const d of (doc && doc.days) || []) for (const s of d.segments || []) n.add(norm(s.name));
  if (running) n.add(norm(running.name));
  return n;
};

/** Where you are: { current: index of the running planned split or -1, next: index Split goes to (or -1), done } */
function position(plan, doc, running) {
  if (!plan) return null;
  const names = plan.map(norm), has = touched(doc, null);
  const cur = running ? names.indexOf(norm(running.name)) : -1;
  let furthest = -1;
  names.forEach((n, i) => { if (has.has(n)) furthest = i; });
  // Split always moves forward: to the first split after the furthest one you've reached (going back to redo an
  // earlier split doesn't send you round again)
  let next = -1;
  for (let i = Math.max(cur, furthest) + 1; i < plan.length; i++) if (!has.has(names[i]) && i !== cur) { next = i; break; }
  return { current: cur, next, done: cur < 0 && next === -1 && furthest >= 0 && !running };
}

/** name -> { avg, best, n } over your OTHER projects: a split only counts from a project that has finished it (a later
 *  planned split has time), or one with no plan (older projects count as finished). Active time only. */
function comparisons(docs, exclude) {
  const per = new Map();
  for (const doc of docs) {
    if (doc === exclude) continue;
    const t = splitTotals(doc, null), plan = planOf(doc);
    let finished = null;
    if (plan) {
      const has = touched(doc, null), names = plan.map(norm);
      let furthest = -1;
      names.forEach((n, i) => { if (has.has(n)) furthest = i; });
      const done = furthest === names.length - 1;   // finished the whole run: all of it counts
      finished = new Set(names.slice(0, done ? names.length : Math.max(0, furthest)));
    }
    for (const [n, v] of t) {
      if (!(v > 0)) continue;
      if (finished && plan.map(norm).includes(n) && !finished.has(n)) continue;   // still in progress there
      if (!per.has(n)) per.set(n, []);
      per.get(n).push(v);
    }
  }
  const out = new Map();
  for (const [n, vs] of per) out.set(n, { avg: vs.reduce((a, b) => a + b, 0) / vs.length, best: Math.min(...vs), n: vs.length });
  return out;
}

/** The run, ready to draw. compare: 'average' | 'best'. */
function runView(doc, running, comps, compare = 'average') {
  const plan = planOf(doc);
  if (!plan) return null;
  const totals = splitTotals(doc, running), pos = position(plan, doc, running), has = touched(doc, running);
  const subs = subsOf(doc, running);
  const items = plan.map((name, i) => {
    const c = comps.get(norm(name)), comp = c ? (compare === 'best' ? c.best : c.avg) : null;
    const time = totals.get(norm(name)) || 0;
    const state = i === pos.current ? 'current' : has.has(norm(name)) ? 'done' : 'next';
    // finished: the difference; running: the difference once you're past the comparison (LiveSplit shows it when behind)
    const delta = comp == null ? null : state === 'done' ? time - comp : state === 'current' && time > comp ? time - comp : null;
    return { i, name, time, comp, delta, state, subs: subs.get(norm(name)) || [] };
  });
  // extra splits you typed that aren't in the plan still show, after the planned ones
  for (const [n, t] of totals) if (!plan.some((p) => norm(p) === n) && t > 0) {
    const label = [...(doc.days || []).flatMap((d) => d.segments || []), running || {}].find((s) => norm(s.name) === n);
    items.push({ i: -1, name: label ? label.name : n, time: t, comp: null, delta: null, state: running && norm(running.name) === n ? 'current' : 'extra', subs: subs.get(n) || [] });
  }
  return { items, current: pos.current, next: pos.next >= 0 ? plan[pos.next] : null, done: pos.done, compare };
}

/** split name -> its sub-splits over the whole run, same names added up: [{ name, time (active), cur }]. */
function subsOf(doc, running) {
  const out = new Map();
  const add = (parent, s, cur) => {
    const m = out.get(norm(parent)) || new Map(), k = norm(s.name), v = m.get(k) || { name: s.name, time: 0, cur: false };
    v.time += +s.active || 0; v.cur = v.cur || cur;
    m.set(k, v); out.set(norm(parent), m);
  };
  for (const d of (doc && doc.days) || []) for (const s of d.segments || []) for (const x of s.subs || []) add(s.name, x, false);
  if (running) { for (const x of running.subs || []) add(running.name, x, false); if (running.sub) add(running.name, running.sub, true); }
  return new Map([...out].map(([k, m]) => [k, [...m.values()]]));
}

/** Should a newly seen project get the default template? Only a real project from a built-in app, never one that
 *  already has segments or that you took the plan off. */
function shouldApplyTemplate(doc, isBuiltInApp) {
  if (!isBuiltInApp || !doc || planOf(doc) || doc.plan_off) return false;
  if (!doc.project || doc.client === '(no project open)') return false;
  return !(doc.days || []).some((d) => (d.segments || []).length);
}

/** Templates from a LiveSplit .lss: the segment names, in order. */
function splitsFromLss(xml) {
  const run = /<Run[\s>]/.test(xml);
  if (!run) throw new Error('Not a LiveSplit splits file.');
  const dec = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&');
  const names = [];
  for (const m of xml.matchAll(/<Segment>[\s\S]*?<Name>([\s\S]*?)<\/Name>/g)) { const n = dec(m[1]).trim(); if (n) names.push(n.slice(0, 60)); }
  if (!names.length) throw new Error('No splits in that file.');
  const game = (/<GameName>([\s\S]*?)<\/GameName>/.exec(xml) || [])[1], cat = (/<CategoryName>([\s\S]*?)<\/CategoryName>/.exec(xml) || [])[1];
  return { name: dec([game, cat].filter(Boolean).join(' – ') || 'Imported').slice(0, 40), splits: names.slice(0, 50) };
}

/** Project time over all days (every app): active only, or 'all' (active + idle + away). */
function projectActive(doc) { return projectTime(doc, 'active'); }
function projectTime(doc, basis = 'active') {
  let t = 0;
  for (const d of (doc && doc.days) || []) for (const v of Object.values(d.time || {}))
    t += basis === 'all' ? (+v.active || 0) + (+v.idle || 0) + (+v.away || 0) : +v.active || 0;
  return t;
}

/** A duration as typed: 6h, 4:30 (h:mm), 1:02:03 (h:mm:ss), 90m, 1h 30m 10s, 45s, 1.5 (hours), or 0 / empty to clear.
 *  Seconds, or null if unreadable. */
function parseDuration(text) {
  const t = String(text == null ? '' : text).trim().toLowerCase().replace(',', '.');
  if (!t || t === '0') return 0;
  let m = /^(?:(\d+(?:\.\d+)?)\s*h(?:rs?|ours?)?)?\s*(?:(\d+)\s*m(?:ins?|inutes?)?)?\s*(?:(\d+)\s*s(?:ecs?|econds?)?)?$/.exec(t);
  if (m && (m[1] || m[2] || m[3])) return Math.round(+(m[1] || 0) * 3600 + +(m[2] || 0) * 60 + +(m[3] || 0));
  if ((m = /^(\d+):([0-5]?\d):([0-5]?\d)$/.exec(t))) return +m[1] * 3600 + +m[2] * 60 + +m[3];
  if ((m = /^(\d+):([0-5]?\d)$/.exec(t))) return +m[1] * 3600 + +m[2] * 60;
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(+t * 3600);
  return null;
}

/** Pay as typed: $1,200 / 500€ / 500 (the currency of fallback). {amount, currency}, 0 to clear, or null if unreadable. */
function parsePay(text, fallback = '$') {
  let t = String(text == null ? '' : text).trim();
  if (!t || t === '0') return 0;
  const sym = (t.match(/^[^\d\s.,-]{1,3}|[^\d\s.,-]{1,3}$/) || [''])[0];
  t = t.replace(sym, '').trim();
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');        // 1,200.50
  else if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');   // 1.200,50
  else t = t.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const amount = Math.round(+t * 100) / 100;
  return amount > 0 && amount <= 1e9 ? { amount, currency: sym || fallback } : null;
}

/** Budget and pay for one project, on the time basis you chose. Rates need at least a minute of time to mean anything. */
function money(doc, basis = 'active') {
  const used = projectTime(doc, basis), out = { basis, used, budget: null, pay: null };
  if (doc && doc.budget) out.budget = { total: doc.budget, used };
  if (doc && doc.pay && doc.pay.amount > 0) {
    const { amount, currency } = doc.pay;
    out.pay = { amount, currency, used, actual: used >= 60 ? amount / (used / 3600) : null, planned: doc.budget ? amount / (doc.budget / 3600) : null };
  }
  return out;
}

module.exports = { planOf, splitTotals, position, comparisons, runView, shouldApplyTemplate, splitsFromLss, projectActive, projectTime,
  parseDuration, parsePay, money, norm, STATES };

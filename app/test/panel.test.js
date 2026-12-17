'use strict';
// The panel counts with copies of the app's code: they must be the same files (npm run panel-lib copies them).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('the panel has the same counting code as the app', () => {
  for (const f of ['core.js', 'runs.js', 'splits.js', 'settings.js', 'lease.js', 'data.js', 'timer.js']) {
    const a = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    const b = fs.readFileSync(path.join(__dirname, '..', '..', 'premiere-panel', 'lib', f), 'utf8');
    assert.ok(a === b, `premiere-panel/lib/${f} is out of date: run npm run panel-lib`);
  }
  assert.ok(fs.existsSync(path.join(__dirname, '..', '..', 'premiere-panel', 'lib', 'sampler.ps1')));
});

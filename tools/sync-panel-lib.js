// Copies the app's counting code into the Premiere panel (premiere-panel/lib), so the panel counts exactly the way
// the app does when the app isn't open. Run by `npm run dist`; a test fails if the copies fall behind.
const fs = require('fs'), path = require('path');
const FILES = ['core.js', 'runs.js', 'splits.js', 'settings.js', 'lease.js', 'data.js', 'timer.js'];
const src = path.join(__dirname, '..', 'app', 'src'), dest = path.join(__dirname, '..', 'premiere-panel', 'lib');
fs.mkdirSync(dest, { recursive: true });
for (const f of FILES) fs.copyFileSync(path.join(src, f), path.join(dest, f));
console.log(`Copied ${FILES.join(', ')} to premiere-panel/lib`);
module.exports = { FILES };

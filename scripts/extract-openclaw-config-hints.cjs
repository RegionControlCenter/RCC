// Extract the Korean config hints (label/help per config path) from the pinned Control UI bundle.
const fs = require('fs');
const src = process.argv[2]; const out = process.argv[3];
let s = fs.readFileSync(src, 'utf8');
s = s.replace(/^import\{n as e\}from"[^"]+";/, 'const e=(f)=>()=>f();');
s = s.replace(/export\{[^}]*\};?\s*$/, '');
s += '\n;return function(){n();return t;};';
const get = new Function(s)();
const t = get();
const hints = t.configHints;
const outObj = {};
let n = 0;
for (const [k, v] of Object.entries(hints)) {
  const path = decodeURIComponent(k);
  const label = v.label ? Object.values(v.label)[0] : undefined;
  const help = v.help ? Object.values(v.help)[0] : undefined;
  outObj[path] = help ? [label || '', help] : [label || ''];
  n += 1;
}
fs.writeFileSync(out, JSON.stringify(outObj));
console.log('hints', n, 'bytes', fs.statSync(out).size, 'other keys', Object.keys(t).filter((k) => k !== 'configHints'));

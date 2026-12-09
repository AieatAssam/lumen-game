// A line-end `//` comment must not swallow code: fails on a comment whose text holds a statement (`name = ...;`,
// `name(...);`, `name.x(...);`) after it, the mistake that silently dropped a pickup's effects (review 8).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const files = [], walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|mjs|js)$/.test(f)) files.push(p); } };
walk('src'); walk('scripts');
files.splice(files.indexOf(join('scripts', 'check-comments.mjs')), 1); // its own patterns
const bad = [];
for (const f of files) readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
  const at = l.search(/(^|[^:'"`\\/])\/\/ /); if (at < 0) return;
  const c = l.slice(at);
  const t = c.replace(/^\/\/\s*/, '');
  const segs = t.split(';').map((x) => x.trim()), last = segs.length > 1 ? segs.at(-2) : '';
  const stmt = /;\s*$/.test(t) && /^[a-zA-Z_$][\w$.]*(\s*[-+*]?=\s*[^=]|\()/.test(last); // the last clause is code: x = 1; f();
  const call = /[a-z_$][\w$]*(\.[\w$]+)*\((\)|[^()]*\))\s*;?\s*$/i.test(t) && /[a-z][a-zA-Z]+[A-Z]\w*\(|\.\w+\(|\w\(\)/.test(t.split(' ').slice(-1)[0]); // ends in a code-style call: applyBoons(), a.b(x)
  const assign = /\b[a-z_$][\w$]*(\.[\w$]+)+\s*=\s*[^=\s]/i.test(t); // obj.prop = value
  if (stmt || call || assign) bad.push(`${f}:${i + 1}: ${l.trim().slice(0, 140)}`);
});
if (bad.length) { console.error(`check-comments: code after a // comment:\n${bad.join('\n')}`); process.exit(1); }
console.log(`check-comments: no code after a line-end comment in ${files.length} files`);

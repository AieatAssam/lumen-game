// A line-end `//` comment must not swallow code: fails on a comment whose text holds a statement (`name = ...;`,
// `name(...);`, `name.x(...);`) after it, the mistake that silently dropped a pickup's effects (review 8).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const files = [], walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|mjs|js)$/.test(f)) files.push(p); } };
walk('src'); walk('scripts');
files.splice(files.indexOf(join('scripts', 'check-comments.mjs')), 1); // its own patterns
const bad = [];
function flagged(l) {
  const at = l.search(/(^|[^:'"`\\/])\/\/(?!\/)/); if (at < 0) return false; // with or without a space after it
  const c = l.slice(at);
  const t = c.replace(/^\/\/\s*/, '');
  const segs = t.split(';').map((x) => x.trim()), last = segs.length > 1 ? segs.at(-2) : '';
  const stmt = /;\s*$/.test(t) && /^[a-zA-Z_$][\w$.]*(\s*[-+*]?=\s*[^=]|\()/.test(last); // the last clause is code: x = 1; f();
  const cm = t.match(/([a-z_$][\w$]*(?:\.[\w$]+)*)\(((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*)\)\s*;?\s*$/i); // ends in a call: applyBoons(), applyBoons(p, q), a.b(x), f(g())
  const call = !!cm && (/[a-z][A-Z]/.test(cm[1]) || cm[1].includes('.') || cm[2] === '');
  const camelSet = /(^|\s)[a-z_$][\w$]*([a-z][A-Z]|_)[\w$]*\s*[-+*]?=\s*[^=\s][^=]*;?\s*$/.test(t); // ends in boonT = 0
  const assign = /\b[a-z_$][\w$]*(\.[\w$]+)+\s*=\s*[^=\s]/i.test(t); // obj.prop = value
  return stmt || call || assign || camelSet;
}
for (const f of files) readFileSync(f, 'utf8').split('\n').forEach((l, i) => { if (flagged(l)) bad.push(`${f}:${i + 1}: ${l.trim().slice(0, 140)}`); });
if (bad.length) { console.error(`check-comments: code after a // comment:\n${bad.join('\n')}`); process.exit(1); }

// Self-test: the forms review 10 found slipping through are caught; prose is not.
for (const [l, want] of [['x(); //by place applyBoons()', true], ['x(); // by place applyBoons(p, q)', true], ['x(); // by place boonT = 0', true], ['x(); // by place applyBoons();', true], ['x(); // by place applyBoons(makeProgression())', true], ['x(); // by place applyBoons(makeProgression(initRun()))', true],
  ['x(); // the swing lands at the end of the coil', false], ['x(); // as a swing would (once per beat)', false], ['x(); // 0.3 s = 18 ticks', false]])
  if (flagged(l) !== want) { console.error(`check-comments: self-test: ${l} ${want ? 'not caught' : 'flagged'}`); process.exit(1); }
console.log(`check-comments: no code after a line-end comment in ${files.length} files (self-test passed)`);

// Shader sources: no reversed smoothstep edges (undefined in GLSL ES), no pow of an expression that can go negative
// with a literal exponent 2.0 (use multiplication). Scans string literals in src/ for numeric-edge smoothsteps.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const files = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|glsl)$/.test(f)) files.push(p); } };
walk('src');
const bad = [];
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(/smoothstep\(\s*(-?[0-9.]+)\s*,\s*(-?[0-9.]+)\s*,/g)) if (Number(m[1]) >= Number(m[2])) bad.push(`${f}: ${m[0]}`);
  for (const m of src.matchAll(/pow\(\s*\(([^()]*-[^()]*)\)\s*\*[^,]*,\s*2\.0\s*\)/g)) bad.push(`${f}: ${m[0]}`);
}
if (bad.length) { console.error('check-glsl: undefined GLSL\n' + bad.join('\n')); process.exit(1); }
console.log(`check-glsl: ${files.length} files, no reversed smoothstep edges or signed pow bases`);

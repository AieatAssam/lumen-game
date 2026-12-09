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
  // Symbolic edges too: the second edge the first shrunk, lowered, or a smaller vector literal (JS MathUtils.smoothstep
  // takes the value first and is skipped).
  for (const m of src.matchAll(/(?<![\w.])smoothstep\(/g)) {
    let i = m.index + m[0].length, depth = 0; const args = ['']; 
    for (; i < src.length && args.length < 3; i++) { const ch = src[i]; if (ch === '(') depth++; if (ch === ')') { if (!depth) break; depth--; } if (ch === ',' && !depth) { args.push(''); continue; } args[args.length - 1] += ch; }
    const [e0, e1] = args.map((x) => x.trim().replace(/\s+/g, ' '));
    if (e1 === undefined) continue;
    // Same base, constant offsets: x + 0.01, x - 0.02 (or x, x - c; x + c, x).
    const off = (e) => { const m = e.match(/^(.+?) ([-+]) ([0-9.]+)$/); return m ? [m[1], (m[2] === '-' ? -1 : 1) * Number(m[3])] : [e, 0]; };
    const [b0, o0] = off(e0), [b1, o1] = off(e1);
    if (b0 === b1 && o0 >= o1 && !/^-?[0-9.]+$/.test(b0)) { bad.push(`${f}: smoothstep(${e0}, ${e1}, ...)`); continue; }
    const scaled = e1.match(/^(.+) \* ([0-9.]+)$/), lowered = e1.match(/^(.+) - [0-9.]+$/), raised = e0.match(/^(.+) \+ [0-9.]+$/);
    const vec = [e0, e1].map((x) => x.match(/^vec\d\((-?[0-9.]+)\)$/)?.[1]);
    if ((scaled && scaled[1] === e0 && Number(scaled[2]) < 1) || (lowered && lowered[1] === e0) || (raised && raised[1] === e1) || (vec[0] !== undefined && vec[1] !== undefined && Number(vec[0]) >= Number(vec[1])))
      bad.push(`${f}: smoothstep(${e0}, ${e1}, ...)`);
  }
  for (const m of src.matchAll(/pow\(\s*\(([^()]*-[^()]*)\)\s*\*[^,]*,\s*2\.0\s*\)/g)) bad.push(`${f}: ${m[0]}`);
}
if (bad.length) { console.error('check-glsl: undefined GLSL\n' + bad.join('\n')); process.exit(1); }
console.log(`check-glsl: ${files.length} files, no reversed smoothstep edges or signed pow bases`);

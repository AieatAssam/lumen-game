// Review 5: biomes change in place. No code path in src/ may navigate the document (a navigation makes a new
// AudioContext, loses its activation, and leaves a page the back/forward cache can restore mid-transition).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const files = [], walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.ts$/.test(p)) files.push(p); } };
walk('src');
const bad = [];
for (const f of files) readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
  // Audio: every source comes from the context's createOscillator / createBufferSource, which Music wraps with the
  // one gate (no start while the clock is stopped); a source made any other way would bypass it.
  if (/new (OscillatorNode|AudioBufferSourceNode|ConstantSourceNode|MediaElementAudioSourceNode)\b|createConstantSource|createMediaElementSource/.test(l)) bad.push(`${f}:${i + 1}: audio source outside the gate: ${l.trim().slice(0, 80)}`);
  if (/location\.(reload|replace|assign)\s*\(|location\.href\s*=[^=]|window\.location\s*=[^=]|\bwindow\.open\s*\(/.test(l)) bad.push(`${f}:${i + 1}: ${l.trim().slice(0, 100)}`);
});
if (bad.length) { console.error('check-no-nav: a navigation in src/ (biomes change in place):\n' + bad.join('\n')); process.exit(1); }
console.log(`check-no-nav: no navigation and no ungated audio source in ${files.length} source files`);

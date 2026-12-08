// Tiles PNG files into one contact sheet, each scaled to the same height, for reviewing stills side by side.
// Usage: node scripts/sheet.mjs <out.png> <height> <a.png> <b.png> ...
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
const [out, hArg, ...files] = process.argv.slice(2);
const h = Number(hArg);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 400, height: 400 } });
await p.setContent(`<body style="margin:0;background:#000;display:flex;flex-wrap:wrap;gap:4px;width:${Math.max(400, 2600)}px;font:12px monospace;color:#ccc">${files.map((f) =>
  `<div><img src="data:image/png;base64,${readFileSync(f).toString('base64')}" style="height:${h}px;display:block"><div>${f.split('/').pop()}</div></div>`).join('')}</body>`);
await p.screenshot({ path: out, fullPage: true });
await b.close();
console.log(`Saved ${out}`);

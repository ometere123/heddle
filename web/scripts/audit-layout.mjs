// Layout audit: every route at 360/390/430 px in light and dark. Reports horizontal overflow and the elements causing it.
import { chromium } from '@playwright/test';
const base = process.argv[2] ?? 'http://127.0.0.1:3100';
const routes = ['/', '/sandbox', '/unwind', '/proof', '/how', '/live', '/receipt/ordinary-partial-close/A', '/receipt/ordinary-partial-close/C', '/nope'];
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-proxy-server'] });
let bad = 0;
for (const scheme of ['light', 'dark']) for (const w of [360, 390, 430]) {
  const ctx = await b.newContext({ viewport: { width: w, height: 800 }, colorScheme: scheme });
  const p = await ctx.newPage();
  for (const r of routes) {
    await p.goto(base + r, { waitUntil: 'load' });
    const res = await p.evaluate((vw) => {
      const doc = document.documentElement;
      const offenders = [];
      for (const el of document.querySelectorAll('body *')) {
        const rc = el.getBoundingClientRect();
        if (rc.width > 0 && (rc.right > vw + 1 || rc.left < -1)) {
          let clipped = false; for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o !== 'visible') { clipped = true; break; } }
          if (!clipped) offenders.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} r=${Math.round(rc.right)}`);
        }
      }
      return { sw: doc.scrollWidth, offenders: offenders.slice(0, 4) };
    }, w);
    if (res.sw > w || res.offenders.length) { bad++; console.log(`${scheme} ${w} ${r}: scrollWidth ${res.sw}`, res.offenders.join(' | ')); }
  }
  await ctx.close();
}
await b.close();
console.log(bad ? `${bad} problem(s)` : 'no horizontal overflow on any route/width/scheme');

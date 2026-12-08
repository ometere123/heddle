#!/usr/bin/env node
/**
 * Captures the screenshots a person will see (deviceScaleFactor 2) from a running production server.
 *   pnpm start -p 3100 &   node scripts/screenshots.mjs [outDir] [baseUrl]
 * Chromium is the preinstalled build; nothing is downloaded.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const out = resolve(process.argv[2] ?? '../docs/screenshots');
const base = process.argv[3] ?? 'http://127.0.0.1:3100';
const exe = process.env.PLAYWRIGHT_CHROMIUM_PATH ?? '/opt/pw-browsers/chromium';
const VIEWPORTS = { mobile: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } };
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--no-proxy-server'] });
const errors = [];
for (const [vp, size] of Object.entries(VIEWPORTS)) {
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 2, hasTouch: vp === 'mobile', isMobile: vp === 'mobile', reducedMotion: 'no-preference' });
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && errors.push(`${vp} console: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`${vp} pageerror: ${e.message}`));
  const shot = async (name, opts = {}) => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(out, `${name}-${vp}.png`), ...opts });
  };

  await page.goto(`${base}/`, { waitUntil: 'load' });
  await shot('home');
  await page.screenshot({ path: join(out, `home-full-${vp}.png`), fullPage: true });

  // --- the one journey ---
  await page.goto(`${base}/unwind`, { waitUntil: 'load' });
  await shot('unwind-1-confirm');
  await page.getByText('Yes, these two positions are one strategy.').click();
  await page.getByRole('button', { name: /Confirm and continue/ }).click();
  await shot('unwind-2-quantity');
  await page.locator('label.option').nth(0).click();
  await page.getByRole('button', { name: /^Review/ }).click();
  await shot('unwind-3-review');
  await page.screenshot({ path: join(out, `unwind-3-review-full-${vp}.png`), fullPage: true });
  await page.getByRole('button', { name: /Continue to authorise/ }).click();
  await shot('unwind-4-authorise');
  // hold the bar for ~450ms to show the lockstep weave, then release
  const bar = page.locator('button.hold');
  const box = await bar.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(450);
  await shot('unwind-4-holding');
  await page.mouse.up();
  await page.waitForTimeout(500);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1400);
  await page.mouse.up();
  await page.getByRole('heading', { name: /Woven/ }).waitFor();
  await shot('unwind-5-receipt');
  await page.screenshot({ path: join(out, `unwind-5-receipt-full-${vp}.png`), fullPage: true });
  // --- the proof ---
  await page.goto(`${base}/proof`, { waitUntil: 'load' });
  await shot('proof');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(out, `proof-full-${vp}.png`), fullPage: true });
  await page.locator('#draft-h').scrollIntoViewIfNeeded();
  await shot('proof-draft');
  await page.locator('a[data-cell][data-lane="A"][data-verdict="exposure_leak"]').first().click();
  await page.getByRole('heading', { name: /Check my work/ }).waitFor();
  await shot('proof-sheet');
  await page.getByRole('button', { name: 'Check my work' }).click();
  await page.getByText(/checks passed|failed/).first().waitFor();
  await shot('proof-sheet-verified');
  await page.goto(`${base}/receipt/ordinary-partial-close/C`, { waitUntil: 'load' });
  await shot('receipt-c');
  await ctx.close();
}
await browser.close();
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
console.log('screenshots written to', out);

import { test, expect } from '@playwright/test';

const routes = ['/', '/unwind', '/proof', '/how', '/live', '/sandbox'];

for (const r of routes) {
  test(`route ${r} renders without horizontal overflow`, async ({ page }) => {
    const res = await page.goto(r);
    expect(res?.status()).toBe(200);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(0);
  });
}

test('sandbox: guest session, quote, fresh guarded execution and reset', async ({ page }) => {
  await page.goto('/sandbox');
  await page.getByRole('button', { name: /guest session/i }).click();
  await page.getByRole('button', { name: /get a quote/i }).click();
  await page.getByRole('button', { name: /run in the sandbox/i }).click();
  await expect(page.getByRole('heading', { name: 'Committed' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /reset and try again/i }).click();
  await expect(page.getByRole('button', { name: /get a quote/i })).toBeVisible();
});

test('sandbox self-test route: rejections are genuine guard errors, commits are fresh', async ({ request }) => {
  const r = await request.get('/api/sandbox/selftest');
  const j = await r.json();
  expect(j.ok).toBe(true);
  const by = Object.fromEntries(j.steps.map((s: { label: string }) => [s.label, s]));
  expect(by['cost-bound-too-tight-rejected'].guardError).toBe('CostBoundViolated');
  expect(by['min-proceeds-too-high-rejected'].guardError).toBe('ProceedsBelowMinimum');
  expect(by['thin-book-partial-fill-rejected'].guardError).toBe('PerpDeltaMismatch');
  expect(by['valid-400'].outcome).toBe('committed');
  expect(by['second-op-200-on-resulting-state'].outcome).toBe('committed');
});

test('portfolio rejects an invalid address', async ({ request }) => {
  const r = await request.get('/api/portfolio?address=not-an-address');
  expect(r.status()).toBeGreaterThanOrEqual(400);
});

import { test, expect } from '@playwright/test';

const origin = process.env.DEMO_URL;
test.skip(!origin, 'Set DEMO_URL for a live test that uses the configured AI quota.');
test.use({ viewport: { width: 1280, height: 820 }, channel: process.env.BROWSER_CHANNEL || undefined });

test('a guest can index, ask, verify a source and remove the index', async ({ page, browser }) => {
  test.setTimeout(240000);
  const repo = 'sindresorhus/escape-string-regexp';
  await page.goto(origin);
  await expect(page.getByText('Database connected')).toBeVisible();
  await expect(page.getByText(/Your indexed repositories/)).toBeVisible();
  await page.screenshot({ path: 'docs/screenshots/workspace.png' });
  await page.getByLabel('Public GitHub URL').fill('https://github.com/' + repo);
  const ingest = page.waitForResponse((r) => r.url().endsWith('/api/repos/ingest'));
  await page.getByRole('button', { name: 'Index repository' }).click();
  const response = await ingest;
  expect(response.status()).toBe(202);
  const { statusUrl } = await response.json();
  const status = new URL(statusUrl, origin);
  expect(status.origin).toBe(new URL(origin).origin);
  expect(status.pathname).toMatch(/^\/api\/repos\/[a-f0-9]{24}$/);
  try {
    const other = await browser.newContext();
    try {
      expect((await other.request.get(status.href)).status()).toBe(404);
    } finally {
      await other.close();
    }
    await expect
      .poll(
        async () => {
          const { repo: item } = await (await page.request.get(status.href)).json();
          if (item.status === 'failed') throw new Error(item.error);
          return item.status;
        },
        { timeout: 100000, intervals: [2500] }
      )
      .toBe('ready');
    const input = page.locator('#question');
    await expect(input).toBeEnabled({ timeout: 10000 });
    await input.fill('How does escapeStringRegexp handle a hyphen and why? Cite index.js.');
    const chat = page.waitForResponse((r) => r.url().endsWith('/api/chat'), { timeout: 110000 });
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    const answer = await chat;
    expect(answer.status()).toBe(200);
    const result = await answer.json();
    expect(result.meta.outcome).toBe('answered');
    expect(result.sources.some((s) => s.filePath === 'index.js')).toBeTruthy();
    await expect(
      page.getByRole('region', { name: 'Cited sources' }).getByRole('link').first()
    ).toHaveAttribute('href', /github\.com\/sindresorhus\/escape-string-regexp\/blob\/.+#L\d+-L\d+/);
    await page.locator('article').screenshot({ path: 'docs/screenshots/answer.png', animations: 'disabled' });
    await page.getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('button', { name: 'Yes, delete' }).click();
    await expect(page.getByText(/Your indexed repositories/)).toBeVisible();
    expect((await page.request.get(status.href)).status()).toBe(404);
  } finally {
    const current = await page.request.get(status.href);
    if (current.ok()) await page.request.delete(status.href);
  }
});

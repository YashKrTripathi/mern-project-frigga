import { test, expect } from '@playwright/test';
import { preview } from 'vite';

test.use({ channel: process.env.BROWSER_CHANNEL || undefined });

// Run after building the client. Fixtures avoid using GitHub or AI quota.
test('long answers and source lines stay inside the chat column', async ({ page }) => {
  const server = await preview({ root: 'client', preview: { host: '127.0.0.1', port: 0 } });
  try {
    const name = 'YashKrTripathi/mern-project-frigga';
    const repo = { id: '1', name, url: 'https://github.com/' + name, status: 'ready', fileCount: 107, chunkCount: 879 };
    const line = 'someLongIdentifier'.repeat(25);
    const responses = {
      '/api/github/session': { user: null },
      '/api/health': { database: 'connected' },
      '/api/repos': { repos: [repo] },
      '/api/repos/1': { repo, audit: { queries: 0 } },
      '/api/chat': {
        answer: 'See `' + line + '`\n\n```js\n' + line + '\n```',
        toolsUsed: ['read_file'],
        sources: [{ filePath: 'src/' + line.slice(0, 120) + '.ts', startLine: 1, endLine: 1, snippet: line }],
        meta: { outcome: 'answered', model: 'test', tokenCount: 100, iterations: 1, responseTimeMs: 50 }
      }
    };
    await page.route('**/api/**', route => route.fulfill({ json: responses[new URL(route.request().url()).pathname] }));
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator('#question').fill('Explain ' + line);
    const ask = page.getByRole('button', { name: 'Ask', exact: true });
    await ask.click();
    await expect(page.locator('article pre')).toHaveCount(2);
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1536, 1024, 851, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'page overflow at ' + width).toBe(0);
      await ask.scrollIntoViewIfNeeded();
      await expect(ask).toBeInViewport({ ratio: 1 });
      for (const block of await page.locator('article pre').all()) {
        expect(await block.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === 'auto')).toBe(true);
      }
    }
  } finally {
    await server.close();
  }
});

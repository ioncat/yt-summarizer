// UI test fixture: every page is watched for console errors and 5xx answers; a test fails on any of them unless it is listed
// as expected in that test (expectedConsole). The `api` fixture is a request context on the test BACKEND (9110), for seeding.
import { test as base, expect, request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';
import { BACKEND_PORT } from './env';

type Watch = { errors: string[]; expectedConsole: RegExp[] };

export const test = base.extend<{ api: APIRequestContext; watch: Watch }>({
  api: async ({}, use) => {
    const ctx = await pwRequest.newContext({ baseURL: `http://127.0.0.1:${BACKEND_PORT}` });
    await use(ctx);
    await ctx.dispose();
  },
  watch: [async ({ page }, use, testInfo) => {
    const w: Watch = { errors: [], expectedConsole: [] };
    page.on('console', (m) => { if (m.type() === 'error') w.errors.push(`console: ${m.text()}`); });
    page.on('pageerror', (e) => w.errors.push(`pageerror: ${e.message}`));
    page.on('response', (r) => { if (r.status() >= 500) w.errors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`); });
    await use(w);
    const unexpected = w.errors.filter((e) => !w.expectedConsole.some((re) => re.test(e)));
    // an allowed error is still recorded in the report, so it is seen and counted, never silently dropped
    for (const e of w.errors.filter((x) => !unexpected.includes(x))) testInfo.annotations.push({ type: 'allowed-error', description: e });
    expect(unexpected, 'console errors or 5xx answers on the page').toEqual([]);
  }, { auto: true }],
});

export { expect };

/** The page has no horizontal scroll (the layout fits its width). */
export async function noHorizontalScroll(page: Page): Promise<void> {
  const { sw, cw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(sw, `page scroll width ${sw} > viewport ${cw}`).toBeLessThanOrEqual(cw + 1);
}

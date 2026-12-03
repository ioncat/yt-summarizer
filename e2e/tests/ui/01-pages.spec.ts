// Part 3: the real frontend (Vite on 3101, proxying to the test backend) driven in Chromium.
// Data is seeded through the test backend's API; every page is watched for console errors and 5xx (helpers/ui.ts).
import { addBulk, runOne, vid, waitItem, waitRunning, yt } from '../../helpers/api';
import { expect, noHorizontalScroll, test } from '../../helpers/ui';

test.describe('Home', () => {
  test('@S2 add one link: the note says added, the item runs to done', async ({ page, api }) => {
    const id = vid('ok');
    await page.goto('/');
    await page.getByRole('textbox').first().fill(yt(id));
    await page.getByRole('button', { name: 'Add to queue' }).click();
    await expect(page.getByText(/Added to the queue/)).toBeVisible();
    const item = (await (await api.get('/api/queue')).json()).items.find((x: { video_id: string }) => x.video_id === id);
    expect(item).toBeTruthy();
    expect((await waitItem(api, item.id)).status).toBe('done');
  });

  test('several links: one report line per link', async ({ page, api }) => {
    const a = vid('ok');
    await page.goto('/');
    await page.getByRole('textbox').first().fill([yt(a), 'https://example.com/x', yt(a)].join('\n'));
    await page.getByRole('button', { name: /Add (to queue|all)/ }).click();
    await expect(page.getByText(/added to the queue/i).first()).toBeVisible();
    await expect(page.getByText(/not a YouTube link/i)).toBeVisible();
    await expect(page.getByText(/duplicate in the list/i)).toBeVisible();
    const item = (await (await api.get('/api/queue')).json()).items.find((x: { video_id: string }) => x.video_id === a);
    await waitItem(api, item.id);
  });

  test('Download ticked on a processed video: the note follows the download to done', async ({ page, api }) => {
    const id = vid('ok');
    expect((await runOne(api, id, ['extract'])).status).toBe('done');
    await page.goto('/');
    await page.getByRole('textbox').first().fill(yt(id));
    await page.getByRole('checkbox', { name: /^Download/ }).check();
    await page.getByRole('button', { name: 'Add to queue' }).click();
    await expect(page.getByText(/Already processed\. Download queued/)).toBeVisible();
    await expect(page.getByText(/Download done/)).toBeVisible({ timeout: 30_000 });
  });
});

test.describe('Queue page', () => {
  test('@stop a waiting row is cancelled, the running row is stopped and ends skipped', async ({ page, api }) => {
    const slow = vid('slowllm');
    const blocker = await addBulk(api, [yt(slow)], ['extract', 'cleanup']);
    await waitRunning(api, blocker.body.ids[0]);
    const waiting = vid('ok');
    await addBulk(api, [yt(waiting)], ['extract']);

    await page.goto('/queue');
    await expect(page.getByRole('heading', { name: 'Processing Queue' })).toBeVisible();
    const waitingRow = page.getByRole('row').filter({ hasText: waiting });
    await expect(waitingRow).toBeVisible();
    await waitingRow.getByTitle('Cancel: take it out of the queue').click();
    await expect(waitingRow).toHaveCount(0);

    const runningRow = page.getByRole('row').filter({ hasText: slow });
    await runningRow.getByTitle(/Cancel: stop the running job/).click();
    await expect(runningRow.getByText('skipped')).toBeVisible({ timeout: 40_000 });
  });
});

test.describe('History', () => {
  test('@S4 search, favorite, a download-only entry with its badge and link', async ({ page, api }) => {
    const id = vid('ok');
    const dl = vid('nosubs');
    expect((await runOne(api, id, ['extract'])).status).toBe('done');
    expect((await runOne(api, dl, ['extract', 'download'])).status).toBe('partial');

    await page.goto('/history');
    const search = page.getByPlaceholder('Search by title or channel...');
    await search.fill(id);
    const row = page.getByText(`E2E video ${id}`);
    await expect(row).toBeVisible();
    await expect(page.getByText(`E2E video ${dl}`)).toHaveCount(0);

    await page.getByTitle('Add to favorites').first().click();
    await expect(page.getByTitle('Remove from favorites').first()).toBeVisible();
    expect((await (await api.get(`/api/result/${id}`)).json()).is_favorite).toBe(true);

    await search.fill(dl);
    await expect(page.getByText('download only')).toBeVisible();
    const link = page.getByRole('link', { name: new RegExp(`Get the saved file of E2E video ${dl}`) });
    await expect(link).toHaveAttribute('href', `/api/downloads/${dl}`);
  });
});

test.describe('Result page', () => {
  // Known app finding (reported, NS-17): laying out the mind map before its box has a size throws Chromium's exact
  // "Failed to read the 'value' property from 'SVGLength': Could not resolve relative length." It is allowed ONLY in the one
  // test that must render a mind map (the HTML-as-text check) and is listed in the report as an allowed-error annotation.
  const MINDMAP_SVGLENGTH = /^pageerror: Failed to read the 'value' property from 'SVGLength': Could not resolve relative length\.$/;

  test('@S5 a result with text: the tabs show the texts', async ({ page, api }) => {
    // no mind map stage: the result page opens on the Mind Map tab when a map exists, and the map is covered by the test below
    const id = vid('ok');
    expect((await runOne(api, id, ['extract', 'cleanup', 'summary'], 90_000)).status).toBe('done');
    await page.goto(`/result/${id}`);
    await expect(page.getByRole('heading', { name: `E2E video ${id}` })).toBeVisible();
    for (const tab of ['Mind Map', 'Subtitles', 'Cleaned', 'Summary']) await expect(page.getByRole('button', { name: tab, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Summary', exact: true }).click();
    await expect(page.getByText(/E2E summary/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
    await expect(page.getByText(/synthetic test video/).first()).toBeVisible();
  });

  test('a download-only result is minimal and links the file', async ({ page, api }) => {
    const id = vid('nosubs');
    expect((await runOne(api, id, ['extract', 'download'])).status).toBe('partial');
    await page.goto(`/result/${id}`);
    await expect(page.getByText('download only')).toBeVisible();
    await expect(page.getByText(/no subtitles, so there is no text/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Get the saved file' })).toHaveAttribute('href', `/api/downloads/${id}`);
    await expect(page.getByRole('button', { name: 'Summary', exact: true })).toHaveCount(0);
  });

  test('model output with HTML is shown as text, never run as HTML', async ({ page, api, watch }) => {
    watch.expectedConsole.push(MINDMAP_SVGLENGTH);
    const id = vid('xss');
    expect((await runOne(api, id, ['extract', 'cleanup', 'summary', 'mindmap'], 90_000)).status).toBe('done');
    const r = await (await api.get(`/api/result/${id}`)).json();
    expect(r.summary_text).toContain('<img src=x');                         // the fake really sent HTML
    await page.goto(`/result/${id}`);
    await page.getByRole('button', { name: 'Summary', exact: true }).click();
    await expect(page.getByText(/<img src=x onerror=/).first()).toBeVisible();     // shown as plain text
    for (const tab of ['Summary', 'Mind Map', 'Cleaned']) {
      await page.getByRole('button', { name: tab, exact: true }).click();
      await page.waitForTimeout(500);
      expect(await page.locator('img[src="x"]').count(), tab).toBe(0);
      expect(await page.evaluate(() => (window as unknown as { __e2eXss?: number }).__e2eXss), tab).toBeUndefined();
    }
  });
});

test.describe('Settings', () => {
  test('@S6 General: download quality is saved; File Storage lists the downloads', async ({ page, api }) => {
    const id = vid('nosubs');
    expect((await runOne(api, id, ['extract', 'download'])).status).toBe('partial');
    try {
      await page.goto('/settings');
      await page.getByRole('button', { name: 'General', exact: true }).click();
      const quality = page.locator('div:has(> label:text-is("Quality")) select');
      await quality.selectOption('720p');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(async () => (await (await api.get('/api/settings')).json()).app.download_default_quality).toBe('720p');

      await page.getByRole('button', { name: 'File Storage', exact: true }).click();
      await expect(page.getByText(/Downloads storage/i)).toBeVisible();
      // NS-23: the card shows the name the file is sent under; the title says the name kept on disk
      const link = page.locator(`a[href="/api/downloads/${id}"]`);
      await expect(link).toHaveText(`E2E video ${id} [${id}].mp4`);
      await expect(link).toHaveAttribute('title', `Kept on disk as ${id}.mp4`);
    } finally {
      await api.put('/api/settings/app', { data: { download_default_quality: 'best' } });
    }
  });
});

test.describe('layout at 768 px', () => {
  test.use({ viewport: { width: 768, height: 1000 } });
  for (const path of ['/', '/history', '/queue', '/settings']) {
    test(`no horizontal scroll on ${path}`, async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      await noHorizontalScroll(page);
    });
  }
});

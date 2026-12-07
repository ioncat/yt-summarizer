// The Queue page's Remove button (commit 82c5141): every finished row has one, a running row has none, and Remove drops only
// the queue record: the video, its text, its step runs and its files stay.
import { addBulk, listDownloads, queueItems, result, runOne, vid, waitItem, waitRunning, yt } from '../../helpers/api';
import { expect, test } from '../../helpers/ui';

const REMOVE = 'Remove from the queue';

test.describe('Queue page: Remove on finished rows', () => {
  test('@stop a Stopped download ends skipped; Remove drops the row, the video and its step runs stay', async ({ page, api }) => {
    const id = vid('slowdl');
    const { body } = await addBulk(api, [yt(id)], ['extract', 'download']);
    const qid = body.ids[0];
    await waitRunning(api, qid);

    await page.goto('/queue');
    const row = page.getByRole('row').filter({ hasText: id });
    await expect(row.getByRole('button', { name: REMOVE })).toHaveCount(0);           // running: Stop only
    await row.getByTitle(/Cancel: stop the running job/).click();
    await expect(row.getByText('skipped')).toBeVisible({ timeout: 40_000 });

    await row.getByRole('button', { name: REMOVE }).click();
    await expect(row).toHaveCount(0);
    expect((await queueItems(api)).find((x) => x.id === qid)).toBeUndefined();
    await page.reload();
    await expect(page.getByRole('row').filter({ hasText: id })).toHaveCount(0);        // gone for good, not only hidden

    const res = await result(api, id);                                                // the video and its runs stay
    expect(res.formatted_text).toContain('synthetic test video');
    expect(res.stages.download.status).toBe('cancelled');
    expect(listDownloads().filter((n) => n.startsWith(id))).toEqual([]);
  });

  test('a download-only partial row: Remove keeps the History entry, its file link and the file', async ({ page, api }) => {
    const id = vid('nosubs');
    const item = await runOne(api, id, ['extract', 'download']);
    expect(item.status).toBe('partial');

    await page.goto('/queue');
    const row = page.getByRole('row').filter({ hasText: id });
    await expect(row.getByText('partial')).toBeVisible();
    await row.getByRole('button', { name: REMOVE }).click();
    await expect(row).toHaveCount(0);
    expect((await queueItems(api)).find((x) => x.id === item.id)).toBeUndefined();

    await page.goto('/history');
    await page.getByPlaceholder('Search by title or channel...').fill(id);
    await expect(page.getByRole('link', { name: new RegExp(`Get the saved file of E2E video ${id}`) })).toHaveAttribute('href', `/api/downloads/${id}`);
    await expect(page.getByText('download only')).toHaveCount(1);              // (after the search has filtered the list to this video)

    expect(listDownloads()).toContain(`${id}.mp4`);
    const storage = await (await api.get('/api/settings/storage/downloads')).json();
    expect(storage.files).toContainEqual(expect.objectContaining({ name: `${id}.mp4`, link: `/api/downloads/${id}` }));
    expect((await api.head(`/api/downloads/${id}`)).status()).toBe(200);
  });

  test('a done row has Remove and the result page still works after it; a running row has none', async ({ page, api }) => {
    const done = vid('ok');
    const doneItem = await runOne(api, done, ['extract', 'cleanup', 'summary']);
    expect(doneItem.status).toBe('done');

    const slow = vid('slowllm');
    const blocker = await addBulk(api, [yt(slow)], ['extract', 'cleanup']);
    await waitRunning(api, blocker.body.ids[0]);
    try {
      await page.goto('/queue');
      const runningRow = page.getByRole('row').filter({ hasText: slow });
      await expect(runningRow.getByTitle(/Cancel: stop the running job/)).toBeVisible();
      await expect(runningRow.getByRole('button', { name: REMOVE })).toHaveCount(0);

      const doneRow = page.getByRole('row').filter({ hasText: done });
      await doneRow.getByRole('button', { name: REMOVE }).click();
      await expect(doneRow).toHaveCount(0);
      expect((await queueItems(api)).find((x) => x.id === doneItem.id)).toBeUndefined();

      await page.goto(`/result/${done}`);
      await expect(page.getByRole('heading', { name: `E2E video ${done}` })).toBeVisible();
      await page.getByRole('button', { name: 'Summary', exact: true }).click();
      await expect(page.getByText(/E2E summary/).first()).toBeVisible();
    } finally {
      await api.post(`/api/queue/${blocker.body.ids[0]}/cancel`);
      await waitItem(api, blocker.body.ids[0]);
    }
  });
});

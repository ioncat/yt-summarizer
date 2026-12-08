// Commits 322c7c7 + 81b7ced: chat answers follow the MD toggle. With MD on a Markdown table in an answer is a real <table>;
// with MD off the same answer is plain text; the choice survives a reload; HTML in an answer is always text.
// The chat history is seeded through the API (PUT /api/result/{id}/chat): no LLM request is made.
import { runOne, vid } from '../../helpers/api';
import { expect, test } from '../../helpers/ui';

const TABLE = [
  'Here is the plan:',
  '',
  '| Exercise | Sets | Reps |',
  '| :--- | :--- | :--- |',
  '| Bench press | 3 | 10 |',
  '| Rows | 4 | 12 |',
  '',
  'Done **bold**.',
].join('\n');

test.describe('Chat answers and the MD toggle', () => {
  test('a table in a chat answer: <table> with MD on, plain text with MD off, the choice persists', async ({ page, api }) => {
    const id = vid('ok');
    expect((await runOne(api, id, ['extract'])).status).toBe('done');
    const put = await api.put(`/api/result/${id}/chat`, {
      data: { messages: [{ role: 'user', content: 'Give me the plan as a table' }, { role: 'assistant', content: TABLE }] },
    });
    expect(put.ok()).toBeTruthy();

    await page.goto(`/result/${id}`);
    await page.getByRole('button', { name: /^Chat/ }).click();
    const md = page.getByRole('button', { name: 'MD', exact: true });
    await expect(md).toHaveAttribute('title', 'Enable Markdown rendering');             // off by default
    await expect(page.getByText('| Exercise | Sets | Reps |')).toBeVisible();           // the answer as plain text
    await expect(page.getByText('Done **bold**.')).toBeVisible();
    await expect(page.locator('table:visible')).toHaveCount(0);

    await md.click();
    await expect(md).toHaveAttribute('title', /Markdown ON/);
    const table = page.locator('table:visible');
    await expect(table).toHaveCount(1);
    await expect(table.locator('thead th')).toHaveText(['Exercise', 'Sets', 'Reps']);
    await expect(table.locator('tbody tr')).toHaveCount(2);
    await expect(table.locator('tbody tr').first().locator('td')).toHaveText(['Bench press', '3', '10']);
    await expect(page.getByText('| Exercise | Sets | Reps |')).toHaveCount(0);
    await expect(page.locator('strong', { hasText: 'bold' })).toBeVisible();

    await page.reload();                                                                  // the choice persists
    await page.getByRole('button', { name: /^Chat/ }).click();
    await expect(page.getByRole('button', { name: 'MD', exact: true })).toHaveAttribute('title', /Markdown ON/);
    await expect(page.locator('table:visible')).toHaveCount(1);

    await page.getByRole('button', { name: 'MD', exact: true }).click();                  // back to plain text
    await expect(page.locator('table:visible')).toHaveCount(0);
    await expect(page.getByText('| Exercise | Sets | Reps |')).toBeVisible();
  });

  test('HTML in a chat answer stays text with MD on', async ({ page, api }) => {
    const id = vid('ok');
    expect((await runOne(api, id, ['extract'])).status).toBe('done');
    const html = 'Look: <img src=x onerror="window.__e2eXss=3"> and <script>window.__e2eXss=4</script>';
    expect((await api.put(`/api/result/${id}/chat`, { data: { messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: html }] } })).ok()).toBeTruthy();

    await page.goto(`/result/${id}`);
    await page.getByRole('button', { name: /^Chat/ }).click();
    await page.getByRole('button', { name: 'MD', exact: true }).click();
    await expect(page.getByText(/<img src=x onerror=/)).toBeVisible();                    // shown as characters
    expect(await page.locator('img[src="x"]').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __e2eXss?: number }).__e2eXss)).toBeUndefined();
  });
});

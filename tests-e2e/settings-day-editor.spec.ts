import { test, expect } from '@playwright/test';

/**
 * Regression: in Settings -> Schedule and time off, picking a day opened its
 * editor below the calendar - off screen on a laptop, with the sticky Save
 * bar over its top edge - so the click seemed to open a blank strip. The
 * editor now comes into view (clear of the Save bar) and takes focus, and
 * marking a day as weekly off saves.
 */
let originalDays = '';
test.beforeAll(async ({ request }) => {
  originalDays = ((await (await request.get('/api/settings')).json()).workingDays as string) || '';
});
test.afterAll(async ({ request }) => {
  await request.post('/api/settings', { data: { workingDays: originalDays } });
});

test('picking a day on a laptop screen brings its editor into view, and a weekly off saves', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/settings?section=calendar');
  const days = page.locator('button[data-day-kind]');
  await expect(days.first()).toBeVisible({ timeout: 20_000 });

  // A weekday in the middle of the month: the 11th.
  const day = days.filter({ hasText: /^11$/ });
  await day.scrollIntoViewIfNeeded();
  const label = (await day.getAttribute('aria-label'))!;
  await day.click();

  const editor = page.getByRole('group', { name: label.split(':')[0] });
  await expect(editor).toBeFocused();
  // Fully on screen and clear of the sticky Save bar.
  await expect.poll(async () => {
    const box = (await editor.boundingBox())!;
    const bar = (await page.getByRole('button', { name: 'Save changes' }).boundingBox())!;
    return box.y >= 0 && box.y + box.height <= bar.y;
  }, { timeout: 5_000 }).toBe(true);

  await editor.getByText('Weekly off', { exact: true }).click();
  await editor.getByRole('button', { name: 'Apply' }).click();
  await expect(editor.getByText(/Saved: 1 day set to weekly off/)).toBeVisible();
  const saved = (await (await page.request.get('/api/settings')).json()).workingDays as string;
  const key = await page.evaluate(() => {
    const m = document.querySelector('#sched-range-from') as HTMLInputElement | null;
    return m?.value ?? '';
  });
  expect(saved).toContain(`${key}:off`);
  // The same cell (found by its date - its text now reads "11 Off").
  await expect(page.locator(`button[data-day-kind][aria-label^="${label.split(':')[0]}:"]`)).toHaveAttribute('data-day-kind', 'weeklyOff');
});

import { test, expect, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * Holidays and closures (a Christmas break, Easter, a public holiday): set
 * from Today's day status or from Settings, shown as days off, and never
 * taken from the leave allowance.
 */

let original: Record<string, unknown> | null = null;
test.afterAll(async ({ request }) => {
  if (original) {
    const { workingDays, leaveAllowance } = original;
    await request.post('/api/settings', { data: { workingDays, leaveAllowance } }).catch(() => {});
  }
});

const addDays = (key: string, n: number) => {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

async function setup(page: Page) {
  const s = await (await page.request.get('/api/settings')).json();
  original ??= s;
  const tz = (s.timezone as string) || 'UTC';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return { today, stored: async () => ((await (await page.request.get('/api/settings')).json()).workingDays as string) || '' };
}

test('a holiday set from Today is a day off that leaves the leave allowance alone', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { today, stored } = await setup(page);
  // Two days away, in this year so the year's allowance is the one shown.
  const step = addDays(today, 2).startsWith(today.slice(0, 4)) ? 1 : -1;
  const day = addDays(today, 2 * step);
  const cleaned = (original!.workingDays as string || '').split(',').filter((e) => e.split(':')[0] !== day).join(',');
  await page.request.post('/api/settings', { data: { workingDays: cleaned, leaveAllowance: 25 } });
  const leaveBefore = (await stored()).split(',').filter((e) => e.startsWith(today.slice(0, 4)) && e.split(':')[1] === 'leave').length;

  await page.goto('/');
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: step > 0 ? 'Next day' : 'Previous day' }).click();
  await page.getByTitle('Change the status of this day').click();
  await page.getByLabel('Status').selectOption('holiday');
  await expect(page.getByText('It isn’t taken from your leave allowance.')).toBeVisible();
  await page.getByRole('button', { name: 'Christmas break' }).click();
  await expect(page.getByLabel('Reason (required)')).toHaveValue('Christmas break');
  await expect(page.getByRole('button', { name: 'Christmas break' })).toHaveAttribute('aria-pressed', 'true');
  expect((await new AxeBuilder({ page }).include('.fixed').analyze()).violations).toEqual([]);
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  const status = page.getByTitle('Change the status of this day');
  await expect(status).toHaveText('Christmas break');
  await expect(status).toHaveAttribute('data-day-kind', 'holiday');
  await expect.poll(stored).toContain(`${day}:holiday:Christmas break`);

  // Settings: still the same leave left, and the holiday counted apart.
  await page.goto('/settings?section=calendar');
  const leaveCard = page.locator('[data-day-kind="leave"]').filter({ has: page.getByLabel('Days allowed') });
  await expect(leaveCard).toContainText(`${25 - leaveBefore}days left`);
  await expect(page.getByText(/holiday (or|and) closure days? in \d{4}, not taken from your leave/)).toBeVisible();
});

test('Settings marks a closure over a stretch, weekends left alone', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  const { today, stored } = await setup(page);
  let monday = addDays(today, 21);
  while (new Date(`${monday}T12:00:00Z`).getUTCDay() !== 1) monday = addDays(monday, 1);
  const sunday = addDays(monday, 6);
  const cleaned = (original!.workingDays as string || '').split(',').filter((e) => { const d = e.split(':')[0]; return !(d >= monday && d <= sunday); }).join(',');
  await page.request.post('/api/settings', { data: { workingDays: cleaned } });

  await page.goto('/settings?section=calendar');
  await page.waitForLoadState('networkidle');
  const daysPart = page.getByRole('region', { name: 'Working days and time off' });
  await daysPart.getByRole('button', { name: /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), / }).first().click();
  const panel = page.getByRole('group', { name: /.+/ }).filter({ has: page.getByLabel('From') });
  await panel.getByLabel('From').fill(monday);
  await panel.getByLabel('To').fill(sunday);
  await panel.getByText('Holiday or closure', { exact: true }).click();
  await panel.getByRole('button', { name: 'University closure' }).click();
  await expect(panel.getByLabel('Reason (optional)')).toHaveValue('University closure');
  await panel.getByRole('button', { name: 'Apply to 5 days' }).click();
  await expect(panel.getByText('Saved: 5 days set to holiday or closure.')).toBeVisible();

  const wd = await stored();
  for (let i = 0; i < 5; i++) expect(wd).toContain(`${addDays(monday, i)}:holiday:University closure`);
  expect(wd).not.toContain(`${addDays(monday, 5)}:holiday`);
  expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);
});

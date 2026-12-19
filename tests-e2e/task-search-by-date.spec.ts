import { test, expect, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { uniqueName } from './helpers';

/**
 * Finding a task on Tasks by its name or its date, whatever day is showing,
 * and changing its date from the result. The calendar button beside the week
 * opens any day.
 */

const created: string[] = [];
test.afterAll(async ({ request }) => {
  for (const id of created) await request.delete(`/api/tasks/${id}`).catch(() => {});
});

async function setup(page: Page) {
  const tz = ((await (await page.request.get('/api/settings')).json()).timezone as string) || 'UTC';
  const dayOf = (d: string | Date) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
  const today = dayOf(new Date());
  const plus = (n: number) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const part = (key: string, o: Intl.DateTimeFormatOptions) => new Date(`${key}T12:00:00Z`).toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
  const typed = (key: string) => `${Number(key.slice(8))} ${part(key, { month: 'long' })} ${key.slice(0, 4)}`;
  const label = (key: string) => `${part(key, { weekday: 'short' })} ${part(key, { day: 'numeric' })} ${part(key, { month: 'short' })} ${key.slice(0, 4)}`;
  const make = async (name: string, date: string) => {
    const res = await page.request.post('/api/tasks', { data: { name, date, estimatedTime: 1 } });
    expect(res.ok()).toBeTruthy();
    const id = (await res.json()).id as string;
    created.push(id);
    return id;
  };
  const dateOf = async (id: string) => dayOf((await (await page.request.get(`/api/tasks/${id}`)).json()).date);
  return { today, plus, typed, label, make, dateOf };
}

test('find a task on another day by name or full date, and change its date', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { plus, typed, label, make, dateOf } = await setup(page);
  const [far, moved] = [plus(47), plus(53)];
  const name = uniqueName('E2E far task');
  const id = await make(name, far);
  const other = await make(uniqueName('E2E other far task'), plus(48));

  await page.goto('/tasks');
  const row = page.locator(`#task-row-${id}`);
  const search = page.getByLabel('Find a task');
  await expect(search).toBeVisible();
  await expect(row).toHaveCount(0); // today is showing

  // By name.
  await search.fill(name.toUpperCase());
  await expect(row).toBeVisible();
  const date = row.getByRole('button', { name: 'Move task' });
  await expect(date).toHaveText(label(far));

  // By full date, in two spellings: only that day's tasks.
  for (const q of [typed(far), far]) {
    await search.fill(q);
    await expect(row).toBeVisible();
    await expect(page.locator(`#task-row-${other}`)).toHaveCount(0);
    await expect(page.getByText(`for ${label(far)}`)).toBeVisible();
  }
  expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);

  // Change the date from the result.
  await search.fill(name);
  await date.click();
  await expect(page.getByLabel('New date')).toHaveValue(far);
  await page.getByLabel('New date').fill(moved);
  await page.getByRole('button', { name: 'Move task', exact: true }).last().click();
  await expect(date).toHaveText(label(moved));
  expect(await dateOf(id)).toBe(moved);

  // The rest of the task is editable from there too.
  await row.getByRole('button', { name: 'Edit task' }).click();
  await expect(page.getByLabel('Task name')).toHaveValue(name);
  await page.keyboard.press('Escape');

  // Nothing found says what was looked for.
  await search.fill('no such task zzq');
  await expect(page.getByText('No task matches “no such task zzq”')).toBeVisible();
});

test('the calendar button beside the week opens any day', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { plus, label, make } = await setup(page);
  const far = plus(75);
  const id = await make(uniqueName('E2E picked day'), far);
  await page.goto('/tasks');
  const row = page.locator(`#task-row-${id}`);
  await expect(page.getByRole('button', { name: 'Go to a date' })).toBeVisible();
  await page.getByLabel('Find a task').fill('something else');
  await page.getByTestId('go-to-date').fill(far);
  await expect(row).toBeVisible();
  await expect(page.getByLabel('Find a task')).toHaveValue('');
  await expect(page.getByText(`on ${label(far)}`)).toBeVisible();
});

test('on a phone the whole week and the calendar button fit the screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/tasks');
  for (const name of ['Next week', 'Go to a date']) {
    const box = (await page.getByRole('button', { name }).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(375);
  }
});

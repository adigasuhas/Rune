import { test, expect, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { uniqueName } from './helpers';

/**
 * A task scheduled across several time slots: its circle opens "Mark time
 * slots done" with every slot ticked, and the dialog's button marks the task
 * done (its slots too). Unticking a slot of a finished task and saving puts
 * it back In progress.
 */

const created: string[] = [];
test.afterAll(async ({ request }) => {
  for (const id of created) await request.delete(`/api/tasks/${id}`).catch(() => {});
});

async function today(page: Page) {
  const tz = ((await (await page.request.get('/api/settings')).json()).timezone as string) || 'UTC';
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

async function state(page: Page, id: string) {
  const task = await (await page.request.get(`/api/tasks/${id}`)).json();
  const events = ((await (await page.request.get('/api/calendar')).json()) as Array<{ taskId: string; completed: boolean }>)
    .filter((e) => e.taskId === id);
  return { status: task.status as string, done: events.filter((e) => e.completed).length, total: events.length };
}

async function dismissReflection(page: Page) {
  const reflection = page.getByRole('dialog').filter({ has: page.locator('#reflection-title') });
  if (await reflection.isVisible().catch(() => false)) await reflection.getByRole('button', { name: 'Not now' }).click();
}

test('the circle then the button marks a multi-slot task done', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const res = await page.request.post('/api/tasks', {
    data: {
      name: uniqueName('E2E two slots'),
      date: await today(page),
      slots: [{ startTime: '03:10', endTime: '03:40' }, { startTime: '04:10', endTime: '04:40' }],
    },
  });
  expect(res.ok()).toBeTruthy();
  const task = await res.json();
  created.push(task.id);

  await page.goto('/tasks');
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'List' }).click();
  const row = page.locator(`#task-row-${task.id}`);
  await row.locator('button[title="Mark done"]').click();

  const dialog = page.getByRole('dialog', { name: 'Mark time slots done' });
  await expect(dialog).toBeVisible();
  const boxes = dialog.getByRole('checkbox');
  await expect(boxes).toHaveCount(2);
  for (const box of await boxes.all()) await expect(box).toHaveAttribute('aria-checked', 'true');
  await expect(dialog).toContainText('2 of 2 done. The task will be marked done.');
  expect((await new AxeBuilder({ page }).include('[aria-labelledby="slot-picker-title"]').analyze()).violations).toEqual([]);

  await dialog.getByRole('button', { name: 'Mark done' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => state(page, task.id)).toEqual({ status: 'COMPLETED', done: 2, total: 2 });

  // Reopen one slot: the finished task's dialog shows its slots as they are.
  await dismissReflection(page);
  await row.locator('button[title="Reopen task"]').click();
  await expect(dialog).toBeVisible();
  await boxes.last().click();
  await expect(boxes.last()).toHaveAttribute('aria-checked', 'false');
  await expect(dialog).toContainText('1 of 2 done. The task stays In progress.');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => state(page, task.id)).toEqual({ status: 'IN_PROGRESS', done: 1, total: 2 });

  // Cancel leaves everything as it was.
  await row.locator('button[title="Mark done"]').click();
  await boxes.first().click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(await state(page, task.id)).toEqual({ status: 'IN_PROGRESS', done: 1, total: 2 });
});

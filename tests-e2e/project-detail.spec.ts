import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { uniqueName } from './helpers';

/**
 * A project's page: its facts (status, priority, dates, tasks, hours) sit in
 * one row and are each said once; hours never show more than two decimals;
 * objectives are added in place.
 */

const cleanup: string[] = [];
test.afterAll(async ({ request }) => {
  for (const url of cleanup.reverse()) await request.delete(url).catch(() => {});
});

test('project facts read once, in one row, with tidy numbers', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const now = new Date();
  const start = new Date(now.getTime() - 20 * 86400000).toISOString().slice(0, 10);
  const deadline = new Date(now.getTime() + 30 * 86400000).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  const project = await (await page.request.post('/api/projects', {
    data: {
      name: uniqueName('E2E project page'),
      description: 'Checks the project page.',
      priority: 'HIGH',
      startDate: start,
      deadline,
      goals: JSON.stringify([{ id: 'a', text: 'First objective', completed: true }, { id: 'b', text: 'Second objective', completed: false }]),
    },
  })).json();
  cleanup.push(`/api/projects/${project.id}`);
  const open = await (await page.request.post('/api/tasks', { data: { name: uniqueName('E2E thirds'), projectId: project.id, date: today, estimatedTime: 2.3333333 } })).json();
  cleanup.push(`/api/tasks/${open.id}`);
  const blocked = await (await page.request.post('/api/tasks', { data: { name: uniqueName('E2E waiting'), projectId: project.id, date: today, estimatedTime: 1 } })).json();
  cleanup.push(`/api/tasks/${blocked.id}`);
  await page.request.put(`/api/tasks/${blocked.id}`, { data: { status: 'BLOCKED', blockedReason: 'Facility manager' } });

  await page.goto(`/projects/${project.id}`);
  const facts = page.locator('dl[aria-label="Project details"]');
  await expect(facts).toBeVisible({ timeout: 15_000 });
  await expect(facts).toContainText('Active');
  await expect(facts).toContainText('High');
  await expect(facts).toContainText('0 of 2');
  await expect(facts).toContainText('of 3.33h');

  // The deadline, the notebook and the project's status each appear once.
  const rel = (await facts.locator('dd').nth(2).innerText()).match(/in \d+ (weeks|days)/)?.[0];
  expect(rel).toBeTruthy();
  await expect(page.getByText(rel!, { exact: false })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /notebook/i })).toHaveCount(1);
  await expect(page.getByText('Active', { exact: true })).toHaveCount(1);

  // Rows: the estimate is rounded; a blocked task says who it waits on, once, after its day.
  const tasks = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Tasks', exact: true }) });
  await expect(tasks.getByRole('listitem').filter({ hasText: open.name })).toContainText('2.33h');
  await expect(tasks.getByRole('listitem').filter({ hasText: blocked.name })).toHaveText(new RegExp(`${blocked.name.replace(/[[\]]/g, '\\$&')}\\s*\\d{1,2} [A-Z][a-z]{2}\\s*Waiting on Facility manager$`));

  // No number anywhere on the page with three or more decimals.
  expect(await page.locator('main').innerText()).not.toMatch(/\d\.\d{3,}/);

  // Objectives: counted once, added in place.
  const objectives = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Objectives', exact: true }) });
  await expect(objectives).toContainText('1 of 2');
  await objectives.getByLabel('New objective').fill('Third objective');
  await objectives.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(objectives).toContainText('1 of 3');
  await expect.poll(async () => (await (await page.request.get(`/api/projects/${project.id}`)).json()).goals).toContain('Third objective');

  expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);
});

test('a task can be edited from its project page', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const tz = ((await (await page.request.get('/api/settings')).json()).timezone as string) || 'UTC';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const later = (() => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 9); return d.toISOString().slice(0, 10); })();
  const project = await (await page.request.post('/api/projects', { data: { name: uniqueName('E2E edit from project') } })).json();
  cleanup.push(`/api/projects/${project.id}`);
  const task = await (await page.request.post('/api/tasks', { data: { name: uniqueName('E2E draft methods'), projectId: project.id, date: today, estimatedTime: 1, priority: 'MEDIUM' } })).json();
  cleanup.push(`/api/tasks/${task.id}`);
  const other = await (await page.request.post('/api/tasks', { data: { name: uniqueName('E2E leaves project'), projectId: project.id, date: today, estimatedTime: 1 } })).json();
  cleanup.push(`/api/tasks/${other.id}`);

  await page.goto(`/projects/${project.id}`);
  const tasks = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Tasks', exact: true }) });
  const row = tasks.getByRole('listitem').filter({ hasText: task.name });
  await expect(row).toBeVisible({ timeout: 15_000 });

  // The pencil (or the name itself) opens the full edit form, filled in.
  await row.hover();
  await row.getByRole('button', { name: `Edit ${task.name}` }).click();
  const name = page.getByLabel('Task name');
  await expect(name).toHaveValue(task.name);
  await expect(page.getByLabel('Planned date')).toHaveValue(today);
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([]);

  const renamed = `${task.name} v2`;
  await name.fill(renamed);
  await page.getByLabel('Planned date').fill(later);
  await page.locator('#taskformmodal-priority').selectOption('HIGH');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText(`Changes to “${renamed}” are saved.`)).toBeVisible();
  await expect(tasks.getByRole('listitem').filter({ hasText: renamed })).toBeVisible();
  const saved = await (await page.request.get(`/api/tasks/${task.id}`)).json();
  expect(saved).toMatchObject({ name: renamed, priority: 'HIGH', projectId: project.id });
  expect(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(saved.date))).toBe(later);

  // Moving a task out of the project takes it off this page.
  await tasks.getByRole('button', { name: other.name, exact: true }).click();
  await expect(page.getByLabel('Task name')).toHaveValue(other.name);
  await page.locator('#taskformmodal-project').selectOption('');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText(`“${other.name}” is no longer in this project.`)).toBeVisible();
  await expect(tasks.getByRole('listitem').filter({ hasText: other.name })).toHaveCount(0);
});

test('task rows line up: day, actions and hours in columns, whatever the row holds', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const project = await (await page.request.post('/api/projects', { data: { name: uniqueName('E2E aligned rows') } })).json();
  cleanup.push(`/api/projects/${project.id}`);
  const day = new Date().toISOString().slice(0, 10);
  const make = async (name: string, extra: Record<string, unknown> = {}) => {
    const t = await (await page.request.post('/api/tasks', { data: { name: uniqueName(name), projectId: project.id, date: day, estimatedTime: 1.5 } })).json();
    cleanup.push(`/api/tasks/${t.id}`);
    if (Object.keys(extra).length) await page.request.put(`/api/tasks/${t.id}`, { data: extra });
    return t;
  };
  const rows = [await make('E2E plain'), await make('E2E long blocked', { status: 'BLOCKED', blockedReason: 'Waiting for the cryostat to come back from repair' }), await make('E2E started', { status: 'IN_PROGRESS' }), await make('E2E finished', { status: 'COMPLETED' })];

  await page.goto(`/projects/${project.id}`);
  const tasks = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Tasks', exact: true }) });
  await expect(tasks.getByRole('listitem').first()).toBeVisible({ timeout: 15_000 });
  await tasks.getByRole('button', { name: /^Show \d+ completed$/ }).click();

  const edges = async (locate: (li: ReturnType<typeof tasks.getByRole>) => ReturnType<typeof tasks.getByRole>) => {
    const out: number[] = [];
    for (const t of rows) {
      const box = await locate(tasks.getByRole('listitem').filter({ hasText: t.name })).boundingBox();
      out.push(Math.round(box!.x + box!.width));
    }
    return out;
  };
  const same = (xs: number[]) => expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(1);
  same(await edges((li) => li.getByRole('button', { name: /^Edit E2E/ })));
  same(await edges((li) => li.getByText(/^\d{1,2} [A-Z][a-z]{2}$/)));
  same(await edges((li) => li.locator('> span').last()));
});

test('backups that fail to load say so plainly', async ({ page }) => {
  const project = await (await page.request.post('/api/projects', { data: { name: uniqueName('E2E backup error') } })).json();
  cleanup.push(`/api/projects/${project.id}`);
  // What a crashed route sends: a 500 with no body.
  await page.route('**/api/backups?projectId=*', (route) => route.fulfill({ status: 500, body: '' }));
  await page.goto(`/projects/${project.id}`);
  const panel = page.locator('section[aria-labelledby="project-backups-title"]');
  await expect(panel).toContainText('Couldn’t load backups.', { timeout: 15_000 });
  await expect(panel).not.toContainText('JSON');
});

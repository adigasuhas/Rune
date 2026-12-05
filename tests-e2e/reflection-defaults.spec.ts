import { test, expect, Page } from '@playwright/test';
import { uniqueName } from './helpers';

/**
 * Whether finishing a task asks for a reflection: an account-wide switch
 * (Settings -> Tasks and planner, on by default) and a per-project choice
 * (follow my setting / always ask / don't ask) that wins over it.
 */
const created: { tasks: string[]; projects: string[] } = { tasks: [], projects: [] };
let originalAsk = true;
test.beforeAll(async ({ request }) => {
  originalAsk = (await (await request.get('/api/settings')).json()).askReflection !== false;
});
test.afterAll(async ({ request }) => {
  for (const id of created.tasks) await request.delete(`/api/tasks/${id}`).catch(() => {});
  for (const id of created.projects) await request.delete(`/api/projects/${id}`).catch(() => {});
  await request.post('/api/settings', { data: { askReflection: originalAsk } });
});

const today = async (page: Page) => {
  const zone = ((await (await page.request.get('/api/settings')).json()).timezone as string) || 'UTC';
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
};

/** Finishes a task from its project page; resolves true if the reflection was asked. */
async function finishAndSeeIfAsked(page: Page, projectId: string, name: string): Promise<boolean> {
  const task = await (await page.request.post('/api/tasks', { data: { name, date: await today(page), projectId } })).json();
  created.tasks.push(task.id);
  await page.goto(`/projects/${projectId}`);
  const row = page.getByRole('listitem').filter({ hasText: name });
  await row.getByRole('button', { name: 'Mark task complete' }).click();
  await expect.poll(async () => (await (await page.request.get('/api/tasks')).json()).find((t: { id: string }) => t.id === task.id)?.status).toBe('COMPLETED');
  const prompt = page.getByRole('dialog', { name: new RegExp(`Done: ${name.replace(/[[\]]/g, '\\$&')}`) });
  try {
    await prompt.waitFor({ state: 'visible', timeout: 4_000 });
    await prompt.getByRole('button', { name: 'Not now' }).click();
    return true;
  } catch {
    return false;
  }
}

test('the account switch and the project choice decide whether finishing asks', async ({ page }) => {
  test.setTimeout(120_000);
  const project = await (await page.request.post('/api/projects', { data: { name: uniqueName('E2E reflection project') } })).json();
  created.projects.push(project.id);

  // Settings: the switch is on by default; turn it off.
  await page.goto('/settings?section=taskPrefs');
  const toggle = page.getByRole('switch', { name: 'Ask for a reflection' });
  await expect(toggle).toBeVisible({ timeout: 20_000 });
  if (!(await toggle.isChecked())) { await toggle.check({ force: true }); await page.getByRole('button', { name: 'Save changes' }).click(); }
  await toggle.uncheck({ force: true });
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => (await (await page.request.get('/api/settings')).json()).askReflection).toBe(false);

  // Following the account: not asked.
  expect(await finishAndSeeIfAsked(page, project.id, uniqueName('E2E follows off'))).toBe(false);

  // The project says always ask, from its edit form: asked despite the account.
  await page.goto('/projects');
  await page.getByRole('button', { name: `Edit ${project.name}` }).first().click({ force: true });
  const group = page.getByRole('radiogroup', { name: 'Reflection when a task is finished' });
  await expect(group.getByRole('radio', { name: 'Follow my setting' })).toBeChecked();
  await group.getByText('Always ask', { exact: true }).click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => (await (await page.request.get(`/api/projects/${project.id}`)).json()).askReflection).toBe(true);
  expect(await finishAndSeeIfAsked(page, project.id, uniqueName('E2E project asks'))).toBe(true);

  // Account back on, project says don't ask: not asked.
  await page.request.post('/api/settings', { data: { askReflection: true } });
  await page.request.put(`/api/projects/${project.id}`, { data: { askReflection: false } });
  expect(await finishAndSeeIfAsked(page, project.id, uniqueName('E2E project skips'))).toBe(false);

  // Editing from the time sheet still opens, whatever the settings.
  const res = await page.request.get(`/api/reflections/${created.tasks.at(-1)}?prompt=1`);
  expect(await res.json()).toMatchObject({ ask: false, reflection: null });
});

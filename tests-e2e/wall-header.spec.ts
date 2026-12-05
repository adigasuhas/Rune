import { test, expect } from '@playwright/test';
import { uniqueName } from './helpers';

/**
 * The Wall's header folds away, leaving the project tabs and the board (which
 * grows into the space), and stays folded across a reload.
 */
let projectId = '';
test.beforeAll(async ({ request }) => {
  projectId = (await (await request.post('/api/projects', { data: { name: uniqueName('E2E wall header') } })).json()).id;
});
test.afterAll(async ({ request }) => {
  await request.patch('/api/settings/ui-preferences', { data: { 'wall.headerHidden': null } }).catch(() => {});
  await request.delete(`/api/projects/${projectId}`).catch(() => {});
});

test('hiding the Wall header leaves just the projects and a taller board, and is remembered', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/wall');
  const title = page.getByRole('heading', { name: 'Wall', level: 1 });
  await expect(title).toBeVisible({ timeout: 20_000 });
  const board = page.locator('.wall-board');
  const before = (await board.boundingBox())!.height;

  await page.getByRole('button', { name: 'Hide the Wall header' }).click();
  await expect(title).toBeHidden();
  await expect(page.getByRole('tablist', { name: 'Project' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show the Wall header' })).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => (await board.boundingBox())!.height).toBeGreaterThan(before + 40);

  await page.reload();
  await expect(page.getByRole('tablist', { name: 'Project' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('heading', { name: 'Wall', level: 1 })).toBeHidden();

  await page.getByRole('button', { name: 'Show the Wall header' }).click();
  await expect(page.getByRole('heading', { name: 'Wall', level: 1 })).toBeVisible();
});

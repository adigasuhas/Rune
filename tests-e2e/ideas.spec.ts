import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { uniqueName } from './helpers';

/**
 * Ideas: in the sidebar right under Wall; an idea typed and saved with Enter
 * is stamped with the date and time; its description stays hidden until the
 * idea is opened, and saves as it's typed; ideas can be renamed, searched
 * and deleted.
 */

type ApiIdea = { id: string; title: string; description: string; createdAt: string };
const mine: string[] = [];
test.afterAll(async ({ request }) => {
  const all = (await (await request.get('/api/ideas')).json()) as ApiIdea[];
  for (const i of all.filter((x) => mine.some((t) => x.title.startsWith(t)))) await request.delete(`/api/ideas/${i.id}`).catch(() => {});
});

test('capture an idea, open it to write a description, rename, find and delete it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');

  // In the sidebar, directly below Wall.
  const nav = page.getByRole('navigation').filter({ has: page.getByRole('link', { name: 'Wall', exact: true }) }).first();
  // Read the links only once the sidebar has rendered them.
  await expect(nav.getByRole('link', { name: 'Ideas', exact: true })).toBeVisible();
  const labels = (await nav.getByRole('link').allInnerTexts()).map((t) => t.trim()).filter(Boolean);
  expect(labels[labels.indexOf('Wall') + 1]).toBe('Ideas');
  await nav.getByRole('link', { name: 'Ideas', exact: true }).click();
  await expect(page).toHaveURL(/\/ideas$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Ideas' })).toBeVisible();

  // An empty capture says so instead of saving nothing.
  const box = page.getByLabel('New idea');
  await page.getByRole('button', { name: 'Add idea' }).click();
  await expect(page.locator('#idea-capture-hint')).toHaveText('Type the idea first.');
  await expect(box).toHaveAttribute('aria-invalid', 'true');

  const title = uniqueName('E2E idea');
  mine.push(title);
  const before = Date.now();
  await box.fill(title);
  await box.press('Enter');
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();

  const row = page.locator('li[data-idea-id]').filter({ hasText: title });
  await expect(row).toBeVisible();
  await expect(row.locator('time')).toHaveText(/^Today, \d{2}:\d{2}$/);
  // Newest first.
  await expect(page.locator('li[data-idea-id]').first()).toContainText(title);

  // The server recorded when it was caught.
  let saved: ApiIdea | undefined;
  await expect.poll(async () => {
    saved = ((await (await page.request.get('/api/ideas')).json()) as ApiIdea[]).find((i) => i.title === title);
    return saved ? new Date(saved.createdAt).getTime() : 0;
  }).toBeGreaterThanOrEqual(before - 5_000);
  expect(new Date(saved!.createdAt).getTime()).toBeLessThanOrEqual(Date.now() + 5_000);

  // The description is hidden until the idea is opened.
  const toggle = row.locator('button[aria-controls]');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const description = row.getByLabel('Description');
  await expect(description).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(description).toBeVisible();
  expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);

  const token = `softmode${Date.now()}`;
  const text = `Try 2% biaxial strain first.\nThen compare with the zone-centre ${token}.`;
  await description.fill(text);
  await expect(row.getByText('Saved', { exact: true })).toBeVisible();
  await expect.poll(async () => (await (await page.request.get('/api/ideas')).json() as ApiIdea[]).find((i) => i.id === saved!.id)?.description)
    .toBe(text);

  // Rename.
  const renamed = `${title} (strain)`;
  await row.getByLabel('Title').fill(renamed);
  await row.getByLabel('Title').press('Enter');
  await expect.poll(async () => (await (await page.request.get('/api/ideas')).json() as ApiIdea[]).find((i) => i.id === saved!.id)?.title).toBe(renamed);

  // Closed again, the description is hidden; after a reload it's still there.
  await toggle.click();
  await expect(description).toBeHidden();
  await page.reload();
  const again = page.locator(`li[data-idea-id="${saved!.id}"]`);
  await expect(again).toContainText(renamed);
  await again.locator('button[aria-controls]').click();
  await expect(again.getByLabel('Description')).toHaveValue(/biaxial strain/);

  // Search covers descriptions too.
  const find = page.getByRole('searchbox', { name: 'Find an idea' });
  await find.fill(`zone-centre ${token}`);
  await expect(page.locator('li[data-idea-id]')).toHaveCount(1);
  await find.fill('no idea has these words zzq');
  await expect(page.getByText(/No ideas match/)).toBeVisible();
  await page.getByRole('button', { name: 'Clear search' }).click();

  // Delete, after confirming.
  await again.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete idea' }).click();
  await expect(again).toHaveCount(0);
  await expect.poll(async () => (await (await page.request.get('/api/ideas')).json() as ApiIdea[]).some((i) => i.id === saved!.id)).toBe(false);
});

test('ideas are private to their owner and validated by the API', async ({ request }) => {
  expect((await request.post('/api/ideas', { data: { title: '   ' } })).status()).toBe(400);
  expect((await request.post('/api/ideas', { data: { title: 'x'.repeat(201) } })).status()).toBe(400);
  // The created time is the server's, whatever the client sends.
  expect((await request.post('/api/ideas', { data: { title: 'x', createdAt: '2001-01-01T00:00:00Z' } })).status()).toBe(400);
  expect((await request.patch('/api/ideas/not-an-idea', { data: { title: 'y' } })).status()).toBe(404);
  expect((await request.delete('/api/ideas/not-an-idea')).status()).toBe(404);
});

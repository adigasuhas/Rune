import { test, expect } from '@playwright/test';
import { uniqueName, openNotebookById } from './helpers';

/**
 * Picking a section in the notebook's outline moves the preview to the same
 * heading - not only the editor's cursor - and Preview stays Preview.
 */
const created: string[] = [];
test.afterAll(async ({ request }) => {
  for (const id of created) await request.delete(`/api/notebooks/${id}`).catch(() => {});
});

const DOC = Array.from({ length: 12 }, (_, i) =>
  `\\section{Part ${i + 1}}\n${'Measurements and notes for this part of the work. '.repeat(18)}\n\\subsection{Detail ${i + 1}}\n${'More words. '.repeat(30)}`,
).join('\n\n');

test('the outline scrolls the preview to the section, in Preview and in Split', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const nb = await (await page.request.post('/api/notebooks', { data: { title: uniqueName('E2E outline'), isPersonal: true } })).json();
  created.push(nb.id);
  const full = await (await page.request.get(`/api/notebooks/${nb.id}`)).json();
  await page.request.put(`/api/notebooks/${nb.id}/pages/${full.page.id}`, { data: { content: DOC, tags: [] } });
  await openNotebookById(page, nb.id);
  const view = page.getByRole('group', { name: 'View' });
  await expect(view).toBeVisible({ timeout: 30_000 });
  await view.getByRole('button', { name: 'Preview', exact: true }).click();

  const preview = page.locator('.notebook-preview');
  const headingTop = async (text: string, tag: 'h2' | 'h3') => {
    const h = preview.locator(tag, { hasText: new RegExp(`^\\s*(\\d+(\\.\\d+)*\\s*)?${text}\\s*$`) });
    const [hb, pb] = await Promise.all([h.boundingBox(), preview.boundingBox()]);
    return hb!.y - pb!.y;
  };

  // Near the top of the pane: settled inside a small band, not just above it
  // (going back up, the heading starts far above, so "< 60" alone would pass early).
  const atTop = async (name: string, tag: 'h2' | 'h3') => { const y = await headingTop(name, tag); return y >= -2 && y < 60; };
  for (const [name, tag] of [['Part 9', 'h2'], ['Detail 11', 'h3'], ['Part 2', 'h2']] as const) {
    await page.getByRole('button', { name, exact: true }).click();
    // Marked for a moment, so the eye lands on it.
    await expect(preview.locator(`${tag}.outline-target`)).toHaveText(new RegExp(`${name}\\s*$`));
    await expect.poll(() => atTop(name, tag), { timeout: 5_000 }).toBe(true);
  }
  // Preview stayed Preview.
  await expect(view.getByRole('button', { name: 'Preview', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // Split: the preview follows too.
  await view.getByRole('button', { name: 'Split', exact: true }).click();
  await page.getByRole('button', { name: 'Part 7', exact: true }).click();
  await expect.poll(() => atTop('Part 7', 'h2'), { timeout: 5_000 }).toBe(true);
});

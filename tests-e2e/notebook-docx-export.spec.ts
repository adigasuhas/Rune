import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { unzipSync, strFromU8 } from 'fflate';
import { uniqueName, openNotebookById } from './helpers';

/**
 * Word export: the notebook as a .docx set like its PDF - the same name,
 * style, running head and page numbers - chosen from the same Export dialog.
 * Minutes of meeting keep their rules: no heading numbers, and each meeting
 * on a new page.
 */
test.describe.configure({ timeout: 150_000 });

const created: string[] = [];
test.afterAll(async ({ request }) => {
  for (const id of created) await request.delete(`/api/notebooks/${id}`).catch(() => {});
});

const MEETINGS = String.raw`\section{Kickoff with the beamline team}
\begin{description}
  \item[Attendees] Asha Rao, Ben Okafor
  \item[Purpose] Agree the sample list.
\end{description}
\subsection{Decisions}
Films came out 12\% thinner, so we recalibrate.
\subsection{Action items}
\begin{enumerate}
  \item Book beam time.
\end{enumerate}

\section{Data review}
Looked at the first scans: $E = mc^2$.`;

function docxParts(bytes: Buffer) {
  const files = unzipSync(new Uint8Array(bytes));
  const read = (re: RegExp) => Object.keys(files).filter((f) => re.test(f)).map((f) => strFromU8(files[f])).join('');
  const doc = read(/^word\/document\.xml$/);
  const text = Array.from(doc.matchAll(/<(?:w|m):t(?: [^>]*)?>([^<]*)<\/(?:w|m):t>/g)).map((m) => m[1]).join(' ');
  return { doc, text, header: read(/^word\/header\d*\.xml$/), footer: read(/^word\/footer\d*\.xml$/), fontTable: read(/^word\/fontTable\.xml$/) };
}

test('minutes export to Word from the Export dialog: named as typed, unnumbered, one meeting per page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const nb = await (await page.request.post('/api/notebooks', { data: { title: uniqueName('E2E docx minutes'), isPersonal: true, layout: 'minutes' } })).json();
  created.push(nb.id);
  const full = await (await page.request.get(`/api/notebooks/${nb.id}`)).json();
  await page.request.put(`/api/notebooks/${nb.id}/pages/${full.page.id}`, { data: { content: MEETINGS, tags: [] } });

  await openNotebookById(page, nb.id);
  await expect(page.getByRole('group', { name: 'View' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await expect(dialog).toBeVisible();

  // PDF is the default; choosing Word changes the suffix and the button.
  const fileType = dialog.getByRole('group', { name: 'File type' });
  await expect(fileType.getByRole('radio', { name: /^PDF/ })).toBeChecked();
  await fileType.getByText('Word', { exact: true }).click();
  await expect(fileType.getByRole('radio', { name: /^Word/ })).toBeChecked();
  await expect(dialog.getByText('.docx', { exact: true }).last()).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Export Word' })).toBeVisible();

  // The style thumbnails are decorative pictures of the page (hidden from assistive tech).
  const axe = await new AxeBuilder({ page }).include('[role="dialog"]').exclude('[role="dialog"] [aria-hidden="true"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);

  const chosen = `Beamline minutes ${Date.now() % 100000}`;
  await dialog.getByLabel('Name', { exact: true }).fill(chosen);
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await dialog.getByRole('button', { name: 'Export Word' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`${chosen}.docx`);
  await expect(page.getByText(`${chosen}.docx is in your downloads.`)).toBeVisible();

  const fs = await import('node:fs');
  const bytes = fs.readFileSync((await file.path())!);
  expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
  const { doc, text, header, footer } = docxParts(bytes);
  for (const s of ['Kickoff with the beamline team', 'Attendees', 'Asha Rao, Ben Okafor', '12% thinner', 'Book beam time.', 'Data review']) {
    expect(text).toContain(s);
  }
  // Minutes: no heading numbers, and the second meeting opens a new page.
  expect(text).not.toMatch(/\b1\s+Kickoff/);
  expect((doc.match(/<w:pageBreakBefore\/>/g) || []).length).toBe(1);
  // Native Word maths, not a picture or raw TeX.
  expect(doc).toContain('<m:oMath>');
  // The running head carries the chosen name; the footer a page number.
  expect(header).toContain(chosen);
  expect(footer).toMatch(/PAGE/);

  // The choice is remembered: the dialog opens on Word next time, with the name kept.
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Export' }).getByRole('group', { name: 'File type' }).getByRole('radio', { name: /^Word/ })).toBeChecked();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue(chosen);
});

test('the Word export follows the chosen style and embeds Computer Modern for Article', async ({ page }) => {
  const nb = await (await page.request.post('/api/notebooks', { data: { title: uniqueName('E2E docx article'), isPersonal: true } })).json();
  created.push(nb.id);
  const content = String.raw`\section{Results}
Plain words.

\section*{Thanks}
Done.`;

  const article = await page.request.post(`/api/notebooks/${nb.id}/export-docx`, { data: { title: 'Sintering review', profile: 'article', includeHeader: true, includeFooter: true, content } });
  expect(article.ok()).toBeTruthy();
  expect(article.headers()['content-type']).toContain('wordprocessingml');
  expect(article.headers()['content-disposition']).toContain('Sintering_review.docx');
  const a = docxParts(Buffer.from(await article.body()));
  expect(a.text).toMatch(/1\s+Results/);
  expect(a.text).not.toMatch(/2\s+Thanks/);
  expect(a.fontTable).toContain('KaTeX_Main');
  expect(a.header).toContain('Sintering review');

  const preview = await page.request.post(`/api/notebooks/${nb.id}/export-docx`, { data: { profile: 'preview', includeHeader: false, includeFooter: false, content } });
  expect(preview.ok()).toBeTruthy();
  const p = docxParts(Buffer.from(await preview.body()));
  expect(p.text).not.toMatch(/1\s+Results/);
  expect(p.header).toBe('');
  expect(p.footer).toBe('');
});

test("the Word export is the owner's alone", async ({ page, browser }) => {
  const nb = await (await page.request.post('/api/notebooks', { data: { title: uniqueName('E2E docx private'), isPersonal: true } })).json();
  created.push(nb.id);
  const anon = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const res = await anon.request.post(`/api/notebooks/${nb.id}/export-docx`, { data: {} });
  expect(res.status()).toBe(401);
  await anon.close();
  expect((await page.request.post('/api/notebooks/not-a-real-id/export-docx', { data: {} })).status()).toBe(404);
});

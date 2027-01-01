import { describe, expect, it } from 'vitest';
import { buildNotebookExportHtml, buildPdfFooterTemplate, buildPdfHeaderTemplate, pdfStyleFor, type ExportOptions } from '@/lib/notebookExport';
import { cleanExportName } from '@/app/notebook/notebookHelpers';

/**
 * The HTML the PDF export hands to Chromium. The PDF itself is checked end to
 * end in tests-e2e/notebook-export.spec.ts; these pin the pieces that used to
 * go wrong: a static "Page 1 of 1" printed once at the end, code lines running
 * off the page, and content going missing.
 */
const OPTIONS: ExportOptions = {
  notebookTitle: 'Pt catalyst stability',
  projectName: 'Thesis',
  authorName: 'Suhas',
  profile: 'research',
  titleFont: 'Raleway',
  bodyFont: 'Inter',
  includeHeader: true,
  includeFooter: true,
  includeSummary: false,
};
const build = (content: string, opts: Partial<ExportOptions> = {}) =>
  buildNotebookExportHtml([{ id: 'p1', title: 'Notebook', content, tags: [] }], { ...OPTIONS, ...opts }, '');

describe('notebook PDF export HTML', () => {
  it('exports plain text', () => {
    expect(build('Just a sentence about sintering.')).toContain('Just a sentence about sintering.');
  });

  it('keeps headings, lists and formatting', () => {
    const html = build(String.raw`\section{Method}
\begin{itemize}
  \item \textbf{Bold point}
  \item \textit{Italic point}
\end{itemize}`);
    expect(html).toMatch(/<h[1-6][^>]*>[^<]*Method/);
    expect(html).toMatch(/<li[^>]*>/);
    expect(html).toMatch(/<(strong|b)[^>]*>Bold point/);
    expect(html).toMatch(/<(em|i)[^>]*>Italic point/);
  });

  it('renders LaTeX maths with KaTeX', () => {
    const html = build(String.raw`\begin{equation} d = \frac{K\lambda}{\beta\cos\theta} \end{equation} and inline $\Delta G^\circ$.`);
    expect(html).toContain('class="katex');
    expect(html).not.toMatch(/ParseError/);
  });

  it('keeps every section of a long, multi-page document', () => {
    const doc = Array.from({ length: 30 }, (_, i) => `\\section{Part ${i + 1}}\n${'A paragraph of results. '.repeat(40)}`).join('\n\n');
    const html = build(doc);
    for (let i = 1; i <= 30; i++) expect(html).toContain(`Part ${i}<`);
  });

  it('no longer prints a static "Page 1 of 1" - page numbers come from the print footer', () => {
    expect(build('Text')).not.toMatch(/Page \d+ of \d+/);
    // Article: LaTeX's plain page number, centred.
    expect(buildPdfFooterTemplate('Pt catalyst stability')).toContain('class="pageNumber"');
    // Preview: the title and "n of N".
    const preview = buildPdfFooterTemplate('Pt catalyst stability', { profile: 'preview' });
    expect(preview).toContain('Pt catalyst stability');
    expect(preview).toContain('class="totalPages"');
  });

  it('escapes the notebook title and project in the running head and foot', () => {
    expect(buildPdfFooterTemplate('<img src=x onerror=alert(1)>', { profile: 'preview' })).not.toContain('<img');
    expect(buildPdfHeaderTemplate('<img src=x onerror=alert(1)>', { projectName: '<b>x</b>' })).not.toMatch(/<img|<b>/);
  });

  it('typesets the default style like a LaTeX article', () => {
    const html = build(String.raw`\section{Results} text \section*{Thanks} more`);
    expect(html).toContain('KaTeX_Main'); // Computer Modern, the same face as the maths
    expect(html).toMatch(/h2\.ltx-1:not\(\.ltx-nonum\)::before \{ content: counter\(sec\)/); // numbered sections
    expect(html).toContain('ltx-1 ltx-nonum'); // \section* stays unnumbered
    expect(html).toContain('text-align: justify');
    expect(html).not.toContain('title-block'); // nothing printed above the document
  });

  it('maps old profile names onto the styles', () => {
    expect(pdfStyleFor('research')).toBe('article');
    expect(pdfStyleFor(undefined)).toBe('article');
    expect(pdfStyleFor('minimal')).toBe('preview');
    // Thesis was retired: old requests for it get the Article.
    expect(pdfStyleFor('thesis')).toBe('article');
    expect(pdfStyleFor('full')).toBe('article');
    expect(build('x', { profile: 'thesis' })).not.toContain('#000061');
  });

  it('prints coloured text in its colour instead of dropping it', () => {
    const html = build(String.raw`\textcolor[HTML]{B20000}{red words} and \textcolor{#3b82f6}{blue} and \colorbox[HTML]{FDE7A8}{marked}`);
    expect(html).toContain('color: #b20000;">red words');
    expect(html).toContain('color: #3b82f6;">blue');
    expect(html).toContain('background-color: #fde7a8');
  });

  it('wraps long code lines instead of letting them run off the page', () => {
    const html = build(String.raw`\begin{verbatim}
python analyse.py --input xrd/batch7_humid_600C_4h_argon.xy --scherrer-k 0.94 --wavelength 1.5406 --out results/batch7.json
\end{verbatim}`);
    expect(html).toMatch(/pre\s*\{[^}]*white-space:\s*pre-wrap/);
    expect(html).toContain('results/batch7.json');
  });
});

describe('the export name', () => {
  it('prints nothing above the document: no title, author, date, project or title page', () => {
    const html = build(String.raw`\section{Results}
Text.`);
    const body = html.slice(html.indexOf('<body'));
    expect(body).not.toMatch(/title-block|cover-page|doc-title|doc-author|doc-date|doc-project/);
    expect(body).not.toContain('Suhas');
    expect(body).not.toContain('Thesis');
    expect(body).not.toMatch(/>\s*Notebook\s*</);
    expect(body).not.toMatch(/\b20\d\d\b/);
  });

  it('is the running head, the foot and the PDF title, in place of "Notebook"', () => {
    expect(buildPdfHeaderTemplate('Group meetings 2026')).toContain('Group meetings 2026');
    expect(buildPdfHeaderTemplate('Group meetings 2026', { profile: 'preview' })).toContain('Group meetings 2026');
    expect(buildPdfFooterTemplate('Group meetings 2026', { profile: 'preview' })).toContain('Group meetings 2026');
    expect(build('x', { notebookTitle: 'Group meetings 2026' })).toContain('<title>Group meetings 2026</title>');
  });

  it('makes the page load every face the running head and foot are set in', () => {
    // Otherwise Chromium prints the head before its font loads, and it comes out blank.
    const article = build('x');
    expect(article).toMatch(/class="pdf-font-preload"[^>]*font-family:KaTeX_Main[^>]*font-style:italic/);
    expect(article).toMatch(/\.pdf-font-preload \{[^}]*visibility: hidden/);
    expect(build('x', { profile: 'preview' })).toMatch(/class="pdf-font-preload"[^>]*Newsreader/);
  });

  it('saves under the name as typed, minus what file systems refuse', () => {
    expect(cleanExportName('Group meetings – Nov 2026')).toBe('Group meetings – Nov 2026');
    expect(cleanExportName('  Weekly   MOM  ')).toBe('Weekly MOM');
    expect(cleanExportName('Report.pdf')).toBe('Report');
    expect(cleanExportName('Minutes.DOCX')).toBe('Minutes');
    expect(cleanExportName('a/b\\c:d*e?f"g<h>i|j')).toBe('abcdefghij');
    expect(cleanExportName('...')).toBe('');
    expect(cleanExportName('   ')).toBe('');
  });
});

describe('minutes of meeting layout', () => {
  const meetings = String.raw`\section{Meeting, 3 November}
Notes one.
\section{Meeting, 10 November}
Notes two.`;

  it('marks the document and adds the unnumbered, page-per-meeting rules', () => {
    const html = build(meetings, { profile: 'article', layout: 'minutes' });
    expect(html).toContain('class="content-body layout-minutes"');
    expect(html).toMatch(/\.layout-minutes h2\.ltx-1::before[^{]*\{\s*content: none !important/);
    expect(html).toMatch(/\.layout-minutes h2\.ltx-1 ~ h2\.ltx-1 \{ break-before: page/);
  });

  it('leaves a standard notebook numbered and unbroken', () => {
    const html = build(meetings, { profile: 'article' });
    expect(html).not.toContain('layout-minutes');
    expect(html).toContain('counter-increment: sec');
  });

  it('renders \\newpage, \\clearpage and \\pagebreak as page breaks', async () => {
    const { parseLatexToHtml } = await import('@/lib/latex/renderer');
    for (const cmd of ['newpage', 'clearpage', 'pagebreak']) {
      expect(parseLatexToHtml(`Before\n\\${cmd}\nAfter`)).toContain('<div class="page-break ltx-newpage"');
    }
  });

  it('starts a new minutes notebook with a meeting outline', async () => {
    const { minutesMeetingSkeleton, normalizeLayout } = await import('@/lib/notebookLayout');
    const s = minutesMeetingSkeleton('20 November 2026');
    expect(s.startsWith(String.raw`\section{Meeting, 20 November 2026}`)).toBe(true);
    expect(s).toContain(String.raw`\subsection{Action items}`);
    expect(normalizeLayout('minutes')).toBe('minutes');
    expect(normalizeLayout('anything else')).toBe('standard');
  });
});

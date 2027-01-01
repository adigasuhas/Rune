import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { unzipSync, strFromU8 } from 'fflate';
import { parseMarkdownToHtml } from '@/lib/notebookExport';
import { minutesMeetingSkeleton } from '@/lib/notebookLayout';
import { buildNotebookDocx, imageSize, type DocxExportOptions } from '@/lib/notebookDocx';

function render(src: string): Element {
  const html = parseMarkdownToHtml(src, [{ id: 'p', title: 'x', content: src, tags: [] }], 'p', true);
  return new JSDOM(`<div id="doc">${html}</div>`).window.document.getElementById('doc')!;
}

async function build(src: string, opts: Partial<DocxExportOptions> = {}) {
  const buf = await buildNotebookDocx(render(src), {
    title: 'Lab meeting notes',
    projectName: 'Thin films',
    style: 'article',
    includeHeader: true,
    includeFooter: true,
    ...opts,
  });
  const files = unzipSync(new Uint8Array(buf));
  const read = (name: string) => (files[name] ? strFromU8(files[name]) : '');
  const header = Object.keys(files).filter((f) => /^word\/header\d*\.xml$/.test(f)).map(read).join('');
  const footer = Object.keys(files).filter((f) => /^word\/footer\d*\.xml$/.test(f)).map(read).join('');
  return { buf, files, doc: read('word/document.xml'), styles: read('word/styles.xml'), header, footer, fontTable: read('word/fontTable.xml') };
}

/** The visible text of each paragraph in document.xml, in order. */
function paragraphs(xml: string): string[] {
  return Array.from(xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)).map((m) =>
    Array.from(m[0].matchAll(/<(?:w|m):t(?: [^>]*)?>([^<]*)<\/(?:w|m):t>|<w:tab\/>/g)).map((t) => t[1] ?? '\t').join(''),
  );
}

const ARTICLE = `\\section{Introduction}
We measured \\textbf{bold} and \\emph{italic} text with \\texttt{code} and a \\href{https://example.com}{link}.

A second paragraph follows.
\\subsection{Method}
Inline $E=mc^2$ here.
\\begin{equation}
\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
\\label{eq:g}
\\end{equation}
\\begin{table}[h]
\\caption{Results}
\\begin{tabular}{lc}
Sample & Value \\\\
\\hline
A & 1.2 \\\\
B & 0.9
\\end{tabular}
\\end{table}
\\section*{Appendix}
\\begin{itemize}\\item One \\begin{enumerate}\\item nested\\end{enumerate}\\end{itemize}
`;

describe('buildNotebookDocx', () => {
  it('writes a Word file (a zip with a main document)', async () => {
    const { buf, files } = await build(ARTICLE);
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
    expect(files['word/document.xml']).toBeDefined();
    expect(files['[Content_Types].xml']).toBeDefined();
  });

  it('numbers Article headings as LaTeX does, and leaves starred ones bare', async () => {
    const { doc } = await build(ARTICLE);
    const text = paragraphs(doc);
    expect(text).toContain('1\tIntroduction');
    expect(text).toContain('1.1\tMethod');
    expect(text).toContain('Appendix');
    expect(doc).toContain('w:val="Heading1"');
    expect(doc).toContain('w:val="Heading2"');
  });

  it('keeps inline formatting, links and spacing', async () => {
    const { doc } = await build(ARTICLE);
    const intro = paragraphs(doc).find((p) => p.startsWith('We measured'))!;
    expect(intro).toBe('We measured bold and italic text with code and a link.');
    expect(doc).toMatch(/<w:b\/>[\s\S]*?<w:t[^>]*>bold<\/w:t>/);
    expect(doc).toMatch(/<w:i\/>[\s\S]*?<w:t[^>]*>italic<\/w:t>/);
    expect(doc).toContain('<w:hyperlink');
    // The second paragraph of a run gets Article's first-line indent; the first doesn't.
    const second = Array.from(doc.matchAll(/<w:p>[\s\S]*?<\/w:p>/g)).map((m) => m[0]).find((p) => p.includes('A second paragraph'))!;
    expect(second).toContain('w:firstLine=');
  });

  it('writes equations as native Word maths, with the number at the margin', async () => {
    const { doc } = await build(ARTICLE);
    expect(doc).toContain('<m:oMath>');
    expect(doc).toContain('<m:f>'); // the fraction
    expect(doc).toContain('<m:rad>'); // the square root
    expect(doc).toContain('<m:nary>'); // the integral
    expect(paragraphs(doc).some((p) => /\t\(1\)$/.test(p))).toBe(true);
  });

  it('sets tables with booktabs rules: heavy top and bottom, light under the header', async () => {
    const { doc } = await build(ARTICLE);
    expect(doc).toContain('<w:tbl>');
    expect(doc).toMatch(/<w:top w:val="single"[^>]*w:sz="8"/);
    expect(doc).toMatch(/<w:bottom w:val="single"[^>]*w:sz="4"/);
    expect(paragraphs(doc).some((p) => p.includes('Results'))).toBe(true);
  });

  it('uses bullet and number lists with nesting', async () => {
    const { doc, files } = await build(ARTICLE);
    expect(doc).toContain('<w:numPr>');
    const numbering = strFromU8(files['word/numbering.xml']);
    expect(numbering).toContain('w:val="bullet"');
    expect(numbering).toContain('w:val="decimal"');
  });

  it('puts the running head and page number where the Article PDF does', async () => {
    const { header, footer } = await build(ARTICLE);
    expect(header).toContain('Lab meeting notes');
    expect(header).toContain('Thin films');
    expect(header).toContain('<w:smallCaps/>');
    expect(footer).toMatch(/PAGE/);
  });

  it('follows the Preview style: title on the right, "n of N" in the footer, no heading numbers', async () => {
    const { header, footer, doc, styles } = await build(ARTICLE, { style: 'preview' });
    expect(header).toContain('w:val="right"');
    expect(footer).toContain('Lab meeting notes');
    expect(footer).toMatch(/NUMPAGES/);
    expect(paragraphs(doc)).toContain('Introduction');
    expect(styles).toContain('Georgia');
  });

  it('leaves the head and foot off when asked', async () => {
    const { header, footer } = await build(ARTICLE, { includeHeader: false, includeFooter: false });
    expect(header).toBe('');
    expect(footer).toBe('');
  });

  it('embeds Computer Modern for Article when given the faces, and falls back to Cambria without them', async () => {
    const fake = Buffer.alloc(64, 1);
    const embedded = await build(ARTICLE, { fonts: { regular: fake } });
    expect(embedded.fontTable).toContain('KaTeX_Main');
    expect(embedded.fontTable).toContain('w:embedRegular');
    const plain = await build(ARTICLE);
    expect(plain.styles).toContain('Cambria');
  });

  it('keeps minutes unnumbered and starts each meeting on a new page', async () => {
    const src = `${minutesMeetingSkeleton('5 Jan 2027').replace('\\item[Attendees]', '\\item[Attendees] Asha, Ben')}\n${minutesMeetingSkeleton('12 Jan 2027')}`;
    const { doc } = await build(src, { layout: 'minutes' });
    const text = paragraphs(doc);
    expect(text).toContain('Meeting, 5 Jan 2027');
    expect(text).toContain('Agenda');
    expect(text).toContain('Attendees Asha, Ben');
    expect(text.some((t) => /^\d/.test(t))).toBe(false);
    const breaks = (doc.match(/<w:pageBreakBefore\/>/g) || []).length;
    expect(breaks).toBe(1);
    const second = Array.from(doc.matchAll(/<w:p>[\s\S]*?<\/w:p>/g)).map((m) => m[0]).find((p) => p.includes('Meeting, 12 Jan 2027'))!;
    expect(second).toContain('<w:pageBreakBefore/>');
  });

  it("doesn't add a second break when a meeting follows \\newpage", async () => {
    const src = `${minutesMeetingSkeleton('5 Jan 2027')}\n\\newpage\n${minutesMeetingSkeleton('12 Jan 2027')}`;
    const { doc } = await build(src, { layout: 'minutes' });
    expect((doc.match(/<w:pageBreakBefore\/>/g) || []).length).toBe(1);
  });

  it('shows an image it can load, and its description when it cannot', async () => {
    // A 1x1 PNG.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const src = '\\begin{figure}\\includegraphics{/api/uploads/0123abcd_0123456789abcdef01234567.png}\\caption{A plot}\\end{figure}';
    const withImage = await build(src, { loadImage: async () => ({ data: png, type: 'png', width: 1, height: 1 }) });
    expect(withImage.doc).toContain('<w:drawing>');
    expect(Object.keys(withImage.files).some((f) => f.startsWith('word/media/'))).toBe(true);
    const without = await build(src, { loadImage: async () => null });
    expect(without.doc).not.toContain('<w:drawing>');
    expect(paragraphs(without.doc).some((p) => p.includes('A plot'))).toBe(true);
  });
});

describe('imageSize', () => {
  it('reads PNG, GIF and JPEG dimensions', () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    expect(imageSize(png)).toEqual({ type: 'png', width: 1, height: 1 });
    const gif = Buffer.from('R0lGODlhAgADAIAAAP///wAAACwAAAAAAgADAAACAoRRADs=', 'base64');
    expect(imageSize(gif)).toEqual({ type: 'gif', width: 2, height: 3 });
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x05, 0x00, 0x07, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(imageSize(jpg)).toEqual({ type: 'jpg', width: 7, height: 5 });
    expect(imageSize(Buffer.from('not an image'))).toBeNull();
  });
});

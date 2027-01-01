import { describe, it, expect } from 'vitest';
import { parseLatexToHtml } from '@/lib/latex/renderer';
import { sanitizeNotebookHtml } from '@/lib/sanitizeHtml';

// What the reader sees: comments become HTML comments, which the sanitiser removes.
const visible = (src: string) => sanitizeNotebookHtml(parseLatexToHtml(src));

describe('escaped special characters', () => {
  it('\\% is a percent sign, not the start of a comment', () => {
    const html = parseLatexToHtml('The films came out \\textbf{12\\% thinner} than planned.\n\nNext.');
    expect(html).toContain('<strong>12% thinner</strong> than planned.');
    expect(html).toMatch(/<p[^>]*>Next\.<\/p>/);
  });

  it('prints \\&, \\# and \\_ as themselves', () => {
    expect(parseLatexToHtml('R\\&D, item \\#3, my\\_file')).toContain('R&amp;D, item #3, my_file');
  });

  it('still drops a real comment to the end of its line', () => {
    const html = visible('Keep this % not this\nand this');
    expect(html).toContain('Keep this');
    expect(html).not.toContain('not this');
    expect(html).toContain('and this');
  });

  it('a comment after an escaped backslash (\\\\%) is still a comment', () => {
    expect(visible('Line\\\\% hidden\nshown')).not.toContain('hidden');
  });
});

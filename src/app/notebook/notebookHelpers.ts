import { stripPageMetadata } from '@/lib/notebookExport';
import { readBraced } from '@/lib/latex/inline';
import type { Notebook, OutlineEntry } from './types';

/** A notebook's display color: its own override, else its parent project's color, else the neutral default. */
export function getNotebookColor(nb: Notebook | null): string {
  if (!nb) return '#71717A';
  if (nb.color) return nb.color;
  if (nb.project?.color) return nb.project.color;
  return '#71717A';
}

/** "#abc" or "#aabbcc" to an "rgba(r, g, b, alpha)" string. */
export function hexToRgba(hex: string, alpha: number): string {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * The export name as typed, made safe to save: the writer's own words and
 * spacing are kept (no underscores), and only what no file system allows
 * - / \\ : * ? " < > | and control characters - is dropped. A typed ".pdf"
 * or ".docx" is left off, since it's added on download. Empty when nothing usable is left.
 */
export function cleanExportName(name: string): string {
  return name
    .replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.(pdf|docx)$/i, '')
    .replace(/^[.\s]+|[.\s]+$/g, '');
}

/** Triggers a browser download of a PDF Blob under `${fileNameBase}.pdf`. */
export function downloadPdfBlob(blob: Blob, fileNameBase: string): void {
  downloadBlob(blob, `${fileNameBase}.pdf`);
}

/**
 * What to tell the writer when an export request comes back with an error.
 * The server's own message when it sent one (as JSON). Otherwise the server
 * crashed before it could answer, so say that and give the status, which is
 * what anyone reading the server log needs.
 */
export async function exportFailureMessage(res: Response, what: 'PDF' | 'Word document'): Promise<string> {
  const body = await res.json().catch(() => null) as { error?: unknown } | null;
  if (body && typeof body.error === 'string' && body.error) return body.error;
  if (res.status === 401) return 'Your session has ended. Sign in again, then export.';
  if (res.status === 404) return 'This notebook wasn’t found. Refresh the page and try again.';
  return `The server couldn’t make the ${what} (error ${res.status}). Try again in a minute. If it keeps failing, the server log has the details.`;
}

/** The message for an export that never reached the server, or failed in the browser. */
export function exportNetworkMessage(what: 'PDF' | 'Word document', err: unknown): string {
  if (err instanceof TypeError) return `Rune couldn’t be reached, so the ${what} wasn’t made. Check your connection and try again.`;
  return `The ${what} couldn’t be saved to your downloads. Try again.`;
}

/** Saves an exported Word document as `<name>.docx`. */
export function downloadDocxBlob(blob: Blob, fileNameBase: string): void {
  downloadBlob(blob, `${fileNameBase}.docx`);
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Revoking straight away can cancel the download before the browser has
  // read the blob (Firefox, Safari); give it time first.
  window.setTimeout(() => window.URL.revokeObjectURL(url), 60_000);
}

/** In-document outline: every \section/\subsection/\subsubsection heading, in document order, with its nesting level and line number for the jump-to-heading sidebar. */
export function computeOutline(pageContent: string): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  const re = /^[ \t]*\\(section|subsection|subsubsection)\*?\s*(?=\{)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(pageContent)) !== null) {
    // Brace-balanced, so "Growth of $\text{Cs}_3$" isn't cut at the first "}".
    const title = readBraced(pageContent, m.index + m[0].length);
    if (!title) continue;
    const level = m[1] === 'section' ? 1 : m[1] === 'subsection' ? 2 : 3;
    entries.push({
      offset: m.index,
      line: pageContent.slice(0, m.index).split('\n').length,
      level,
      text: title.content.trim() || 'Untitled section'
    });
  }
  return entries;
}

export interface EquationEntry {
  latex: string;
  label: string;
}

/** Every numbered \begin{equation}/\end{equation} block and $$...$$ display-math block in the document, labeled by its \label{} if present, else an auto-incrementing "Equation (N)". */
export function computeEquationsList(pageContent: string): EquationEntry[] {
  if (!pageContent) return [];
  const clean = stripPageMetadata(pageContent);
  const results: EquationEntry[] = [];

  const eqRegex = /\\begin\{equation\}([\s\S]*?)\\end\{equation\}/g;
  let match;
  let eqIndex = 1;
  while ((match = eqRegex.exec(clean)) !== null) {
    const latex = match[1].trim();
    const labelMatch = /\\label\{([a-zA-Z0-9_\-:]+)\}/.exec(latex);
    const label = labelMatch ? labelMatch[1] : `Equation (${eqIndex++})`;
    results.push({ latex: `\\begin{equation}${latex}\\end{equation}`, label });
  }

  const displayMathRegex = /\$\$([\s\S]*?)\$\$/g;
  while ((match = displayMathRegex.exec(clean)) !== null) {
    const latex = match[1].trim();
    const labelMatch = /\\label\{([a-zA-Z0-9_\-:]+)\}/.exec(latex);
    const label = labelMatch ? labelMatch[1] : `Equation (${eqIndex++})`;
    results.push({ latex: `$$${latex}$$`, label });
  }

  return results;
}

export interface ReferenceEntry {
  type: string;
  key: string;
  targetText: string;
}

/** Every \cite{}, \ref{}, and \label{} in the document, deduplicated by (type, key), for the "References" inspector panel. */
export function computeReferencesList(pageContent: string): ReferenceEntry[] {
  if (!pageContent) return [];
  const clean = stripPageMetadata(pageContent);
  const results: ReferenceEntry[] = [];

  const citeRegex = /\\cite\{([a-zA-Z0-9_\-:,]+)\}/g;
  let match;
  while ((match = citeRegex.exec(clean)) !== null) {
    match[1].split(',').forEach(k => {
      results.push({ type: 'Citation', key: k.trim(), targetText: `Citation to bibliographic entry [${k.trim()}]` });
    });
  }

  const refRegex = /\\ref\{([a-zA-Z0-9_\-:]+)\}/g;
  while ((match = refRegex.exec(clean)) !== null) {
    results.push({ type: 'Cross-Reference', key: match[1], targetText: `Internal reference to label: \\label{${match[1]}}` });
  }

  const labelRegex = /\\label\{([a-zA-Z0-9_\-:]+)\}/g;
  while ((match = labelRegex.exec(clean)) !== null) {
    results.push({ type: 'Label', key: match[1], targetText: `Anchor label defined: \\label{${match[1]}}` });
  }

  const seen = new Set<string>();
  return results.filter(item => {
    const id = `${item.type}-${item.key}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

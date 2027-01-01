import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { getSessionUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { normalizeLayout } from '@/lib/notebookLayout';
import { parseMarkdownToHtml, pdfStyleFor, stripPageMetadata, type ExportPage } from '@/lib/notebookExport';
import { buildNotebookDocx, imageSize, type DocxFonts, type DocxImage } from '@/lib/notebookDocx';
import { resolveKatexDistDir } from '@/lib/notebookExportAssets';
import { enforceRateLimit } from '@/lib/rateLimit';
import { readLocalUpload } from '@/lib/storage';

const exportOptionsSchema = z.object({
  // The export's name: the running head, the footer and the document's title.
  title: z.string().max(200).optional(),
  profile: z.string().max(100).optional(),
  includeHeader: z.boolean().optional(),
  includeFooter: z.boolean().optional(),
  // What the editor currently shows, unsaved edits included. Exported as-is
  // and never written back.
  content: z.string().max(10_000_000).optional(),
});

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

let cachedFonts: DocxFonts | null | undefined;

/** Computer Modern (KaTeX's own faces) for the Article style, read once per process. */
function articleFonts(): DocxFonts | undefined {
  if (cachedFonts !== undefined) return cachedFonts ?? undefined;
  cachedFonts = null;
  const dist = resolveKatexDistDir();
  if (dist) {
    const read = (name: string) => {
      try { return fs.readFileSync(path.join(dist, 'fonts', `KaTeX_${name}.ttf`)); } catch { return undefined; }
    };
    const regular = read('Main-Regular');
    if (regular) {
      cachedFonts = { regular, bold: read('Main-Bold'), italic: read('Main-Italic'), boldItalic: read('Main-BoldItalic'), mono: read('Typewriter-Regular') };
    }
  }
  if (!cachedFonts) console.warn('[export-docx] KaTeX fonts not found; the Word file will use Cambria');
  return cachedFonts ?? undefined;
}

/**
 * Reads an image the document shows. Only the notebook owner's own uploads
 * (already authorised above) are read, from disk; nothing is fetched over
 * the network, so a crafted image address can't reach anything.
 */
async function loadImage(src: string): Promise<DocxImage | null> {
  const m = /^\/api\/uploads\/([a-f0-9]{8}_[a-f0-9]{24}\.(?:png|jpg|gif))$/.exec(src);
  if (!m) return null;
  const data = await readLocalUpload(m[1]);
  if (!data) return null;
  const size = imageSize(data);
  if (!size || !size.width || !size.height) return null;
  return { data, ...size };
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: 'Sign in to continue.' }, { status: 401 });
  }

  const limited = enforceRateLimit(req, 'docx-export', 10, 60_000, session.userId);
  if (limited) return limited;

  try {
    const { id } = await params;
    const notebook = await db.notebook.findUnique({ where: { id } });
    if (!notebook || notebook.userId !== session.userId) {
      return NextResponse.json({ error: 'Notebook not found.' }, { status: 404 });
    }

    const parsed = exportOptionsSchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Some fields are missing or invalid.', details: parsed.error.flatten() }, { status: 400 });
    }
    const { title, profile, includeHeader, includeFooter, content } = parsed.data;
    const exportName = (title || '').replace(/\s+/g, ' ').trim() || notebook.title;

    const page = await db.notebookPage.findUnique({ where: { notebookId: id } });
    if (!page) {
      return NextResponse.json({ error: 'This notebook has no document yet.' }, { status: 404 });
    }
    const pages: ExportPage[] = [{
      id: page.id,
      title: page.title,
      content: typeof content === 'string' ? stripPageMetadata(content) : page.content,
      tags: page.tags || [],
    }];

    const user = await db.user.findUnique({ where: { id: session.userId } });
    const project = notebook.projectId ? await db.project.findUnique({ where: { id: notebook.projectId } }) : null;
    const style = pdfStyleFor(profile);

    // The same rendered, sanitised HTML the PDF prints, read as a DOM.
    const html = parseMarkdownToHtml(pages[0].content, pages, page.id, true);
    const { JSDOM } = await import('jsdom');
    const dom = new JSDOM(`<!DOCTYPE html><body><div id="doc">${html}</div></body>`);
    const root = dom.window.document.getElementById('doc')!;

    const buffer = await buildNotebookDocx(root, {
      title: exportName,
      projectName: project?.name ?? null,
      authorName: user?.name || '',
      style,
      includeHeader: includeHeader !== false,
      includeFooter: includeFooter !== false,
      layout: normalizeLayout(notebook.layout),
      fonts: style === 'article' ? articleFonts() : undefined,
      loadImage,
    });
    dom.window.close();

    // A .docx is a zip: never hand back anything else as one.
    if (buffer.length < 100 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new Error(`Built ${buffer.length} bytes that aren't a Word file`);
    }

    const fileNameBase = exportName
      .replace(/[^a-z0-9\- ]/gi, '')
      .trim()
      .replace(/\s+/g, '_') || 'notebook-export';

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': DOCX_MIME,
        'Content-Disposition': `attachment; filename="${fileNameBase}.docx"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    console.error('[export-docx] failed:', err);
    return NextResponse.json({ error: 'Something went wrong on our side. Try again.' }, { status: 500 });
  }
}

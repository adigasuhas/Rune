/**
 * A notebook as a Word document (.docx), set like its PDF.
 *
 * Input is the same rendered, sanitised HTML the PDF export prints
 * (`parseMarkdownToHtml(…, isPdfExport = true)`), as a DOM element - jsdom
 * on the server, or a browser's own DOM. Each PDF style (Article, Preview)
 * is carried over as Word styles: the faces, sizes, spacing, heading
 * numbers, booktabs tables, the running head and the page numbers. The
 * Minutes layout's rules hold too: no heading numbers, and each meeting on a
 * new page.
 *
 * Equations become native Word equations, built from the MathML KaTeX emits
 * beside its HTML, so they stay editable in Word.
 */
import {
  AlignmentType,
  BorderStyle,
  CharacterSet,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Math as DocxMath,
  MathFraction,
  MathIntegral,
  MathLimitLower,
  MathLimitUpper,
  MathRadical,
  MathRun,
  MathSubScript,
  MathSubSuperScript,
  MathSum,
  MathSuperScript,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TabStopType,
  TextRun,
  WidthType,
  type IRunOptions,
  type MathComponent,
  type ParagraphChild,
} from 'docx';
import { pdfMargins, type PdfStyle } from './notebookExport';
import type { NotebookLayout } from './notebookLayout';

export interface DocxImage {
  data: Buffer;
  type: 'png' | 'jpg' | 'gif';
  width: number;
  height: number;
}

export interface DocxFonts {
  /** Computer Modern (KaTeX_Main), embedded for the Article style. */
  regular: Buffer;
  bold?: Buffer;
  italic?: Buffer;
  boldItalic?: Buffer;
  /** Computer Modern Typewriter, for code. */
  mono?: Buffer;
}

export interface DocxExportOptions {
  /** The export's name: the running head, the footer (Preview) and the document's title. */
  title: string;
  projectName?: string | null;
  authorName?: string;
  style: PdfStyle;
  includeHeader: boolean;
  includeFooter: boolean;
  layout?: NotebookLayout;
  /** Faces to embed (Article). Without them Word uses a close stand-in. */
  fonts?: DocxFonts;
  /** Reads an image the document shows. Anything it can't (or won't) read is left as its description. */
  loadImage?: (src: string) => Promise<DocxImage | null>;
}

// ---- Units ------------------------------------------------------------
const PT = 20; // twips per point
const CM = 567; // twips per centimetre
const half = (pt: number) => Math.round(pt * 2); // half-points, for run sizes
const cmToTwip = (v: string) => Math.round(parseFloat(v) * CM);
const A4 = { width: 11906, height: 16838 };

// ---- The two looks, as the PDF sets them (see getPdfStyles) -------------
interface Look {
  body: string;
  mono: string;
  size: number; // pt
  leading: number; // line-height multiple
  justify: boolean;
  paraAfter: number; // pt between paragraphs
  indent: number; // pt first-line indent for p + p (Article)
  headings: Array<{ size: number; bold: boolean; before: number; after: number; numberTab: number }>;
  numbered: boolean;
  thHeavy: boolean;
  link: { color?: string; underline?: boolean };
}

const LOOKS: Record<PdfStyle, Look> = {
  article: {
    body: 'KaTeX_Main',
    mono: 'KaTeX_Typewriter',
    size: 11,
    leading: 1.36,
    justify: true,
    paraAfter: 0,
    indent: 16.5,
    headings: [
      { size: 14.4, bold: true, before: 21.6, after: 9.4, numberTab: 1.5 * 14.4 },
      { size: 12, bold: true, before: 15, after: 6.6, numberTab: 2.3 * 12 },
      { size: 11, bold: true, before: 12.1, after: 5, numberTab: 3 * 11 },
    ],
    numbered: true,
    thHeavy: false,
    link: { color: '1F3B8F' },
  },
  preview: {
    body: 'Georgia',
    mono: 'Consolas',
    size: 11.5,
    leading: 1.62,
    justify: false,
    paraAfter: 9.8,
    indent: 0,
    headings: [
      { size: 17, bold: false, before: 25.5, after: 8.5, numberTab: 0 },
      { size: 13.5, bold: false, before: 17.5, after: 5.4, numberTab: 0 },
      { size: 11.5, bold: true, before: 12.6, after: 4, numberTab: 0 },
    ],
    numbered: false,
    thHeavy: true,
    link: { underline: true },
  },
};

const INK = '111111';

// ---- Reading the HTML -------------------------------------------------
const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'DL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'FIGURE', 'SECTION', 'ARTICLE', 'HR', 'FIGCAPTION']);
const isElement = (n: Node): n is Element => n.nodeType === 1;
const isText = (n: Node) => n.nodeType === 3;
const hasClass = (el: Element, c: string) => el.classList?.contains(c);
const isBlock = (n: Node) => isElement(n) && (BLOCK_TAGS.has(n.tagName) || hasClass(n, 'katex-display'));

interface Fmt {
  bold?: boolean;
  italics?: boolean;
  underline?: boolean;
  strike?: boolean;
  mono?: boolean;
  smallCaps?: boolean;
  color?: string;
  shading?: string;
  superScript?: boolean;
  subScript?: boolean;
  size?: number; // pt
}

function hexColor(css: string | null | undefined): string | undefined {
  if (!css) return undefined;
  const v = css.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) return m[1].split('').map((c) => c + c).join('').toUpperCase();
  m = /^#([0-9a-f]{6})/.exec(v);
  if (m) return m[1].toUpperCase();
  m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/.exec(v);
  if (m) return [m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase();
  return undefined;
}

function styleProp(el: Element, prop: string): string | undefined {
  const style = el.getAttribute('style') || '';
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i').exec(style);
  return m ? m[1].trim() : undefined;
}

// ---- Images -------------------------------------------------------------

/** Width and height of a PNG, JPEG or GIF from its header, or null. */
export function imageSize(data: Buffer): { type: DocxImage['type']; width: number; height: number } | null {
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) {
    return { type: 'png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (data.length > 10 && data.toString('latin1', 0, 3) === 'GIF') {
    return { type: 'gif', width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  }
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let i = 2;
    while (i + 9 < data.length) {
      if (data[i] !== 0xff) { i++; continue; }
      const marker = data[i + 1];
      const len = data.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { type: 'jpg', height: data.readUInt16BE(i + 5), width: data.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

// ---- Maths: KaTeX's MathML to Word equations ------------------------------

const NARY_SUM = new Set(['∑']);
const NARY_INT = new Set(['∫', '∬', '∭', '∮']);
const mathChildren = (el: Element) => Array.from(el.children);
const asMath = (x: unknown) => x as MathComponent;

function mathText(el: Element): string {
  return (el.textContent || '').replace(/\s+/g, ' ');
}

function mathRun(el: Element): MathComponent[] {
  // Invisible operators (function application, invisible times) have no glyph to draw.
  const text = mathText(el).replace(/[\u2061-\u2064]/g, '');
  if (!text) return [];
  const tag = el.tagName.toLowerCase();
  if (tag === 'mtext') return [new MathRun({ text, normalText: true })];
  if (tag === 'mi') {
    const variant = el.getAttribute('mathvariant');
    // Words in an equation (sin, log, a \mathrm label) stand upright, as LaTeX sets them.
    if (variant === 'bold') return [new MathRun({ text, style: 'bold' })];
    if (variant === 'normal' || text.length > 1) return [new MathRun({ text, style: 'plain' })];
  }
  return [new MathRun(text)];
}

/** One MathML node as Word equation parts. `rest` lets a big operator take what follows as its body. */
function mathNode(el: Element): MathComponent[] {
  const tag = el.tagName.toLowerCase();
  const kids = mathChildren(el);
  const one = (i: number) => (kids[i] ? mathNode(kids[i]) : []);
  switch (tag) {
    case 'mi': case 'mn': case 'mo': case 'mtext': case 'ms':
      return mathRun(el);
    case 'mspace':
      return [new MathRun('\u2009')];
    case 'mfrac':
      return [new MathFraction({ numerator: one(0), denominator: one(1) })];
    case 'msqrt':
      return [new MathRadical({ children: mathRow(kids) })];
    case 'mroot':
      return [new MathRadical({ children: one(0), degree: one(1) })];
    case 'msup':
      return [new MathSuperScript({ children: one(0), superScript: one(1) })];
    case 'msub':
      return [new MathSubScript({ children: one(0), subScript: one(1) })];
    case 'msubsup':
      return [new MathSubSuperScript({ children: one(0), subScript: one(1), superScript: one(2) })];
    case 'munder': {
      // lim, max, min: the limit under the word.
      return [asMath(new MathLimitLower({ children: one(0), limit: one(1) }))];
    }
    case 'mover':
      // Accents and over-braces: the mark above its base.
      return [asMath(new MathLimitUpper({ children: one(0), limit: one(1) }))];
    case 'munderover':
      return [new MathSubSuperScript({ children: one(0), subScript: one(1), superScript: one(2) })];
    case 'mtable':
      // A matrix or cases inside an equation: rows side by side, separated.
      return Array.from(el.querySelectorAll(':scope > mtr')).flatMap((row, i) => [
        ...(i ? [new MathRun('; ')] : []),
        ...Array.from(row.children).flatMap((cell, j) => [...(j ? [new MathRun('  ')] : []), ...mathRow(Array.from(cell.children))]),
      ]);
    case 'mphantom':
      return [];
    default:
      // mrow, mstyle, semantics, mpadded, menclose, mtd...: just their contents.
      return mathRow(kids);
  }
}

/** A row of MathML nodes. A sum or integral with limits takes the next node as its body, as Word's n-ary needs one. */
function mathRow(nodes: Element[]): MathComponent[] {
  const out: MathComponent[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const tag = el.tagName.toLowerCase();
    // \mathrm{nm/s} arrives a letter at a time: one upright run reads (and edits) as one word.
    if (tag === 'mi' && el.getAttribute('mathvariant') === 'normal' && nodes[i + 1]?.tagName.toLowerCase() === 'mi' && nodes[i + 1].getAttribute('mathvariant') === 'normal') {
      let text = '';
      while (nodes[i] && nodes[i].tagName.toLowerCase() === 'mi' && nodes[i].getAttribute('mathvariant') === 'normal') text += mathText(nodes[i++]);
      i--;
      out.push(new MathRun({ text, style: 'plain' }));
      continue;
    }
    if (['msubsup', 'munderover', 'msub', 'munder', 'msup', 'mover', 'mo'].includes(tag)) {
      const base = tag === 'mo' ? el : el.children[0];
      const op = base && base.tagName.toLowerCase() === 'mo' ? (base.textContent || '').trim() : '';
      if (NARY_SUM.has(op) || NARY_INT.has(op)) {
        const k = Array.from(el.children);
        const lower = ['msubsup', 'munderover', 'msub', 'munder'].includes(tag) && k[1] ? mathNode(k[1]) : undefined;
        const upper = tag === 'msubsup' || tag === 'munderover' ? (k[2] ? mathNode(k[2]) : undefined) : ['msup', 'mover'].includes(tag) && k[1] ? mathNode(k[1]) : undefined;
        const body = nodes[i + 1] ? mathNode(nodes[i + 1]) : [];
        i++;
        const opts = { children: body, ...(lower ? { subScript: lower } : {}), ...(upper ? { superScript: upper } : {}) };
        out.push(NARY_SUM.has(op) ? new MathSum(opts) : new MathIntegral(opts));
        continue;
      }
    }
    out.push(...mathNode(el));
  }
  return out;
}

/**
 * A KaTeX element (`.katex`) as equation parts, plus its \tag / equation
 * number when it has one. Null when there's no MathML to read.
 */
export function katexToMath(katex: Element): { parts: MathComponent[]; tag?: string; rows?: MathComponent[][] } | null {
  const math = katex.querySelector('math');
  if (!math) return null;
  const top = Array.from(math.children).filter((c) => c.tagName.toLowerCase() !== 'annotation');
  // A numbered display: KaTeX lays it out as a table of [gap, equation, gap, (n)].
  const root = top.length === 1 && top[0].tagName.toLowerCase() === 'mrow' && top[0].children.length === 1 ? top[0].children[0] : top[0];
  if (top.length === 1 && root?.tagName.toLowerCase() === 'mtable') {
    const rows = Array.from(root.children).filter((r) => r.tagName.toLowerCase() === 'mtr');
    const cells = rows.length === 1 ? Array.from(rows[0].children) : [];
    if (cells.length === 4 && cells[0].getAttribute('width') === '50%') {
      return { parts: mathRow(Array.from(cells[1].children)), tag: mathText(cells[3]).trim() };
    }
    // align / gather: one line per row.
    if (rows.length > 1 && math.getAttribute('display') === 'block') {
      return { parts: [], rows: rows.map((r) => Array.from(r.children).flatMap((c) => mathRow(Array.from(c.children)))) };
    }
  }
  return { parts: mathRow(top) };
}

// ---- The converter ----------------------------------------------------------

type Block = Paragraph | Table;

class Converter {
  private look: Look;
  private out: Block[] = [];
  private counters = [0, 0, 0];
  private seenMeeting = false;
  private pendingPageBreak = false;
  private lastWasBodyPara = false;
  private olInstance = 0;
  private textWidthTwip: number;
  private pendingSpaceBefore = 0;

  constructor(private opts: DocxExportOptions, look: Look) {
    this.look = look;
    const m = pdfMargins(opts.style);
    this.textWidthTwip = A4.width - cmToTwip(m.left) - cmToTwip(m.right);
  }

  get blocks() { return this.out; }

  private get minutes() { return this.opts.layout === 'minutes'; }

  private run(text: string, f: Fmt): TextRun {
    const o: IRunOptions = {
      text,
      bold: f.bold,
      italics: f.italics,
      underline: f.underline ? {} : undefined,
      strike: f.strike,
      smallCaps: f.smallCaps,
      color: f.color,
      superScript: f.superScript,
      subScript: f.subScript,
      size: f.size ? half(f.size) : undefined,
      font: f.mono ? this.look.mono : undefined,
      shading: f.shading ? { type: ShadingType.CLEAR, color: 'auto', fill: f.shading } : undefined,
    };
    return new TextRun(o);
  }

  /** Inline content of `nodes` as runs, with spaces collapsed as HTML does and trimmed at the edges. */
  async inline(nodes: Node[], f: Fmt): Promise<ParagraphChild[]> {
    return this.toRuns(trimPieces(await this.collect(nodes, f)));
  }

  private toRuns(pieces: Piece[]): ParagraphChild[] {
    const out: ParagraphChild[] = [];
    for (const p of pieces) {
      if (p.kind === 'text') { if (p.text) out.push(this.run(p.text, p.fmt)); }
      else if (p.kind === 'child') out.push(p.child);
      else if (p.kind === 'break') out.push(new TextRun({ text: '', break: 1 }));
      else {
        const kids = this.toRuns(p.pieces) as TextRun[];
        if (kids.length) out.push(new ExternalHyperlink({ link: p.href, children: kids }));
      }
    }
    return out;
  }

  private async collect(nodes: Node[], f: Fmt): Promise<Piece[]> {
    const out: Piece[] = [];
    for (const n of nodes) {
      if (isText(n)) {
        const t = (n.textContent || '').replace(/\s+/g, ' ');
        if (t) out.push({ kind: 'text', text: t, fmt: f });
        continue;
      }
      if (!isElement(n)) continue;
      const el = n;
      const tag = el.tagName;
      if (hasClass(el, 'katex')) {
        const m = katexToMath(el);
        if (m) out.push({ kind: 'child', child: new DocxMath({ children: m.rows ? m.rows.flat() : m.parts }) });
        else out.push({ kind: 'text', text: mathText(el), fmt: { ...f, italics: true } });
        continue;
      }
      if (hasClass(el, 'katex-mathml') || hasClass(el, 'katex-html') || tag.toLowerCase() === 'svg' || tag === 'STYLE') continue;
      if (tag === 'BR') { out.push({ kind: 'break' }); continue; }
      if (tag === 'IMG') {
        const img = await this.image(el);
        if (img) out.push({ kind: 'child', child: img });
        continue;
      }
      const g: Fmt = { ...f };
      if (tag === 'STRONG' || tag === 'B') g.bold = true;
      if (tag === 'EM' || tag === 'I') g.italics = !f.italics;
      if (tag === 'U') g.underline = true;
      if (tag === 'S' || tag === 'DEL') g.strike = true;
      if (tag === 'SUP') g.superScript = true;
      if (tag === 'SUB') g.subScript = true;
      if (tag === 'CODE' || tag === 'KBD' || hasClass(el, 'ltx-tt')) {
        g.mono = true;
        if (this.opts.style === 'preview') g.shading = 'F3F1EA';
      }
      if (hasClass(el, 'ltx-sc') || styleProp(el, 'font-variant') === 'small-caps') g.smallCaps = true;
      const color = hexColor(styleProp(el, 'color'));
      if (color) g.color = color;
      const bg = hexColor(styleProp(el, 'background-color') || styleProp(el, 'background'));
      if (bg) g.shading = bg;
      if (tag === 'A') {
        const href = el.getAttribute('href') || '';
        const link = { ...g, color: this.look.link.color ?? g.color, underline: this.look.link.underline || g.underline };
        const kids = await this.collect(Array.from(el.childNodes), /^(https?:|mailto:)/i.test(href) ? link : g);
        // A cross-reference keeps just its text, as in the PDF.
        if (/^(https?:|mailto:)/i.test(href)) out.push({ kind: 'link', href, pieces: kids });
        else out.push(...kids);
        continue;
      }
      out.push(...(await this.collect(Array.from(el.childNodes), g)));
    }
    return out;
  }

  private async image(el: Element): Promise<ImageRun | TextRun | null> {
    const src = el.getAttribute('src') || '';
    const alt = el.getAttribute('alt') || '';
    const img = this.opts.loadImage ? await this.opts.loadImage(src).catch(() => null) : null;
    if (!img) return alt ? this.run(`[${alt}]`, { italics: true }) : null;
    // As in the PDF: no wider than the text, no taller than 9.5 cm.
    const maxW = (this.textWidthTwip / 1440) * 96;
    const maxH = (9.5 / 2.54) * 96;
    const scale = Math.min(1, maxW / img.width, maxH / img.height);
    return new ImageRun({ type: img.type, data: img.data, transformation: { width: Math.round(img.width * scale), height: Math.round(img.height * scale) }, altText: alt ? { name: alt, description: alt, title: alt } : undefined });
  }

  private para(children: ParagraphChild[], extra: Record<string, unknown> = {}): Paragraph {
    const spaceBefore = this.pendingSpaceBefore;
    this.pendingSpaceBefore = 0;
    if (spaceBefore) {
      const sp = (extra.spacing as Record<string, number> | undefined) ?? {};
      extra = { ...extra, spacing: { ...sp, before: Math.max(sp.before ?? 0, Math.round(spaceBefore * PT)) } };
    }
    return new Paragraph({ children, ...this.takePageBreak(), ...extra });
  }

  private takePageBreak(): { pageBreakBefore?: boolean } {
    if (!this.pendingPageBreak) return {};
    this.pendingPageBreak = false;
    return { pageBreakBefore: true };
  }

  private bodyPara(children: ParagraphChild[], opts: { align?: string; left?: number } = {}) {
    if (!children.length) return;
    const first = this.look.indent && this.lastWasBodyPara ? Math.round(this.look.indent * PT) : 0;
    const indent = first || opts.left ? { ...(first ? { firstLine: first } : {}), ...(opts.left ? { left: Math.round(opts.left) } : {}) } : undefined;
    const alignment = opts.align === 'center' ? AlignmentType.CENTER : opts.align === 'right' ? AlignmentType.RIGHT : opts.align === 'left' ? AlignmentType.LEFT : undefined;
    this.out.push(this.para(children, { indent, ...(alignment ? { alignment } : {}) }));
    this.lastWasBodyPara = true;
  }

  private push(b: Block) {
    this.out.push(b);
    this.lastWasBodyPara = false;
  }

  /** Converts the children of a container, gathering loose inline content into paragraphs. */
  async blocksOf(container: Element, ctx: Ctx = {}) {
    let buffer: Node[] = [];
    const flush = async () => {
      if (!buffer.length) return;
      const nodes = buffer;
      buffer = [];
      if (nodes.every((n) => isText(n) && !(n.textContent || '').trim())) return;
      const runs = await this.inline(nodes, {});
      if (runs.length) this.bodyPara(runs, { align: styleProp(container, 'text-align'), left: ctx.indent });
    };
    for (const n of Array.from(container.childNodes)) {
      if (isBlock(n)) { await flush(); await this.block(n as Element, ctx); }
      else if (isText(n) || isElement(n)) buffer.push(n);
    }
    await flush();
  }

  async block(el: Element, ctx: Ctx = {}): Promise<void> {
    const tag = el.tagName;
    if (hasClass(el, 'page-break')) { this.pendingPageBreak = true; return; }
    if (hasClass(el, 'ltx-eqlabel') || hasClass(el, 'pdf-font-preload')) return;
    if (/^H[1-6]$/.test(tag) && !hasClass(el, 'ltx-abstract-title')) return this.heading(el);
    if (tag === 'P') {
      const runs = await this.inline(Array.from(el.childNodes), {});
      this.bodyPara(runs, { align: styleProp(el, 'text-align'), left: ctx.indent });
      return;
    }
    if (tag === 'UL' || tag === 'OL') return this.list(el, ctx.list);
    if (tag === 'DL') return this.description(el);
    if (tag === 'TABLE') return this.table(el);
    if (tag === 'PRE') return this.verbatim(el);
    if (tag === 'HR') { this.push(this.para([], { border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: '999999', space: 1 } } })); return; }
    if (tag === 'BLOCKQUOTE' || hasClass(el, 'ltx-quote')) return this.quote(el);
    if (hasClass(el, 'katex-display') || hasClass(el, 'ltx-equation')) return this.displayMath(el);
    if (hasClass(el, 'ltx-figure') || hasClass(el, 'ltx-table')) return this.float(el);
    if (hasClass(el, 'ltx-abstract')) return this.abstract(el);
    if (hasClass(el, 'ltx-env')) return this.theorem(el);
    if (hasClass(el, 'doc-tags')) {
      const runs = await this.inline(Array.from(el.childNodes), { size: this.look.size * 0.85 });
      this.push(this.para(runs, { alignment: AlignmentType.CENTER, spacing: { after: 20 * PT } }));
      return;
    }
    // Other containers (center, minipage, the page's wrappers): their contents.
    await this.blocksOf(el, ctx);
  }

  private async heading(el: Element) {
    const level = Math.min(3, Math.max(1, (el.classList.contains('ltx-1') ? 1 : el.classList.contains('ltx-2') ? 2 : el.classList.contains('ltx-3') ? 3 : Number(el.tagName[1]) - 1))) as 1 | 2 | 3;
    const spec = this.look.headings[level - 1];
    const runs = await this.inline(Array.from(el.childNodes), {});
    const numbered = this.look.numbered && !this.minutes && !el.classList.contains('ltx-nonum');
    if (numbered) {
      this.counters[level - 1]++;
      for (let i = level; i < 3; i++) this.counters[i] = 0;
      const label = this.counters.slice(0, level).join('.');
      runs.unshift(new TextRun({ text: `${label}\t` }));
    }
    // Minutes: every meeting after the first starts a new page (a \newpage just before doesn't add another).
    const meetingBreak = this.minutes && level === 1 && this.seenMeeting && !this.pendingPageBreak;
    if (level === 1) this.seenMeeting = true;
    this.out.push(this.para(runs, {
      heading: [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][level - 1],
      ...(meetingBreak ? { pageBreakBefore: true } : {}),
      ...(numbered && spec.numberTab ? { tabStops: [{ type: TabStopType.LEFT, position: Math.round(spec.numberTab * PT) }] } : {}),
    }));
    this.lastWasBodyPara = false;
  }

  private async list(el: Element, parent?: ListCtx) {
    const ordered = el.tagName === 'OL';
    const ctx: ListCtx = {
      bulletDepth: (parent?.bulletDepth ?? -1) + (ordered ? 0 : 1),
      numberDepth: (parent?.numberDepth ?? -1) + (ordered ? 1 : 0),
      depth: (parent?.depth ?? -1) + 1,
      instance: ordered ? ++this.olInstance : parent?.instance ?? 0,
    };
    for (const li of Array.from(el.children).filter((c) => c.tagName === 'LI')) {
      const lead: Node[] = [];
      const rest: Element[] = [];
      for (const n of Array.from(li.childNodes)) {
        if (rest.length || isBlock(n)) { if (isElement(n)) rest.push(n); }
        else lead.push(n);
      }
      const runs = await this.inline(lead, {});
      const level = Math.min(3, ordered ? ctx.numberDepth : ctx.bulletDepth);
      this.push(this.para(runs, {
        numbering: ordered ? { reference: 'rune-numbers', level, instance: ctx.instance } : { reference: 'rune-bullets', level },
        indent: { left: Math.round((ctx.depth + 1) * 1.6 * this.look.size * PT), hanging: Math.round(1.1 * this.look.size * PT) },
        spacing: { before: Math.round(0.18 * this.look.size * PT), after: Math.round(0.18 * this.look.size * PT) },
      }));
      for (const b of rest) {
        if (b.tagName === 'UL' || b.tagName === 'OL') await this.list(b, ctx);
        // Later paragraphs of an item sit at the item's indent.
        else await this.block(b, { list: ctx, indent: (ctx.depth + 1) * 1.6 * this.look.size * PT });
      }
    }
    this.lastWasBodyPara = false;
  }

  /** description: each term in bold, run in with its text (Attendees, Purpose in minutes). */
  private async description(el: Element) {
    const items = Array.from(el.querySelectorAll(':scope > .ltx-ditem, :scope > div'));
    const pairs: Array<{ dt: Element | null; dd: Element | null }> = items.length
      ? items.map((it) => ({ dt: it.querySelector('dt'), dd: it.querySelector('dd') }))
      : Array.from(el.querySelectorAll(':scope > dt')).map((dt) => ({ dt, dd: dt.nextElementSibling?.tagName === 'DD' ? dt.nextElementSibling : null }));
    for (const { dt, dd } of pairs) {
      const term = dt ? await this.inline(Array.from(dt.childNodes), { bold: true }) : [];
      const lead: Node[] = [];
      const rest: Element[] = [];
      for (const n of Array.from(dd?.childNodes ?? [])) {
        if (rest.length || isBlock(n)) { if (isElement(n)) rest.push(n); } else lead.push(n);
      }
      const body = await this.inline(lead, {});
      this.push(this.para([...term, ...(body.length ? [new TextRun(' '), ...body] : [])], {
        spacing: { before: Math.round(0.2 * this.look.size * PT), after: Math.round(0.2 * this.look.size * PT) },
        indent: { left: Math.round(1.5 * this.look.size * PT), hanging: Math.round(1.5 * this.look.size * PT) },
      }));
      for (const b of rest) await this.block(b);
    }
    this.lastWasBodyPara = false;
  }

  private async table(el: Element) {
    const rows = Array.from(el.querySelectorAll('tr'));
    if (!rows.length) return;
    const heavy = { style: BorderStyle.SINGLE, size: this.opts.style === 'article' ? 8 : 6, color: this.opts.style === 'article' ? '000000' : '222222' };
    const light = { style: BorderStyle.SINGLE, size: 4, color: heavy.color };
    const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
    const headerRows = rows.findIndex((r) => !r.querySelector('th'));
    const headCount = headerRows === -1 ? 0 : headerRows;
    const size = this.look.size * 0.92;
    const docRows: TableRow[] = [];
    for (let r = 0; r < rows.length; r++) {
      const cells: TableCell[] = [];
      for (const cell of Array.from(rows[r].children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH')) {
        const isHead = cell.tagName === 'TH';
        const runs = await this.inline(Array.from(cell.childNodes), { size, bold: isHead && this.look.thHeavy });
        const align = styleProp(cell, 'text-align');
        cells.push(new TableCell({
          children: [new Paragraph({ children: runs, alignment: align === 'center' ? AlignmentType.CENTER : align === 'right' ? AlignmentType.RIGHT : AlignmentType.LEFT, spacing: { before: 0, after: 0, line: 240 } })],
          columnSpan: Number(cell.getAttribute('colspan')) > 1 ? Number(cell.getAttribute('colspan')) : undefined,
          margins: { top: Math.round(0.32 * size * PT), bottom: Math.round(0.32 * size * PT), left: Math.round(0.85 * size * PT), right: Math.round(0.85 * size * PT) },
          borders: {
            top: r === 0 ? heavy : none,
            bottom: r === rows.length - 1 ? heavy : r === headCount - 1 ? light : none,
            left: none,
            right: none,
          },
        }));
      }
      if (cells.length) docRows.push(new TableRow({ children: cells, tableHeader: r < headCount, cantSplit: true }));
    }
    if (!docRows.length) return;
    this.push(new Table({ rows: docRows, alignment: AlignmentType.CENTER, width: { size: 0, type: WidthType.AUTO }, borders: { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none } }));
  }

  private async verbatim(el: Element) {
    const lines = (el.textContent || '').replace(/\n$/, '').split('\n');
    const size = this.opts.style === 'article' ? 9.5 : 9;
    const shade = this.opts.style === 'preview' ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'F6F5F1' } } : {};
    lines.forEach((line, i) => {
      this.push(this.para([this.run(line.replace(/ /g, '\u00a0') || '\u00a0', { mono: true, size })], {
        spacing: { before: i === 0 ? Math.round(0.8 * this.look.size * PT) : 0, after: i === lines.length - 1 ? Math.round(0.8 * this.look.size * PT) : 0, line: Math.round(240 * 1.3) },
        indent: { left: this.opts.style === 'article' ? Math.round(1.5 * this.look.size * PT) : Math.round(0.85 * this.look.size * PT) },
        alignment: AlignmentType.LEFT,
        ...shade,
      }));
    });
  }

  private async quote(el: Element) {
    const runs = await this.inline(Array.from(el.childNodes).filter((n) => !isBlock(n)), this.opts.style === 'preview' ? { italics: true, color: '333333' } : {});
    const side = Math.round(2.4 * this.look.size * PT);
    this.push(this.para(runs, this.opts.style === 'preview'
      ? { indent: { left: Math.round(1 * this.look.size * PT) }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: 'CCCCCC', space: 8 } }, spacing: { before: 10 * PT, after: 10 * PT } }
      : { indent: { left: side, right: side }, spacing: { before: 9 * PT, after: 9 * PT } }));
    for (const b of Array.from(el.children).filter(isBlock)) await this.block(b);
  }

  private async displayMath(el: Element) {
    const katex = el.querySelector('.katex');
    if (!katex) return this.blocksOf(el);
    const m = katexToMath(katex);
    const spacing = { before: Math.round(0.75 * this.look.size * PT), after: Math.round(0.75 * this.look.size * PT) };
    const keep = { keepLines: true };
    if (!m) { this.push(this.para([this.run(mathText(katex), { italics: true })], { alignment: AlignmentType.CENTER, spacing, ...keep })); return; }
    if (m.rows) {
      m.rows.forEach((row, i) => this.push(this.para([new DocxMath({ children: row })], { alignment: AlignmentType.CENTER, spacing: { before: i ? 0 : spacing.before, after: i === m.rows!.length - 1 ? spacing.after : Math.round(0.3 * this.look.size * PT) }, ...keep })));
      return;
    }
    if (m.tag) {
      // The number at the right margin, the equation centred: a centre tab and a right tab.
      this.push(this.para([new TextRun('\t'), new DocxMath({ children: m.parts }), new TextRun(`\t${m.tag}`)], {
        tabStops: [{ type: TabStopType.CENTER, position: Math.round(this.textWidthTwip / 2) }, { type: TabStopType.RIGHT, position: this.textWidthTwip }],
        alignment: AlignmentType.LEFT, spacing, ...keep,
      }));
      return;
    }
    this.push(this.para([new DocxMath({ children: m.parts })], { alignment: AlignmentType.CENTER, spacing, ...keep }));
  }

  /** A figure or a table float: its content centred, its caption small beneath (or above a table). */
  private async float(el: Element) {
    // Space above the float, as the PDF's 1.3em margin.
    this.pendingSpaceBefore = 1.3 * this.look.size;
    for (const child of Array.from(el.children)) {
      if (hasClass(child, 'ltx-caption')) {
        const runs = await this.inline(Array.from(child.childNodes), { size: this.look.size * 0.9 });
        this.push(this.para(runs, { alignment: AlignmentType.CENTER, spacing: { before: Math.round(0.6 * this.look.size * PT), after: Math.round(0.6 * this.look.size * PT) }, indent: { left: Math.round(this.textWidthTwip * 0.06), right: Math.round(this.textWidthTwip * 0.06) }, keepNext: hasClass(el, 'ltx-table') }));
      } else if (child.tagName === 'IMG') {
        const img = await this.image(child);
        if (img) this.push(this.para([img], { alignment: AlignmentType.CENTER, keepNext: true }));
      } else {
        await this.block(child);
      }
    }
    this.lastWasBodyPara = false;
  }

  private async abstract(el: Element) {
    const article = this.opts.style === 'article';
    const title = el.querySelector('.ltx-abstract-title');
    const body = el.querySelector('.ltx-abstract-body') || el;
    if (title) this.push(this.para([this.run(title.textContent?.trim() || 'Abstract', { bold: true, size: article ? 10 : 9, color: article ? INK : '555555' })], { alignment: article ? AlignmentType.CENTER : AlignmentType.LEFT, spacing: { before: 12 * PT, after: 4 * PT }, keepNext: true }));
    const runs = await this.inline(Array.from(body.childNodes), article ? { size: 10 } : { italics: true });
    const side = article ? Math.round(2.6 * this.look.size * PT) : 0;
    this.push(this.para(runs, article
      ? { indent: { left: side, right: side }, alignment: AlignmentType.JUSTIFIED, spacing: { after: 16 * PT } }
      : { indent: { left: Math.round(this.look.size * PT) }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: 'CCCCCC', space: 8 } }, spacing: { after: 16 * PT } }));
  }

  /** Theorem-like environments, amsthm's plain style: "Theorem. Body" (body italic in Article). */
  private async theorem(el: Element) {
    const name = el.querySelector('.ltx-env-title')?.textContent?.trim() || '';
    const bodyNodes = Array.from(el.childNodes).filter((n) => !(isElement(n) && hasClass(n, 'ltx-env-name')));
    const lead: Node[] = [];
    const rest: Element[] = [];
    for (const n of bodyNodes) { if (rest.length || isBlock(n)) { if (isElement(n)) rest.push(n); } else lead.push(n); }
    const runs = await this.inline(lead, this.opts.style === 'article' ? { italics: true } : {});
    const label = name ? [this.run(`${name.charAt(0).toUpperCase()}${name.slice(1)}. `, { bold: true })] : [];
    this.push(this.para([...label, ...runs], { spacing: { before: 10 * PT, after: 10 * PT } }));
    for (const b of rest) await this.block(b);
  }
}

interface ListCtx { bulletDepth: number; numberDepth: number; depth: number; instance: number }
interface Ctx { list?: ListCtx; indent?: number }

type Piece =
  | { kind: 'text'; text: string; fmt: Fmt }
  | { kind: 'child'; child: ParagraphChild }
  | { kind: 'break' }
  | { kind: 'link'; href: string; pieces: Piece[] };

/**
 * HTML's whitespace rules on a paragraph's text: no space at either edge,
 * and never two in a row across a formatting boundary.
 */
export function trimPieces(pieces: Piece[]): Piece[] {
  const flat: Array<{ p: Extract<Piece, { kind: 'text' }> }> = [];
  const walk = (list: Piece[]) => list.forEach((p) => { if (p.kind === 'text') flat.push({ p }); else if (p.kind === 'link') walk(p.pieces); });
  walk(pieces);
  let prevSpace = true; // the paragraph's start counts as a space
  for (const { p } of flat) {
    if (prevSpace) p.text = p.text.replace(/^ /, '');
    if (p.text) prevSpace = p.text.endsWith(' ');
  }
  for (let i = flat.length - 1; i >= 0; i--) {
    flat[i].p.text = flat[i].p.text.replace(/ $/, '');
    if (flat[i].p.text) break;
  }
  const drop = (list: Piece[]): Piece[] => list
    .map((p) => (p.kind === 'link' ? { ...p, pieces: drop(p.pieces) } : p))
    .filter((p) => !(p.kind === 'text' && !p.text) && !(p.kind === 'link' && !p.pieces.length));
  return drop(pieces);
}

// ---- The document -----------------------------------------------------------

function headerFor(opts: DocxExportOptions, look: Look, textWidth: number): Header | undefined {
  if (!opts.includeHeader) return undefined;
  const title = opts.title;
  if (opts.style === 'article') {
    return new Header({
      children: [new Paragraph({
        children: [
          new TextRun({ text: title, italics: true, smallCaps: true, size: half(9), characterSpacing: 6 }),
          new TextRun({ text: `\t${opts.projectName || ''}`, italics: true, size: half(9) }),
        ],
        tabStops: [{ type: TabStopType.RIGHT, position: textWidth }],
        border: { bottom: { style: BorderStyle.SINGLE, size: 3, color: '000000', space: 2 } },
        spacing: { after: 0 },
        alignment: AlignmentType.LEFT,
      })],
    });
  }
  return new Header({ children: [new Paragraph({ children: [new TextRun({ text: title, size: half(8), color: '888888', font: look.body })], alignment: AlignmentType.RIGHT })] });
}

function footerFor(opts: DocxExportOptions, textWidth: number): Footer | undefined {
  if (!opts.includeFooter) return undefined;
  if (opts.style === 'article') {
    return new Footer({ children: [new Paragraph({ children: [new TextRun({ children: [PageNumber.CURRENT], size: half(10) })], alignment: AlignmentType.CENTER })] });
  }
  return new Footer({
    children: [new Paragraph({
      children: [
        new TextRun({ text: opts.title, size: half(8), color: '666666' }),
        new TextRun({ children: ['\t', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], size: half(8), color: '666666' }),
      ],
      tabStops: [{ type: TabStopType.RIGHT, position: textWidth }],
      alignment: AlignmentType.LEFT,
    })],
  });
}

const BULLETS = ['•', '–', '∗', '·'];
const NUMBER_FORMATS = [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN, LevelFormat.UPPER_LETTER];

/** Builds the .docx for rendered notebook HTML inside `root`. */
export async function buildNotebookDocx(root: Element, opts: DocxExportOptions): Promise<Buffer> {
  const look = { ...LOOKS[opts.style] };
  const embed = opts.style === 'article' && opts.fonts?.regular;
  // Without Computer Modern to embed, Cambria is the closest face Word ships with.
  if (opts.style === 'article' && !embed) { look.body = 'Cambria'; look.mono = 'Consolas'; }
  if (opts.style === 'article' && embed && !opts.fonts?.mono) look.mono = 'Consolas';
  const conv = new Converter(opts, look);
  await conv.blocksOf(root);

  const m = pdfMargins(opts.style);
  const textWidth = A4.width - cmToTwip(m.left) - cmToTwip(m.right);
  const headingStyle = (id: string, name: string, i: number) => {
    const h = look.headings[i];
    return {
      id, name, basedOn: 'Normal', next: 'Normal', quickFormat: true,
      run: { font: look.body, size: half(h.size), bold: h.bold, color: INK, italics: false },
      paragraph: { spacing: { before: Math.round(h.before * PT), after: Math.round(h.after * PT), line: 264 }, keepNext: true, keepLines: true, alignment: AlignmentType.LEFT, outlineLevel: i },
    };
  };

  const doc = new Document({
    creator: opts.authorName || 'Rune',
    title: opts.title,
    description: opts.projectName ? `${opts.projectName}` : undefined,
    fonts: embed ? [
      { name: 'KaTeX_Main', data: opts.fonts!.regular, bold: opts.fonts!.bold, italic: opts.fonts!.italic, boldItalic: opts.fonts!.boldItalic, characterSet: CharacterSet.ANSI },
      ...(opts.fonts!.mono ? [{ name: 'KaTeX_Typewriter', data: opts.fonts!.mono, characterSet: CharacterSet.ANSI }] : []),
    ] : undefined,
    styles: {
      default: {
        document: {
          run: { font: look.body, size: half(look.size), color: INK },
          paragraph: { spacing: { line: Math.round(240 * look.leading), after: Math.round(look.paraAfter * PT), before: 0 }, alignment: look.justify ? AlignmentType.JUSTIFIED : AlignmentType.LEFT },
        },
        heading1: headingStyle('Heading1', 'Heading 1', 0),
        heading2: headingStyle('Heading2', 'Heading 2', 1),
        heading3: headingStyle('Heading3', 'Heading 3', 2),
        hyperlink: { run: { color: look.link.color ?? INK, underline: look.link.underline ? { color: 'BBBBBB' } : undefined } },
      },
    },
    numbering: {
      config: [
        {
          reference: 'rune-bullets',
          levels: BULLETS.map((text, level) => ({ level, format: LevelFormat.BULLET, text, alignment: AlignmentType.LEFT })),
        },
        {
          reference: 'rune-numbers',
          levels: NUMBER_FORMATS.map((format, level) => ({ level, format, text: `%${level + 1}.`, alignment: AlignmentType.LEFT })),
        },
      ],
    },
    sections: [{
      properties: {
        page: {
          size: { width: A4.width, height: A4.height },
          margin: { top: cmToTwip(m.top), right: cmToTwip(m.right), bottom: cmToTwip(m.bottom), left: cmToTwip(m.left), header: Math.round(cmToTwip(m.top) * 0.45), footer: Math.round(cmToTwip(m.bottom) * 0.45) },
        },
      },
      headers: opts.includeHeader ? { default: headerFor(opts, look, textWidth)! } : undefined,
      footers: opts.includeFooter ? { default: footerFor(opts, textWidth)! } : undefined,
      children: conv.blocks.length ? conv.blocks : [new Paragraph('')],
    }],
  });
  return Packer.toBuffer(doc);
}

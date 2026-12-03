import { extractPage, needsColorSampling, sampleColors, type PdfjsLike, type PdfPageLike } from './extract';
import { analyse, type Block, type Region } from './layout';
import { emitDocument } from './emit';
import type { Box, PageData } from './types';
import { union } from './types';
import { emptyReport, yieldToUi, type ConversionResult, type ConvertedFile, type ProgressFn } from '../project';
import { slug, withUnicodeDeclarations } from '../tex';
import type { CanvasMaker } from '../mathVerify';
import { mathKey, verifyFormulas, type MathItem } from './verify';

/**
 * PDF -> LaTeX project.
 *
 * Text keeps its structure and styles, formulas are rebuilt as LaTeX, and
 * every figure (drawings, charts, diagrams, photos) is rendered from the PDF
 * at print resolution into figures/ and placed where it was.
 */

export interface PdfDocLike {
  numPages: number;
  getPage(n: number): Promise<PdfPageLike>;
}

export interface Raster {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

export interface PdfRenderer {
  /** The whole page at `scale` (1 = 72 dpi), as RGBA pixels. */
  renderPage(page: PdfPageLike, scale: number): Promise<Raster>;
  /** One region of the page at `scale`, as PNG bytes. */
  renderRegion(page: PdfPageLike, box: Box, scale: number): Promise<Uint8Array>;
  /** A canvas to draw rebuilt formulas on, to check them against the page. Without it they are not checked. */
  canvas?: CanvasMaker;
}

export interface PdfConvertOptions {
  name: string;
  /** Resolution of figure images, in dots per inch. */
  dpi?: number;
  /** Largest image, in pixels (width x height). */
  maxPixels?: number;
  onProgress?: ProgressFn;
  /** Stop after this many pages (very long documents). */
  maxPages?: number;
}

export const PDF_LIMITS = { maxPages: 400, defaultDpi: 300, maxPixels: 48_000_000 };

export async function convertPdf(pdfjs: PdfjsLike, doc: PdfDocLike, renderer: PdfRenderer, opts: PdfConvertOptions): Promise<ConversionResult> {
  const report = emptyReport('pdf');
  const dpi = Math.max(72, Math.min(1200, opts.dpi ?? PDF_LIMITS.defaultDpi));
  const maxPixels = opts.maxPixels ?? PDF_LIMITS.maxPixels;
  const total = Math.min(doc.numPages, opts.maxPages ?? PDF_LIMITS.maxPages);
  if (doc.numPages > total) report.notes.push(`Only the first ${total} of ${doc.numPages} pages were converted.`);
  report.pages = total;

  /* read every page ---------------------------------------------------- */
  const pages: PageData[] = [];
  const pageObjs: PdfPageLike[] = [];
  const unreadable: number[] = [];
  for (let i = 1; i <= total; i++) {
    opts.onProgress?.({ stage: 'Reading page text and layout', done: i - 1, total });
    const page = await doc.getPage(i);
    pageObjs.push(page);
    let data: PageData;
    try {
      data = await extractPage(pdfjs, page, i - 1);
    } catch {
      // Unreadable text or drawing: the page goes in as an image (see below).
      const vp = page.getViewport({ scale: 1 });
      data = { index: i - 1, width: vp.width, height: vp.height, runs: [], graphics: [], links: [], textColors: [] };
      unreadable.push(i);
    }
    // Colours are read off a rendering of the page.
    if (needsColorSampling(data)) {
      try {
        const sampleScale = 2;
        const ras = await renderer.renderPage(page, sampleScale);
        sampleColors(data, ras.data, ras.width, ras.height, sampleScale);
      } catch {
        report.notes.push(`Text colours on page ${i} could not be read.`);
      }
    }
    // Links.
    for (const l of data.links) {
      for (const r of data.runs) {
        const cx = r.x + r.w / 2;
        if (cx >= l.x && cx <= l.x + l.w && r.y >= l.y && r.y - r.size * 0.5 <= l.y + l.h) r.link = l.url;
      }
    }
    pages.push(data);
    await yieldToUi();
  }
  if (pages.some((p) => Math.abs(p.width - pages[0].width) > 2 || Math.abs(p.height - pages[0].height) > 2)) {
    report.notes.push('The pages of this PDF are not all the same size; the LaTeX uses the size of the first page for all of them.');
  }
  if (unreadable.length) report.notes.push(`Page${unreadable.length > 1 ? 's' : ''} ${unreadable.join(', ')} could not be read as text and ${unreadable.length > 1 ? 'are' : 'is'} included as high-resolution image${unreadable.length > 1 ? 's' : ''}.`);
  if (!unreadable.length && !pages.some((p) => p.runs.some((r) => r.str.trim()))) {
    report.notes.push('This PDF has no text layer (it is a scan or made of pictures): each page was placed as an image. Run OCR on it first to get editable text.');
  }

  try {
    return await structured(pages, pageObjs, renderer, opts, report, dpi, maxPixels);
  } catch {
    // The last safety net: every page as a sharp image, so there is always a project.
    report.notes.push('The layout of this document could not be rebuilt as LaTeX text, so every page is included as a high-resolution image. The project still compiles and you can draw into it.');
    return imagePages(pages, pageObjs, renderer, opts, report, dpi, maxPixels);
  }
}

async function structured(pages: PageData[], pageObjs: PdfPageLike[], renderer: PdfRenderer, opts: PdfConvertOptions, report: ConversionResult['report'], dpi: number, maxPixels: number): Promise<ConversionResult> {
  /* structure ---------------------------------------------------------- */
  opts.onProgress?.({ stage: 'Finding headings, lists, tables, formulas and figures', done: 0, total: 1 });
  const layout = analyse(pages);
  const failed = (layout.failedPages ?? []).map((k) => k + 1);
  if (failed.length) report.notes.push(`The layout of page${failed.length > 1 ? 's' : ''} ${failed.join(', ')} could not be rebuilt, so ${failed.length > 1 ? 'they are' : 'it is'} included as high-resolution image${failed.length > 1 ? 's' : ''}.`);
  // Scanned pages: the whole page becomes a figure.
  pages.forEach((p, i) => {
    if (!p.runs.some((r) => r.str.trim()) && !(layout.failedPages ?? []).includes(i)) {
      // The whole page is the picture: drop any figures found on it, so it is not placed twice.
      layout.blocks = layout.blocks.filter((b) => !(b.page === i && b.t === 'figure'));
      const region: Region = { x: 0, y: 0, w: p.width, h: p.height, page: i, runs: [], hasImage: true, pxPerPt: 0 };
      layout.regions.push(region);
      layout.blocks.push({ t: 'figure', region, caption: null, y: 0, page: i, spanning: false });
    }
  });
  layout.blocks.sort((a, b) => a.page - b.page);
  try {
    joinSubfigures(layout);
  } catch {
    /* the figures stay as found */
  }

  /* figures ------------------------------------------------------------ */
  const files: ConvertedFile[] = [];
  const figurePath = new Map<Region, string>();
  const figures = layout.blocks.filter((b): b is Extract<Block, { t: 'figure' }> => b.t === 'figure');
  let n = 0;
  for (const f of figures) {
    n++;
    opts.onProgress?.({ stage: `Saving figures at ${dpi} dpi`, done: n - 1, total: figures.length });
    const r = f.region;
    let scale = dpi / 72;
    // Never below the native resolution of a photo inside the figure.
    if (r.pxPerPt > scale) scale = Math.min(r.pxPerPt, 1200 / 72);
    const px = r.w * scale * r.h * scale;
    if (px > maxPixels) scale *= Math.sqrt(maxPixels / px);
    try {
      const png = await renderer.renderRegion(pageObjs[r.page], r, scale);
      const path = `figures/figure-${String(n).padStart(2, '0')}-p${r.page + 1}.png`;
      files.push({ path, data: png });
      figurePath.set(r, path);
      if (r.hasImage) report.images++;
    } catch {
      report.notes.push(`Figure ${n} on page ${r.page + 1} could not be rendered and was left out.`);
    }
    await yieldToUi();
  }

  /* formulas: every one checked against the page ------------------------ */
  // A first pass over the layout lists the formulas exactly as they will be written.
  const items: MathItem[] = [];
  const seen = new Set<string>();
  try {
    emitDocument({
      layout,
      figurePath,
      report: structuredClone(report),
      title: opts.name,
      onMath(page, runs, rules, tex, display, confidence) {
        const key = mathKey(page, runs);
        if (!seen.has(key)) {
          seen.add(key);
          items.push({ key, page, runs, rules, tex, display, confidence });
        }
        return null;
      },
    });
  } catch {
    /* nothing listed: nothing checked */
  }
  const checked = await verifyFormulas(items, pageObjs, renderer, opts.onProgress);
  files.push(...checked.files);
  const pictured = checked.pictures.size;
  if (checked.checked) {
    report.notes.push(
      pictured
        ? `${checked.checked} formula${checked.checked > 1 ? 's were' : ' was'} checked against the PDF: ${checked.matched} match${checked.matched === 1 ? 'es' : ''} exactly as LaTeX; ${pictured === 1 ? 'the one' : `the ${pictured}`} that could not be rebuilt exactly ${pictured === 1 ? 'is' : 'are'} placed as 600 dpi picture${pictured === 1 ? '' : 's'} of the original (figures/equations), with the rebuilt LaTeX beside ${pictured === 1 ? 'it' : 'each'} as a comment.`
        : checked.checked === 1 ? 'The one formula was checked against the PDF and matches exactly as LaTeX.' : `All ${checked.checked} formulas were checked against the PDF and match exactly as LaTeX.`,
    );
  } else if (pictured) {
    report.notes.push(`${pictured} formula${pictured > 1 ? 's were' : ' was'} rebuilt with low confidence and ${pictured > 1 ? 'are' : 'is'} placed as 600 dpi picture${pictured > 1 ? 's' : ''} of the original (figures/equations), with the rebuilt LaTeX beside ${pictured > 1 ? 'each' : 'it'} as a comment.`);
  }

  opts.onProgress?.({ stage: 'Writing LaTeX', done: 0, total: 1 });
  const tex = withUnicodeDeclarations(emitDocument({ layout, figurePath, report, title: opts.name, onMath: (page, runs) => checked.pictures.get(mathKey(page, runs)) ?? null }), report.notes);
  files.unshift({ path: 'main.tex', data: tex });
  if (layout.stats.twoColumn) report.notes.push('Two-column layout recognised and kept (\\documentclass[twocolumn]).');
  return { name: slug(opts.name.replace(/\.pdf$/i, ''), 'document'), files, mainPath: 'main.tex', report };
}

/**
 * Every page as one image, on a page of the same size. Used only when the
 * layout cannot be rebuilt at all; it cannot fail on the document's content.
 */
async function imagePages(pages: PageData[], pageObjs: PdfPageLike[], renderer: PdfRenderer, opts: PdfConvertOptions, report: ConversionResult['report'], dpi: number, maxPixels: number): Promise<ConversionResult> {
  const files: ConvertedFile[] = [];
  const body: string[] = [];
  const w = pages[0]?.width ?? 595.28;
  const h = pages[0]?.height ?? 841.89;
  for (let i = 0; i < pages.length; i++) {
    opts.onProgress?.({ stage: `Saving pages at ${dpi} dpi`, done: i, total: pages.length });
    const p = pages[i];
    let scale = dpi / 72;
    const px = p.width * scale * p.height * scale;
    if (px > maxPixels) scale *= Math.sqrt(maxPixels / px);
    try {
      const png = await renderer.renderRegion(pageObjs[i], { x: 0, y: 0, w: p.width, h: p.height }, scale);
      const path = `figures/page-${String(i + 1).padStart(3, '0')}.png`;
      files.push({ path, data: png });
      body.push(`\\noindent\\includegraphics[width=\\paperwidth,height=\\paperheight,keepaspectratio]{${path}}`, '\\newpage');
      report.images++;
    } catch {
      body.push(`\\noindent\\fbox{Page ${i + 1} could not be rendered.}`, '\\newpage');
    }
    await yieldToUi();
  }
  report.figures = files.length;
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const tex = [
    `% Converted from PDF by FlowTikZ: ${opts.name.replace(/[\r\n]/g, ' ')}`,
    '\\documentclass{article}',
    `\\usepackage[paperwidth=${r2(w)}bp,paperheight=${r2(h)}bp,margin=0pt]{geometry}`,
    '\\usepackage{graphicx}',
    '\\pagestyle{empty}',
    '\\setlength{\\parindent}{0pt}',
    '',
    '\\begin{document}',
    ...body,
    '\\end{document}',
    '',
  ].join('\n');
  files.unshift({ path: 'main.tex', data: tex });
  return { name: slug(opts.name.replace(/\.pdf$/i, ''), 'document'), files, mainPath: 'main.tex', report };
}

/**
 * Pictures set side by side or in a grid with "(a) ...", "(b) ..." under
 * them are one figure with sub-figures: they are kept as one picture of the
 * whole group, labels included, so the grid looks as it did.
 */
function joinSubfigures(layout: ReturnType<typeof analyse>): void {
  const body = layout.stats.bodySize || 10;
  type Fig = Extract<Block, { t: 'figure' }>;
  const pages = [...new Set(layout.blocks.filter((b: Block) => b.t === 'figure').map((b: Block) => b.page))];
  for (const page of pages) {
    const figs = layout.blocks.filter((b): b is Fig => b.t === 'figure' && b.page === page);
    if (figs.length < 2) continue;
    const near = (a: Box, b: Box) => a.x - body < b.x + b.w && b.x - body < a.x + a.w && a.y - body * 3 < b.y + b.h && b.y - body * 3 < a.y + a.h;
    const groups: Fig[][] = [];
    for (const f of figs) {
      const hit = groups.filter((g) => g.some((q) => near(q.region, f.region)));
      const merged = [f, ...hit.flat()];
      for (const h of hit) groups.splice(groups.indexOf(h), 1);
      groups.push(merged);
    }
    for (const g of groups) {
      if (g.length < 2) continue;
      // Only a real grid: at least two pictures side by side.
      const side = g.some((a) => g.some((b) => a !== b && Math.abs(a.region.y - b.region.y) < body * 2 && Math.abs(a.region.x - b.region.x) > body * 4));
      if (!side) continue;
      let u: Box = g.reduce((acc: Box, f) => union(acc, f.region), g[0].region);
      // Sub-captions "(a) ..." under the pictures.
      const labels = layout.blocks.filter((b) => {
        if (b.page !== page || (b.t !== 'para' && b.t !== 'list')) return false;
        const lines = b.t === 'para' ? b.lines : b.items.flatMap((it) => it.lines);
        const text = `${b.t === 'list' ? b.items[0]?.label ?? '' : ''}${lines.map((l) => l.runs.map((r) => r.str).join('')).join(' ')}`.trim();
        if (!/^\(?[a-z]\)/.test(text) || text.length > 200) return false;
        return lines.every((l) => l.x >= u.x - body && l.right <= u.x + u.w + body && l.top >= u.y - body && l.bottom <= u.y + u.h + body * 3);
      });
      for (const b of labels) {
        const lines = b.t === 'para' ? b.lines : b.t === 'list' ? b.items.flatMap((it) => it.lines) : [];
        for (const l of lines) u = union(u, { x: l.x, y: l.top, w: l.right - l.x, h: l.bottom - l.top });
      }
      const pad = 2;
      const region: Region = { x: u.x - pad, y: u.y - pad, w: u.w + 2 * pad, h: u.h + 2 * pad, page, runs: g.flatMap((f) => f.region.runs), hasImage: g.some((f) => f.region.hasImage), pxPerPt: Math.max(...g.map((f) => f.region.pxPerPt)) };
      const caption = g.find((f) => f.caption)?.caption ?? null;
      const joined: Fig = { t: 'figure', region, caption, y: region.y, page, spanning: g.some((f) => f.spanning) };
      const first = Math.min(...g.map((f) => layout.blocks.indexOf(f)));
      layout.blocks[first] = joined;
      layout.blocks = layout.blocks.filter((b) => !g.includes(b as Fig) && !labels.includes(b));
      layout.regions.push(region);
    }
  }
}

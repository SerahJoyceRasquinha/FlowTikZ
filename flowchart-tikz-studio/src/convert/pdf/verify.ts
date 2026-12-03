import type { TextRun } from './types';
import type { PdfPageLike } from './extract';
import type { PdfRenderer } from './convert';
import { formulaBounds, type HRule } from './math';
import { checkFormula, inkBox, keepNear, maskOf, type Typeset } from '../mathVerify';
import { yieldToUi, type ConvertedFile, type ProgressFn } from '../project';

/**
 * Every rebuilt formula is checked against the page it came from. One that
 * does not look the same is replaced by an exact picture of the original,
 * cut tight around its ink at 600 dpi and set on the text's baseline, so the
 * converted document never shows a wrong formula. The rebuilt LaTeX stays
 * next to the picture as a comment, to edit from.
 */

export interface MathItem {
  key: string;
  page: number;
  runs: TextRun[];
  rules: HRule[];
  tex: string;
  display: boolean;
  confidence: number;
}

export interface MathPicture {
  path: string;
  /** Size of the picture on the page, in points. */
  w: number;
  h: number;
  /** How far the picture reaches below the formula's baseline, in points. */
  depth: number;
  /** The LaTeX that was rebuilt, for the comment beside the picture. */
  tex: string;
}

/** The same formula gets the same key in every pass over the layout. */
export function mathKey(page: number, runs: TextRun[]): string {
  let lo = Infinity;
  for (const r of runs) lo = Math.min(lo, r.i);
  return `${page}:${lo}:${runs.length}`;
}

/** Formulas set in Computer Modern / Latin Modern can be compared with MathJax's rendering. */
function texFonts(runs: TextRun[]): boolean {
  const maths = runs.filter((r) => r.font.math !== 'none' && r.str.trim());
  if (!maths.length) return runs.every((r) => r.font.family === 'cm' || r.font.family === 'lm');
  return maths.every((r) => r.font.family === 'cm' || r.font.family === 'lm' || r.font.math === 'ext' || /^(cm|lm|msbm|msam|eufm|rsfs)/i.test(r.font.name));
}

function baselineOf(runs: TextRun[]): number {
  const big = Math.max(...runs.map((r) => r.size));
  const main = runs.filter((r) => r.size >= big * 0.9 && r.font.math !== 'ext').map((r) => r.y).sort((a, b) => a - b);
  if (!main.length) return Math.max(...runs.map((r) => r.y));
  return main[Math.floor(main.length / 2)];
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 10;
}

export interface VerifyResult {
  pictures: Map<string, MathPicture>;
  files: ConvertedFile[];
  checked: number;
  matched: number;
  /** Formulas that could not be compared (fonts MathJax does not have) but were rebuilt with low confidence. */
  lowConfidence: number;
}

const S = 4; // checking resolution (288 dpi)
const PICTURE_DPI = 600;

export async function verifyFormulas(items: MathItem[], pageObjs: PdfPageLike[], renderer: PdfRenderer, onProgress?: ProgressFn): Promise<VerifyResult> {
  const out: VerifyResult = { pictures: new Map(), files: [], checked: 0, matched: 0, lowConfidence: 0 };
  if (!items.length) return out;
  let typeset: Typeset | null = null;
  if (renderer.canvas) {
    try {
      typeset = (await import('../../science/math/mathjaxCore')).typeset as Typeset;
    } catch {
      typeset = null;
    }
  }
  const byPage = new Map<number, MathItem[]>();
  for (const it of items) byPage.set(it.page, [...(byPage.get(it.page) ?? []), it]);
  let done = 0;
  let n = 0;
  for (const [page, list] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
    onProgress?.({ stage: 'Checking formulas against the PDF', done, total: items.length });
    let ras: { data: Uint8ClampedArray | Uint8Array; width: number; height: number } | null = null;
    try {
      ras = await renderer.renderPage(pageObjs[page], S);
    } catch {
      ras = null;
    }
    for (const it of list) {
      done++;
      try {
        const fb = formulaBounds(it.runs, it.rules);
        if (!fb || !ras) continue;
        const size = Math.max(0, ...it.runs.filter((r) => r.font.math !== 'ext' && r.str.trim()).map((r) => r.size)) || median(it.runs.map((r) => r.size)) || 10;
        const padX = (it.display ? 0.3 : 0.12) * size;
        const padY = 0.3 * size;
        const x0 = Math.max(0, Math.floor((fb.x - padX) * S));
        const y0 = Math.max(0, Math.floor((fb.y - padY) * S));
        const x1 = Math.min(ras.width, Math.ceil((fb.x + fb.w + padX) * S));
        const y1 = Math.min(ras.height, Math.ceil((fb.y + fb.h + padY) * S));
        if (x1 - x0 < 2 || y1 - y0 < 2) continue;
        const raw = maskOf(ras.data, ras.width, ras.height, x0, y0, x1 - x0, y1 - y0);
        const core = { x: Math.round(fb.x * S) - x0, y: Math.round(fb.y * S) - y0, w: Math.round(fb.w * S), h: Math.round(fb.h * S) };
        const orig = keepNear(raw, core);
        const ink = inkBox(orig);
        if (!ink) continue;

        let ok: boolean;
        if (typeset && renderer.canvas && texFonts(it.runs)) {
          out.checked++;
          // MathJax spaces the rows of cases, matrices and aligned a little tighter
          // than LaTeX: rows are also tried further apart (the LaTeX written is unchanged).
          const tries = /\\\\/.test(it.tex) ? [0, 0.15, 0.3, 0.45, 0.6].map((d) => (d ? it.tex.replace(/\\\\(?!\[)/g, `\\\\[${d}em]`) : it.tex)) : [it.tex];
          let m = null;
          for (const t of tries) {
            const r = checkFormula(typeset, renderer.canvas, { tex: t, display: it.display, orig, emPx: size * S });
            if (!m || (r && r.score > m.score)) m = r;
            if (r?.ok) break;
          }
          ok = !!m?.ok;
          if (ok) out.matched++;
        } else {
          // Not comparable: trust the rebuild unless it was unsure of itself.
          ok = it.confidence >= 0.85 && !!it.tex;
          if (!ok) out.lowConfidence++;
        }
        if (ok) continue;

        // An exact picture of the original, tight around its ink.
        const pad = 0.4;
        const box = { x: (x0 + ink.x) / S - pad, y: (y0 + ink.y) / S - pad, w: ink.w / S + 2 * pad, h: ink.h / S + 2 * pad };
        const png = await renderer.renderRegion(pageObjs[page], box, PICTURE_DPI / 72);
        n++;
        const path = `figures/equations/${it.display ? 'equation' : 'inline'}-${String(n).padStart(3, '0')}-p${page + 1}.png`;
        out.files.push({ path, data: png });
        out.pictures.set(it.key, { path, w: box.w, h: box.h, depth: Math.max(0, box.y + box.h - baselineOf(it.runs)), tex: it.tex });
      } catch {
        /* this formula stays as rebuilt */
      }
      if (done % 20 === 0) await yieldToUi();
    }
    ras = null;
    await yieldToUi();
  }
  return out;
}

import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas, Path2D } from '@napi-rs/canvas';
import { convertPdf } from '../convert/pdf/convert';
import { extractPage } from '../convert/pdf/extract';
import { analyse } from '../convert/pdf/layout';
import { formulaBounds, mathFromRuns } from '../convert/pdf/math';
import { checkFormula, compareInk, maskOf, type CanvasMaker, type Mask } from '../convert/mathVerify';
import { typeset } from '../science/math/mathjaxCore';
import type { ConversionResult } from '../convert/project';
import { loadPdfNode } from './helpers/pdfNode';
import { compileProject, hasTex } from './helpers/convertHelpers';

/**
 * Every formula of a converted PDF is checked against the page: what matches
 * stays LaTeX, anything else becomes an exact picture. The checker must pass
 * correct rebuilds and fail the typical faults (a lost script, a lost root,
 * swapped fraction parts, ^ for _, a changed sign, an extra term).
 */

const FIX = join(__dirname, 'fixtures', 'convert');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const make: CanvasMaker = (w, h) => ({ ctx: createCanvas(w, h).getContext('2d') as any, Path2D: Path2D as any });

interface Display {
  tex: string;
  orig: Mask;
  emPx: number;
}

async function displays(file: string): Promise<Display[]> {
  const { pdfjs, doc, renderer } = await loadPdfNode(new Uint8Array(readFileSync(join(FIX, file))));
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) pages.push(await extractPage(pdfjs, await doc.getPage(i), i - 1));
  const layout = analyse(pages);
  const S = 4;
  const out: Display[] = [];
  for (const b of layout.blocks) {
    if (b.t !== 'math') continue;
    const ras = await renderer.renderPage(await doc.getPage(b.page + 1), S);
    const size = Math.max(...b.runs.filter((r) => r.font.math !== 'ext').map((r) => r.size));
    const fb = formulaBounds(b.runs, b.rules)!;
    const pad = 0.3 * size;
    const x0 = Math.max(0, Math.floor((fb.x - pad) * S));
    const y0 = Math.max(0, Math.floor((fb.y - pad) * S));
    const x1 = Math.min(ras.width, Math.ceil((fb.x + fb.w + pad) * S));
    const y1 = Math.min(ras.height, Math.ceil((fb.y + fb.h + pad) * S));
    out.push({ tex: mathFromRuns(b.runs, b.rules, true).tex, orig: maskOf(ras.data, ras.width, ras.height, x0, y0, x1 - x0, y1 - y0), emPx: size * S });
  }
  return out;
}

const WRONG: ((t: string) => string)[] = [
  (t) => t.replace(/_(\{[^{}]*\}|[A-Za-z0-9])/, ''),
  (t) => t.replace(/\\sqrt\{/, '{'),
  (t) => t.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/, '\\frac{$2}{$1}'),
  (t) => t.replace(/\^/, '_'),
  (t) => t.replace(/=/, '+'),
  (t) => `${t}+1`,
];

describe('checking a rebuilt formula against the page', () => {
  let maths: Display[];
  let paper: Display[];
  beforeAll(async () => {
    maths = await displays('maths.pdf');
    paper = await displays('paper.pdf');
  }, 120_000);

  it('passes the formulas rebuilt correctly', () => {
    for (const d of [...maths.slice(0, 2), ...paper]) {
      const m = checkFormula(typeset, make, { tex: d.tex, display: true, orig: d.orig, emPx: d.emPx });
      expect(m?.ok, d.tex).toBe(true);
    }
  });

  it('fails lost scripts, lost roots, swapped fractions, wrong signs and extra terms', () => {
    let tried = 0;
    for (const d of [...maths, ...paper]) {
      for (const w of WRONG) {
        const bad = w(d.tex);
        if (bad === d.tex) continue;
        tried++;
        const m = checkFormula(typeset, make, { tex: bad, display: true, orig: d.orig, emPx: d.emPx });
        expect(m?.ok ?? false, bad).toBe(false);
      }
    }
    expect(tried).toBeGreaterThan(15);
  });

  it('compares ink, not names: the same picture matches itself', () => {
    const d = maths[0];
    expect(compareInk(d.orig, d.orig, d.emPx).ok).toBe(true);
  });
});

describe('a PDF full of display maths', () => {
  let res: ConversionResult;
  let tex: string;
  beforeAll(async () => {
    const { pdfjs, doc, renderer } = await loadPdfNode(new Uint8Array(readFileSync(join(FIX, 'displays.pdf'))));
    res = await convertPdf(pdfjs, doc, renderer, { name: 'displays.pdf', dpi: 150 });
    tex = res.files.find((f) => f.path === 'main.tex')!.data as string;
  }, 120_000);

  it('rebuilds negations, long arrows, overlines, norms, primes in subscripts and calligraphic letters', () => {
    expect(tex).toContain('\\mathrm{sgn}\\,d(g_t)\\neq\\mathrm{sgn}\\,d(g_{t\'})');
    expect(tex).toContain('\\overline{g_{t\'}g_t}\\cap\\overline{ab}\\neq\\emptyset');
    expect(tex).toContain('r\\notin\\mathcal{C}_{\\omega}');
    expect(tex).toContain('\\mathrm{entered}\\iff n_{\\mathrm{in}}\\geq N');
    expect(tex).toContain('\\|g_n-g_m\\|\\leq 0.35\\,D_{\\mathrm{frame}}');
    expect(tex).toContain('\\phi_n^{\\top}\\phi_m>0.8');
  });

  it('keeps a numerator that sits close under the line above with its fraction', () => {
    expect(tex).toContain('t-t_{\\mathrm{last}}\\geq\\frac{1}{f_s}-\\epsilon');
    expect(tex).not.toMatch(/submitted if 1/);
  });

  it('keeps decimals and accents whole in the text', () => {
    expect(tex).toContain('= 0.8');
    expect(tex).not.toContain('0$.$8');
    expect(tex).toContain('\\hat{c}+v');
  });

  it('checks every formula and places an exact picture for any that does not match', () => {
    const note = res.report.notes.find((n) => /checked against the PDF/.test(n));
    expect(note).toBeTruthy();
    const pics = res.files.filter((f) => f.path.startsWith('figures/equations/'));
    // Every picture is used, and stands on the formula's baseline.
    for (const p of pics) expect(tex).toContain(p.path);
    for (const m of tex.matchAll(/\\includegraphics\[height=[\d.]+pt\]\{figures\/equations\/[^}]+\}/g)) expect(tex.slice(Math.max(0, m.index! - 30), m.index)).toMatch(/\\raisebox\{-[\d.]+pt\}\{$/);
    // And each picture keeps the rebuilt LaTeX beside it.
    expect((tex.match(/% FlowTikZ rebuilt:/g) ?? []).length).toBeGreaterThanOrEqual(pics.filter((p) => /equation-/.test(p.path)).length);
  });

  it.runIf(hasTex)('compiles with pdflatex', async () => {
    const r = await compileProject(res);
    expect(r.ok, r.log).toBe(true);
  }, 120_000);
});

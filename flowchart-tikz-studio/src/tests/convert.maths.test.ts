import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convertPdf } from '../convert/pdf/convert';
import type { ConversionResult } from '../convert/project';
import { unicodeDeclarations, withUnicodeDeclarations } from '../convert/tex';
import { loadPdfNode } from './helpers/pdfNode';
import { compileProject, hasTex } from './helpers/convertHelpers';

/**
 * Formulas rebuilt from a pdfLaTeX document (scripts/convert-fixtures/maths.tex):
 * radicals over sums, an inline \frac inside a sentence, a 2x2 matrix and
 * column vectors, the CM upright Delta, and a PGFPlots chart whose tick labels
 * belong to the figure.
 */

const FIX = join(__dirname, 'fixtures', 'convert');
let res: ConversionResult;
let tex: string;

beforeAll(async () => {
  const { pdfjs, doc, renderer } = await loadPdfNode(new Uint8Array(readFileSync(join(FIX, 'maths.pdf'))));
  res = await convertPdf(pdfjs, doc, renderer, { name: 'maths.pdf', dpi: 150 });
  tex = res.files.find((f) => f.path === 'main.tex')!.data as string;
}, 120_000);

describe('formulas from a PDF', () => {
  it('takes the whole radicand under each square root', () => {
    expect(tex).toContain('\\frac{\\sqrt{1+ZT}-1}{\\sqrt{1+ZT}+\\frac{T_c}{T_h}}');
  });

  it('keeps an inline fraction inside its sentence', () => {
    expect(tex).toMatch(/figure of merit\} is \$ZT=\\frac\{S\^2\\sigma T\}\{\\kappa\}\$\./);
    expect(tex).not.toMatch(/\\\[\s*\\kappa\s*\\\]/);
  });

  it('rebuilds matrices and column vectors', () => {
    expect(tex).toContain('\\begin{bmatrix}G_{11} & -G_{12} \\\\ -G_{21} & G_{22}\\end{bmatrix}');
    expect(tex).toContain('\\begin{bmatrix}T_h \\\\ T_c\\end{bmatrix}');
    expect(tex).toContain('\\begin{bmatrix}Q_{gpu} \\\\ 0\\end{bmatrix}');
  });

  it('writes the upright Delta as maths, joined with the letter after it', () => {
    expect(tex).toContain('temperature difference $\\Delta T$ into');
    expect(tex).not.toMatch(/\u2206/);
  });

  it('keeps a chart\u2019s tick labels in the figure and finds its caption', () => {
    expect(tex).toContain('\\caption{Measured output power against temperature difference.}');
    expect(tex).not.toMatch(/^\s*(300|200|100)\s*$/m);
    expect(res.files.filter((f) => f.path.startsWith('figures/')).length).toBeGreaterThanOrEqual(3);
  });

  it.skipIf(!hasTex)('compiles with pdflatex', async () => {
    const out = await compileProject(res);
    expect(out.ok, out.log.slice(-1500)).toBe(true);
    expect(out.pages).toBe(2);
  });
});

describe('characters pdfLaTeX cannot print', () => {
  it('declares them so the document always compiles', () => {
    const { lines, unknown } = unicodeDeclarations('a \u2206 b \u03b1 \u0a85');
    expect(lines).toContain('\\DeclareUnicodeCharacter{2206}{\\ensuremath{\\Delta}}');
    expect(lines).toContain('\\DeclareUnicodeCharacter{03B1}{\\ensuremath{\\alpha}}');
    expect(unknown).toEqual(['U+0A85']);
    const notes: string[] = [];
    const doc = withUnicodeDeclarations('\\usepackage[utf8]{inputenc}\nx \u0a85\n', notes);
    expect(doc.split('\n')[1]).toMatch(/^\\DeclareUnicodeCharacter\{0A85\}/);
    expect(notes[0]).toMatch(/U\+0A85/);
  });
});

import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convertPdf } from '../convert/pdf/convert';
import type { ConversionResult } from '../convert/project';
import { safeMath } from '../convert/tex';
import { friendlyConvertError } from '../state/projectStore';
import { loadPdfNode } from './helpers/pdfNode';
import { compileProject, hasTex } from './helpers/convertHelpers';

/**
 * Conversion never fails on a readable file, and what it writes compiles:
 * - spans.pdf: several \multicolumn cells in one row stopped v1.4 with
 *   "Cannot read properties of undefined (reading 'runs')";
 * - resume.pdf: a one-column CV (blue \titleformat headings with rules,
 *   dates flush right, tight lists) must come back as 2 A4 pages;
 * - a page whose text cannot be read is kept as an image, the rest as text;
 * - every formula passes through safeMath, so no double scripts or
 *   unbalanced braces reach pdflatex.
 */

const FIX = join(__dirname, 'fixtures', 'convert');
const tex = (r: ConversionResult) => r.files.find((f) => f.path === 'main.tex')!.data as string;

async function run(file: string, wrapDoc?: (d: any) => any): Promise<ConversionResult> {
  const { pdfjs, doc, renderer } = await loadPdfNode(new Uint8Array(readFileSync(join(FIX, file))));
  return convertPdf(pdfjs, wrapDoc ? wrapDoc(doc) : doc, renderer, { name: file, dpi: 150 });
}

describe('spanning table cells', () => {
  let res: ConversionResult;
  beforeAll(async () => {
    res = await run('spans.pdf');
  }, 120_000);

  it('converts instead of stopping', () => {
    expect(res.report.tables).toBe(1);
    expect(tex(res)).toContain('After the table the text continues.');
    expect(tex(res)).toMatch(/\\multicolumn\{2\}/);
    expect(tex(res)).toMatch(/\\multicolumn\{3\}/);
  });

  it.skipIf(!hasTex)('compiles without a single error', async () => {
    const out = await compileProject(res);
    expect(out.ok, out.log.slice(-1500)).toBe(true);
    expect(out.log).not.toMatch(/^! /m);
  });
});

describe('a LaTeX CV', () => {
  let res: ConversionResult;
  let t: string;
  beforeAll(async () => {
    res = await run('resume.pdf');
    t = tex(res);
  }, 120_000);

  it('keeps the page in big points, as the PDF measures it', () => {
    expect(t).toMatch(/paperwidth=595\.28bp,paperheight=841\.89bp/);
  });

  it('restyles the headings as the original: small, bold, blue, ruled', () => {
    expect(t).toMatch(/\\titleformat\{\\section\}\{\\small\\bfseries\\color\[HTML\]\{1E3C78\}\}/);
    expect(t).toMatch(/\\titlerule\[0\.8pt\]/);
    expect(t).not.toMatch(/\\noindent\\rule\{\\linewidth\}/);
  });

  it('pushes dates and places to the right margin', () => {
    expect(t).toContain('\\textbf{RV College of Engineering} \\hfill {\\small \\textit{Nov 2025 -- Present}}');
  });

  it('measures the line distance on continuation lines, not between list items', () => {
    expect(t).toMatch(/\\setlist\{itemsep=1pt,/);
    // Space after a list goes in only before the next entry, never before a heading.
    expect(t).not.toMatch(/after=\\vspace/);
    expect(t).not.toMatch(/\\vspace\{[\d.]+pt\}\s*\n\s*\n?\\section/);
  });

  it('shows links without boxes', () => {
    expect(t).toContain('\\usepackage[hidelinks]{hyperref}');
  });

  it.skipIf(!hasTex)('compiles to the same two A4 pages', async () => {
    const out = await compileProject(res);
    expect(out.ok, out.log.slice(-1500)).toBe(true);
    expect(out.pages).toBe(2);
  });
});

describe('a page that cannot be read', () => {
  it('is kept as an image while the other pages stay text', async () => {
    const res = await run('maths.pdf', (doc) => ({
      ...doc,
      numPages: doc.numPages,
      getPage: async (i: number) => {
        const page = await doc.getPage(i);
        if (i !== 2) return page;
        return new Proxy(page, {
          get(target, prop) {
            if (prop === 'getTextContent') return () => Promise.reject(new TypeError("Cannot read properties of undefined (reading 'runs')"));
            const v = Reflect.get(target, prop);
            return typeof v === 'function' ? v.bind(target) : v;
          },
        });
      },
    }));
    const t = tex(res);
    expect(t).toContain('Thermoelectric Harvesting');
    expect(res.report.notes.join(' ')).toMatch(/Page 2 could not be read as text/);
    expect(res.files.some((f) => /figures\/.*-p2\.png$/.test(f.path))).toBe(true);
  }, 120_000);
});

describe('formulas always compile', () => {
  it.each([
    ['x^a^b', 'x^a{}^b'],
    ['x_i_j', 'x_i{}_j'],
    ['x^', 'x^{}'],
    ['\\frac{a}{b', '\\frac{a}{b}'],
    ['a}b', 'ab'],
    ['\\left( x', '\\left( x\\right.'],
    ['x \\right)', 'x )'],
    ['a & b', 'a \\& b'],
    ['\\begin{bmatrix}a & b \\\\ c & d\\end{bmatrix}', '\\begin{bmatrix}a & b \\\\ c & d\\end{bmatrix}'],
    ['x^\\frac{1}{2}^3', 'x^{\\frac{1}{2}}{}^3'],
    ['e^{i\\pi}+1=0', 'e^{i\\pi}+1=0'],
    ['\\frac{\\sqrt{1+ZT}-1}{\\sqrt{1+ZT}+\\frac{T_c}{T_h}}', '\\frac{\\sqrt{1+ZT}-1}{\\sqrt{1+ZT}+\\frac{T_c}{T_h}}'],
  ])('%s', (input, want) => {
    expect(safeMath(input)).toBe(want);
  });
});

describe('the message when a file cannot be opened', () => {
  it('never shows a raw programming error on its own', () => {
    const m = friendlyConvertError(new TypeError("Cannot read properties of undefined (reading 'runs')"), 'pdf');
    expect(m).toMatch(/^This PDF could not be opened for conversion\./);
  });
  it('explains passwords and damaged files', () => {
    expect(friendlyConvertError({ name: 'PasswordException', message: 'No password given' }, 'pdf')).toMatch(/protected with a password/);
    expect(friendlyConvertError({ name: 'InvalidPDFException', message: 'Invalid PDF structure.' }, 'pdf')).toMatch(/damaged or is not really a PDF/);
  });
});

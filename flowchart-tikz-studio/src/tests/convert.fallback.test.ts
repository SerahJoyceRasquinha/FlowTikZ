import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Blob as NodeBlob } from 'node:buffer';
import { convertPdf } from '../convert/pdf/convert';
import { convertDocx } from '../convert/docx/convert';
import { loadPdfNode } from './helpers/pdfNode';
import { compileProject, hasTex } from './helpers/convertHelpers';

/**
 * The last safety nets, forced: when the layout of a whole PDF cannot be
 * analysed, every page comes back as an image; when a Word document's
 * styles cannot be read, its words come back as plain paragraphs. Either
 * way there is a project, and it compiles.
 */

const fail = vi.hoisted(() => ({ layout: false, styles: false }));

vi.mock('../convert/pdf/layout', async (orig) => {
  const real = await orig<typeof import('../convert/pdf/layout')>();
  return { ...real, analyse: (...a: Parameters<typeof real.analyse>) => (fail.layout ? (() => { throw new TypeError("Cannot read properties of undefined (reading 'runs')"); })() : real.analyse(...a)) };
});
vi.mock('../convert/docx/styles', async (orig) => {
  const real = await orig<typeof import('../convert/docx/styles')>();
  class Styles extends real.Styles {
    static async read(...a: Parameters<typeof real.Styles.read>) {
      if (fail.styles) throw new TypeError("Cannot read properties of undefined (reading 'rPr')");
      return real.Styles.read(...a);
    }
  }
  return { ...real, Styles };
});

const FIX = join(__dirname, 'fixtures', 'convert');

describe('when nothing can be rebuilt', () => {
  it('a PDF comes back with every page as an image', async () => {
    fail.layout = true;
    try {
      const { pdfjs, doc, renderer } = await loadPdfNode(new Uint8Array(readFileSync(join(FIX, 'spans.pdf'))));
      const res = await convertPdf(pdfjs, doc, renderer, { name: 'spans.pdf', dpi: 100 });
      const tex = res.files.find((f) => f.path === 'main.tex')!.data as string;
      expect(tex).toMatch(/\\includegraphics\[width=\\paperwidth,height=\\paperheight,keepaspectratio\]\{figures\/page-001\.png\}/);
      expect(res.files.filter((f) => /^figures\/page-\d+\.png$/.test(f.path))).toHaveLength(1);
      expect(res.report.notes.join(' ')).toMatch(/every page is included as a high-resolution image/);
      if (hasTex) {
        const out = await compileProject(res);
        expect(out.ok, out.log.slice(-1200)).toBe(true);
        expect(out.pages).toBe(1);
      }
    } finally {
      fail.layout = false;
    }
  }, 120_000);

  it('a Word document comes back with its words', async () => {
    fail.styles = true;
    try {
      const res = await convertDocx(new NodeBlob([readFileSync(join(FIX, 'report.docx'))]) as unknown as Blob, { name: 'report.docx' });
      const tex = res.files.find((f) => f.path === 'main.tex')!.data as string;
      expect(tex).toContain('\\begin{document}');
      expect(tex).toMatch(/Edge Scheduling Report/);
      expect(res.report.notes.join(' ')).toMatch(/kept as plain paragraphs/);
      if (hasTex) {
        const out = await compileProject(res);
        expect(out.ok, out.log.slice(-1200)).toBe(true);
      }
    } finally {
      fail.styles = false;
    }
  }, 60_000);

  it('a file that is not a Word document still gets a plain answer', async () => {
    await expect(convertDocx(new NodeBlob(['not a zip']) as unknown as Blob, { name: 'x.docx' })).rejects.toThrow(/not a Word document/);
  });
});

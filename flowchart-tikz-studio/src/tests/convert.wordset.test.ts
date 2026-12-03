import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { convertDocx } from '../convert/docx/convert';
import { openDocx } from '../convert/docx/ooxml';
import { descendants } from '../convert/docx/ooxml';
import type { ConversionResult } from '../convert/project';
import { compileProject, hasTex } from './helpers/convertHelpers';

/**
 * Word documents of different kinds, made by different programs
 * (scripts/convert-fixtures/word-set.py, LibreOffice): a CV with right-aligned
 * dates and ruled headings, a styled report with lists, a shaded grid table
 * and a header and footer, a two-column newsletter, a letter with a
 * right-aligned address block, a page built from text boxes (LibreOffice's
 * PDF import) and a page converted from HTML. Each one must keep all of its
 * words and compile; each also keeps what makes it look like itself.
 */

const DIR = join(__dirname, 'fixtures', 'convert', 'word');
const files = readdirSync(DIR).filter((f) => f.endsWith('.docx')).sort();
const cache = new Map<string, Promise<ConversionResult>>();
const convert = (f: string) => {
  if (!cache.has(f)) cache.set(f, convertDocx(new Blob([readFileSync(join(DIR, f))]), { name: f }));
  return cache.get(f)!;
};
const texOf = (r: ConversionResult) => r.files.find((f) => f.path === 'main.tex')!.data as string;

/** The words of the document, read straight from its XML (text boxes once, not their old-format copies). */
async function wordsOf(f: string): Promise<string[]> {
  const pkg = await openDocx(new Blob([readFileSync(join(DIR, f))]), f);
  const xml = (await pkg.readXml('word/document.xml'))!;
  const fallbacks = new Set(descendants(xml, 'fallback').flatMap((fb) => descendants(fb, 't')));
  const text = descendants(xml, 't')
    .filter((t) => !fallbacks.has(t))
    .map((t) => t.children.map((c) => (c.type === 'text' ? c.value : '')).join(''))
    .join(' ');
  return text.match(/[A-Za-z]{4,}/g) ?? [];
}

describe('Word documents of every kind', () => {
  it.each(files)('%s keeps every word', async (f) => {
    const tex = texOf(await convert(f));
    const plain = tex.replace(/\\[a-zA-Z]+\*?/g, ' ').replace(/[{}$\\]/g, '');
    // "Table 1:" and "Figure 2." become \caption, which LaTeX numbers itself.
    const missing = [...new Set(await wordsOf(f))].filter((w) => !plain.includes(w) && !(/^(Table|Figure)$/.test(w) && tex.includes('\\caption{')));
    expect(missing).toEqual([]);
  });

  it.runIf(hasTex).each(files)('%s compiles with pdflatex', async (f) => {
    const r = await compileProject(await convert(f));
    expect(r.ok, r.log).toBe(true);
  }, 120_000);

  it('a CV: dates pushed to the right margin by a right tab stop, a rule under each heading', async () => {
    const tex = texOf(await convert('w1_resume.docx'));
    expect(tex).toMatch(/M\.C\.A\., R\.V\. College of Engineering\}?\\hfill\{\}/);
    expect(tex).toMatch(/EDUCATION[^\n]*\n\n\\nointerlineskip\\vspace\{1pt\}\\noindent\{\\color\[HTML\]\{1F4E79\}\\rule\{\\linewidth\}/);
  });

  it('a letter: the address lines right-aligned with no space between them', async () => {
    const tex = texOf(await convert('w4_letter.docx'));
    expect(tex).toContain('{\\raggedleft Mysuru Road\\par}');
    expect(tex).not.toContain('\\begin{flushright}');
    expect(tex).toMatch(/\\vspace\{-[\d.]+pt\}\n\{\\raggedleft Mysuru Road\\par\}/);
  });

  it('a newsletter in two columns', async () => {
    expect(texOf(await convert('w3_twocol.docx'))).toMatch(/\\documentclass\[[^\]]*twocolumn/);
  });

  it('a page made of text boxes: each box where it was, as text', async () => {
    const res = await convert('w5_textboxes.docx');
    const tex = texOf(res);
    expect(tex).toContain('\\begin{picture}(0,0)');
    expect(tex).toMatch(/\\put\([\d.]+,-[\d.]+\)\{\\makebox\[0pt\]\[l\]\{\\textcolor\[HTML\]\{1E3C78\}\{\{\\Large \\textbf\{SERAH JOYCE RASQUINHA\}\}\}\}\}/);
    expect(tex).toContain('\\usepackage{lmodern}');
    // The old-format copy of each box is not written a second time.
    expect(tex.match(/SERAH JOYCE RASQUINHA/g)).toHaveLength(1);
    expect(res.report.notes.join(' ')).toMatch(/text boxes placed by position/);
  });
});

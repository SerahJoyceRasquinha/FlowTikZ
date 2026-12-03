import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convertDocx } from '../convert/docx/convert';
import type { ConversionResult } from '../convert/project';
import { compileProject, hasTex } from './helpers/convertHelpers';

/**
 * A Word document laid out the way PDF-to-Word converters write them (built
 * by scripts/convert-fixtures/flat-docx.py): no styles, a line break at the
 * end of every line, an empty paragraph opening every page, an equation as
 * a floating picture with its number typed beside it, a table with no cell
 * margins and rows of fixed height, small print at an exact line height.
 * The LaTeX keeps Word's pages and the look of each part.
 */

let res: ConversionResult;
let tex: string;
beforeAll(async () => {
  res = await convertDocx(new Blob([readFileSync(join(__dirname, 'fixtures', 'convert', 'flat.docx'))]), { name: 'flat.docx' });
  tex = res.files.find((f) => f.path === 'main.tex')!.data as string;
});

describe('a Word document laid out page by page', () => {
  it('joins the lines back into paragraphs, dropping only the hyphens the line ends added', () => {
    expect(tex).toContain('The appearance of a person');
    expect(tex).toContain('the identity-level counts');
    expect(tex).not.toContain('\\newline');
  });

  it("keeps Word's pages: a new page where Word started one, the page end inside a paragraph Word continued", () => {
    const body = tex.slice(tex.indexOf('\\begin{document}'));
    expect(body).toContain('\\newpage');
    expect(body).toMatch(/in practice for the \\vadjust\{\\penalty-10000\}team that runs the site/);
  });

  it('keeps the space a tall empty line held open at the top of the page', () => {
    expect(tex).toContain('\\vspace*{39.25pt}');
  });

  it('puts a floating equation picture back across its line, with its number', () => {
    expect(tex).toMatch(/\\noindent\\makebox\[0pt\]\[l\]\{\\hspace\*\{68\.45pt\}\\raisebox\{-?[\d.]+pt\}\[[\d.]+pt\]\[[\d.]+pt\]\{\\includegraphics\[height=28\.32pt\]\{figures\/eq01\.png\}\}\}\\hfill\(1\)\\par/);
  });

  it('takes a table caption written over several lines, and the table keeps its cell margins and row heights', () => {
    expect(tex).toContain('\\caption{Restricted-Area Incidents at 5 fps (Brackets: 95\\% Wilson Intervals)}');
    expect(tex).toContain('\\setlength{\\tabcolsep}{1.5pt}');
    expect(tex).toMatch(/\\minrow\{44pt\}\{/);
    expect(tex).toContain('\\newcommand{\\minrow}');
  });

  it('keeps small print at its exact line height', () => {
    expect(tex).toMatch(/\{\\fontsize\{7\}\{8\}\\selectfont \\noindent MCA Student/);
  });

  it('sets the text in the font most of it is in (Latin Modern), not the unused Normal style font', () => {
    expect(tex).toContain('\\usepackage{lmodern}');
  });

  it.runIf(hasTex)('compiles with pdflatex', async () => {
    const r = await compileProject(res);
    expect(r.ok, r.log).toBe(true);
  }, 120_000);
});

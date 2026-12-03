import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convertPdf } from '../convert/pdf/convert';
import { mathFromRuns } from '../convert/pdf/math';
import { classifyFont, cmexGlyph } from '../convert/pdf/fonts';
import type { ConversionResult } from '../convert/project';
import type { TextRun } from '../convert/pdf/types';
import { imageInfo } from '../convert/docx/image';
import { loadPdfNode } from './helpers/pdfNode';
import { compileProject, hasTex } from './helpers/convertHelpers';

/**
 * PDF -> LaTeX project, end to end, on two real documents: a paper typeset
 * by pdfLaTeX (Computer Modern, maths, a TikZ diagram, a photo, a booktabs
 * table) and a Word-style PDF (Caladea/Carlito, coloured headings, a grid
 * table with shading, highlight, underline, strike-through, a link, nested
 * lists and a vector chart).
 */

const FIX = join(__dirname, 'fixtures', 'convert');

async function run(file: string, dpi = 300): Promise<ConversionResult> {
  const { pdfjs, doc, renderer } = await loadPdfNode(new Uint8Array(readFileSync(join(FIX, file))));
  return convertPdf(pdfjs, doc, renderer, { name: file, dpi });
}

describe('PDF made by LaTeX', () => {
  let res: ConversionResult;
  let tex: string;
  beforeAll(async () => {
    res = await run('paper.pdf');
    tex = res.files.find((f) => f.path === 'main.tex')!.data as string;
  }, 120_000);

  it('reproduces the page and the font', () => {
    expect(tex).toMatch(/\\documentclass\[11pt\]\{article\}/);
    expect(tex).toMatch(/paperwidth=595\.28bp,paperheight=841\.89bp,left=70\.87bp,right=70\.87bp/);
    // Computer Modern in its original (OT1) encoding.
    expect(tex).not.toContain('\\usepackage[T1]{fontenc}');
    expect(res.report.fonts[0]).toMatch(/CMR10 → Computer Modern/);
  });

  it('keeps the title block, numbered sections and subsections', () => {
    expect(tex).toMatch(/\\begin\{center\}\n\{\\LARGE \\textbf\{Energy Efficient Scheduling on Edge Devices\}\}\\\\\[\d+pt\]\n\{\\large Serah Rasquinha and Vinutha S T\}\n\\end\{center\}/);
    for (const h of ['\\section{Introduction}', '\\subsection{Contributions}', '\\section{Model}', '\\section{Results}', '\\section{Conclusion}']) expect(tex, h).toContain(h);
  });

  it('keeps bold, italic, typewriter (with its drawn underscore) and colour', () => {
    expect(tex).toContain('\\textbf{simple scheduler}');
    expect(tex).toContain('\\textit{batching small requests}');
    expect(tex).toContain('\\texttt{P\\_avg}');
    expect(tex).toContain('\\textcolor[HTML]{FF0000}{red} values');
    expect(tex).toContain('\\textbf{38\\%}');
  });

  it('rebuilds inline and display formulas exactly', () => {
    expect(tex).toContain('$E=P\\cdot t$');
    expect(tex).toContain('$P\\propto f^3$');
    expect(tex).toContain('E_{\\mathrm{total}}=\\sum_{i=1}^n\\frac{C_i}{f_i}P(f_i)');
    expect(tex).toContain('f^*=\\sqrt{\\frac{\\alpha}{2\\beta}}+\\int_0^T\\lambda(t)\\,dt.');
    expect(res.report.equations).toBe(2);
    // Nothing needed a second look.
    expect(res.files.some((f) => f.path.startsWith('figures/equations/'))).toBe(false);
  });

  it('finds bullet and numbered lists', () => {
    expect(tex).toMatch(/\\begin\{itemize\}\n {2}\\item a batching policy that respects every deadline;\n {2}\\item a frequency model fitted on three boards;\n {2}\\item an open dataset of power traces\.\n\\end\{itemize\}/);
    expect(tex).toMatch(/\\begin\{enumerate\}\n {2}\\item collect requests for a window of \$w\$ milliseconds;\n {2}\\item sort them by deadline;\n {2}\\item pick the lowest frequency that meets all deadlines\.\n\\end\{enumerate\}/);
  });

  it('rebuilds the booktabs table', () => {
    expect(tex).toMatch(/\\begin\{tabular\}\{lrr\}\n\\toprule\nBoard & Energy \(J\) & Latency \(ms\) \\\\\n\\midrule\nJetson Nano & 12\.4 & 31 \\\\\nRaspberry Pi 4 & 9\.8 & 47 \\\\\nCoral Dev & 6\.1 & 22 \\\\\n\\bottomrule\n\\end\{tabular\}\n\\caption\{Measured energy and latency\.\}/);
  });

  it('saves the diagram and the photo as high-resolution figures, with their captions', () => {
    const figs = res.files.filter((f) => /^figures\/figure-\d+/.test(f.path));
    expect(figs).toHaveLength(2);
    expect(tex).toContain('\\caption{The scheduling pipeline.}');
    expect(tex).toContain('\\caption{Energy per board.}');
    // The TikZ diagram is one figure (boxes joined by their arrows), at 300 dpi.
    const diagram = imageInfo(figs[0].data as Uint8Array)!;
    const widthPt = Number(/\\includegraphics\[width=([\d.]+)pt,height=(?:0\.88)?\\textheight,keepaspectratio\]\{figures\/figure-01/.exec(tex)![1]);
    expect(diagram.w / (widthPt / 72)).toBeGreaterThan(295);
    // The photo is never saved below its own resolution.
    const photo = imageInfo(figs[1].data as Uint8Array)!;
    expect(photo.w).toBeGreaterThanOrEqual(900);
    // The body text next to a figure is not swallowed into it.
    expect(tex).toContain('Figure~1 shows the pipeline and Figure~2 the energy per board.'.replace(/~/g, ' '));
  });

  it('honours the chosen resolution', async () => {
    const low = await run('paper.pdf', 150);
    const fig = low.files.find((f) => f.path.startsWith('figures/figure-01'))!;
    const tx = low.files[0].data as string;
    const widthPt = Number(/\\includegraphics\[width=([\d.]+)pt,height=(?:0\.88)?\\textheight,keepaspectratio\]\{figures\/figure-01/.exec(tx)![1]);
    const dpi = imageInfo(fig.data as Uint8Array)!.w / (widthPt / 72);
    expect(dpi).toBeGreaterThan(145);
    expect(dpi).toBeLessThan(160);
  }, 120_000);

  it.skipIf(!hasTex)('compiles to the same number of pages', async () => {
    const out = await compileProject(res);
    expect(out.ok, out.log.slice(-1500)).toBe(true);
    expect(out.pages).toBe(2);
  }, 120_000);
});

describe('PDF made by a word processor', () => {
  let res: ConversionResult;
  let tex: string;
  beforeAll(async () => {
    res = await run('report-word.pdf');
    tex = res.files.find((f) => f.path === 'main.tex')!.data as string;
  }, 120_000);

  it('sets the title and headings in their own font, size and colour', () => {
    expect(tex).toMatch(/\\noindent\{\\fontsize\{26\}\{31\.2\}\\selectfont\\sffamily\\color\[HTML\]\{17365D\} Edge Scheduling Report\\par\}/);
    expect(tex).toMatch(/\\titleformat\{\\section\}\{[^}]*\\sffamily\\bfseries\\color\[HTML\]\{365F91\}\}/);
    expect(tex).toContain('\\section*{Introduction}');
    expect(tex).toContain('\\subsection*{Scheduling steps}');
    // The rule under the title.
    expect(tex.match(/\\noindent\\rule\{\\linewidth\}/g)).toHaveLength(1);
  });

  it('keeps highlight, underline, strike-through, scripts, sizes and links', () => {
    for (const s of ['\\underline{underlined text}', '\\fdstrike{struck text}', '\\textcolor[HTML]{C00000}{red text}', 'H\\textsubscript{2}O', 'm\\textsuperscript{2}', '{\\fontsize{16}{19.2}\\selectfont larger phrase}', '\\colorbox[HTML]{FFFF00}{highlighted one}']) {
      expect(tex, s).toContain(s);
    }
    expect(tex).toMatch(/\\href\{https:\/\/www\.rvce\.edu\.in\/?\}\{\\textcolor\[HTML\]\{0563C1\}\{\\underline\{the college site\}\}\}/);
    expect(tex).toContain('\\usepackage[hidelinks]{hyperref}');
  });

  it('keeps one paragraph together around a larger phrase', () => {
    expect(tex).toMatch(/Water is H\\textsubscript\{2\}O and the area is 4 m/);
  });

  it('reads lists set with symbol-font bullets, nested', () => {
    expect(tex).toMatch(/\\item Save energy\n\s*\\begin\{itemize\}\[[^\]]*\]\n\s*\\item\[\\textbullet\] Especially on battery boards/);
    expect(tex).not.toMatch(/\\text\{\\textbullet/);
  });

  it('rebuilds the grid table with its column widths and shaded header', () => {
    expect(tex).toMatch(/\\begin\{tabular\}\{\|>\{\\raggedright\\arraybackslash\}p\{[\d.]+pt\}\|>\{\\raggedleft\\arraybackslash\}p\{[\d.]+pt\}\|>\{\\raggedleft\\arraybackslash\}p\{[\d.]+pt\}\|\}/);
    expect(tex).toMatch(/\\rowcolor\[HTML\]\{D9E2F3\}\\textbf\{Board\} & \\textbf\{Energy \(J\)\} & \\textbf\{Latency \(ms\)\}/);
  });

  it('keeps Word-style captions and spacing', () => {
    expect(tex).toMatch(/\\DeclareCaptionFont\{fdcap\}\{\\footnotesize\\bfseries\\color\[HTML\]\{4F81BD\}\}/);
    expect(tex).toContain('\\usepackage{parskip}');
    expect(tex).toMatch(/\\linespread\{1\.\d+\}/);
  });

  it('saves the picture and the chart as figures, not the highlight', () => {
    const figs = res.files.filter((f) => f.path.startsWith('figures/'));
    expect(figs).toHaveLength(2);
    expect(res.report.figures).toBe(2);
  });

  it.skipIf(!hasTex)('compiles', async () => {
    const out = await compileProject(res);
    expect(out.ok, out.log.slice(-1500)).toBe(true);
  }, 120_000);
});

describe('formula reconstruction', () => {
  const font = (name: string) => classifyFont(name);
  const run = (str: string, x: number, y: number, size: number, f: string, w = size * 0.5 * str.length): TextRun => ({ str, x, y, w, size, font: font(f), i: 0, codes: f.startsWith('CMEX') ? [...str].map((c) => c.charCodeAt(0)) : undefined });

  it('reads scripts against the main baseline', () => {
    const m = mathFromRuns([run('x', 0, 100, 10, 'CMMI10'), run('2', 6, 96, 7, 'CMR7'), run('+', 12, 100, 10, 'CMR10'), run('y', 20, 100, 10, 'CMMI10'), run('i', 25, 101.6, 7, 'CMMI7')], []);
    expect(m.tex).toBe('x^2+y_i');
  });

  it('splits a fraction at its bar and takes a radical over its overline', () => {
    const frac = mathFromRuns([run('a', 2, 95, 10, 'CMMI10'), run('b', 2, 108, 10, 'CMMI10')], [{ x1: 0, x2: 9, y: 100, th: 0.4 }]);
    expect(frac.tex).toBe('\\frac{a}{b}');
    const root = mathFromRuns([run('r', 0, 92, 10, 'CMEX10', 10), run('x', 12, 100, 10, 'CMMI10')], [{ x1: 10, x2: 20, y: 91.6, th: 0.4 }]);
    expect(root.tex).toBe('\\sqrt{x}');
  });

  it('puts small glyphs above and below a big operator as its limits', () => {
    const m = mathFromRuns([run('n', 5, 82, 7, 'CMMI7'), run('X', 0, 88, 10, 'CMEX10', 14), run('k', 4, 112, 7, 'CMMI7'), run('a', 18, 100, 10, 'CMMI10')], []);
    expect(m.tex).toBe('\\sum_k^n a');
  });

  it('knows the TeX extension font', () => {
    expect(cmexGlyph(0x58)).toMatchObject({ sym: '\\sum', kind: 'op', size: 5 });
    expect(cmexGlyph(0x5a)).toMatchObject({ sym: '\\int', kind: 'op' });
    expect(cmexGlyph(0x72)).toMatchObject({ kind: 'radical' });
    expect(classifyFont('ABCDEF+CMBX12')).toMatchObject({ bold: true, family: 'cm', math: 'none' });
    expect(classifyFont('Calibri-BoldItalic')).toMatchObject({ bold: true, italic: true, serif: false, family: 'calibri' });
    expect(classifyFont('CambriaMath')).toMatchObject({ math: 'unicode' });
  });
});

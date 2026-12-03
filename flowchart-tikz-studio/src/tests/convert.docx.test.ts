import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convertDocx } from '../convert/docx/convert';
import { packProject, type ConversionResult } from '../convert/project';
import { loadProject, access } from '../project/project';
import { parseDocument } from '../project/document';
import { decodeDiagram } from '../project/figure';
import { imageInfo } from '../convert/docx/image';
import { compileProject, hasTex } from './helpers/convertHelpers';

/**
 * Word -> LaTeX project, end to end, on a document with every kind of
 * content: styled text, headings, nested lists, Office Math, a shaded grid
 * table, a picture with a caption and a native chart.
 */

const FIX = join(__dirname, 'fixtures', 'convert');
let res: ConversionResult;
let tex: string;

beforeAll(async () => {
  res = await convertDocx(new Blob([readFileSync(join(FIX, 'report.docx'))]), { name: 'report.docx' });
  tex = res.files.find((f) => f.path === 'main.tex')!.data as string;
});

describe('Word document to LaTeX', () => {
  it('reproduces the page: A4, Word margins, 11 pt, Word line and paragraph spacing', () => {
    expect(tex).toMatch(/\\documentclass\[11pt\]\{article\}/);
    expect(tex).toMatch(/paperwidth=595\.3pt,paperheight=841\.9pt,left=72pt,right=72pt,top=72pt,bottom=72pt/);
    expect(tex).toMatch(/\\setlength\{\\parskip\}\{10pt\}/);
    expect(tex).toMatch(/\\linespread\{1\.0\d+\}/);
    expect(tex).toContain('\\RaggedRight');
  });

  it('keeps the title, headings and their styles', () => {
    expect(tex).toMatch(/\\noindent\{\\fontsize\{26\}\{31\.2\}\\selectfont\\sffamily\\color\[HTML\]\{17375E\} Edge Scheduling Report\\par\}/);
    expect(tex).toContain('\\section*{Introduction}');
    expect(tex).toContain('\\subsection*{Scheduling steps}');
    expect(tex).toMatch(/\\titleformat\{\\section\}\{\\Large\\sffamily\\bfseries\\color\[HTML\]\{[0-9A-F]{6}\}\}/);
    expect(res.report.headings).toBe(7);
  });

  it('keeps character formatting relative to the style', () => {
    for (const s of ['\\textbf{bold text}', '\\textit{italic text}', '\\underline{underlined text}', '\\fdstrike{struck text}', '\\textcolor[HTML]{C00000}{red text}', 'H\\textsubscript{2}O', 'm\\textsuperscript{2}', '{\\fontsize{16}{19.2}\\selectfont larger phrase}', '\\colorbox[HTML]{FFFF00}{highlighted one}']) {
      expect(tex, s).toContain(s);
    }
    expect(tex).toMatch(/\\href\{https:\/\/www\.rvce\.edu\.in\}\{\\textcolor\[HTML\]\{0563C1\}\{\\underline\{the college site\}\}\}/);
  });

  it('turns numbering definitions into real lists, nested by indentation', () => {
    expect(tex).toMatch(/\\begin\{enumerate\}\[label=\{\\arabic\*\.\}[^\]]*\]\s*\n\s*\\item Collect requests for a short window\s*\n\s*\\item Sort them by deadline\s*\n\s*\\item Pick the lowest frequency/);
    expect(tex).toMatch(/\\item Save energy\s*\n\s*\\begin\{itemize\}[^\n]*\n\s*\\item Especially on battery boards\s*\n\s*\\end\{itemize\}\s*\n\s*\\item Stay simple/);
  });

  it('translates Office Math structure for structure', () => {
    expect(tex).toContain('$E=Pt$');
    expect(tex).toContain('$f^3$');
    expect(tex).toContain('E_{\\mathrm{total}}=\\sum_{i=1}^n \\frac{C_i}{f_i}P\\left( f_i \\right)');
    expect(tex).toContain('f^*=\\sqrt{\\frac{\\alpha}{2\\beta}}+\\sin \\theta');
    expect(tex).toContain('A=\\begin{bmatrix}1 & 0 \\\\ \\lambda & 1\\end{bmatrix}');
    expect(res.report.equations).toBe(3);
    expect(res.report.inlineMath).toBe(2);
  });

  it('keeps the table grid, column widths, alignment, header shading and caption', () => {
    expect(tex).toMatch(/\\begin\{tabular\}\{\|>\{\\raggedright\\arraybackslash\}p\{[\d.]+pt\}\|>\{\\raggedleft\\arraybackslash\}p\{[\d.]+pt\}\|>\{\\raggedleft\\arraybackslash\}p\{[\d.]+pt\}\|\}/);
    expect(tex).toContain('\\cellcolor[HTML]{D9E2F3}\\textbf{Board}');
    expect(tex).toMatch(/Raspberry Pi 4 & 9\.8 & 47 \\\\ \\hline/);
    expect(tex).toContain('\\caption{Measured energy and latency.}');
    expect(tex).toMatch(/\\captionsetup\{font=fdcap,labelfont=fdcap,justification=raggedright,singlelinecheck=false\}/);
  });

  it('copies the picture byte for byte into figures/ at its full resolution', () => {
    const pic = res.files.find((f) => /^figures\/.*\.png$/.test(f.path))!;
    expect(pic).toBeTruthy();
    const original = readFileSync(join(FIX, 'bars.png'));
    expect(Buffer.from(pic.data as Uint8Array).equals(original)).toBe(true);
    expect(imageInfo(pic.data as Uint8Array)).toMatchObject({ w: 900, h: 500 });
    expect(tex).toMatch(new RegExp(`\\\\includegraphics\\[width=340\\.16pt\\]\\{${pic.path}\\}`));
    expect(tex).toContain('\\caption{Energy per board.}');
  });

  it('makes the chart an editable FlowTikZ figure with its data, colours and names', async () => {
    expect(tex).toContain('% ==== FlowTikZ figure fig1 (begin) ====');
    expect(tex).toMatch(/\\addplot\[ybar[^\]]*fill=fc4472C4/);
    expect(tex).toMatch(/coordinates \{\(0,12\.4\) \(1,9\.8\) \(2,6\.1\)\}/);
    const block = tex.slice(tex.indexOf('% ==== FlowTikZ figure fig1 (begin)'), tex.indexOf('% ==== FlowTikZ figure fig1 (end)'));
    const d = await decodeDiagram(block);
    const chart = Object.values(d!.nodes)[0].chart!;
    expect(chart.type).toBe('column');
    expect(chart.values.map((v) => v.label)).toEqual(['Energy (J)', 'Latency (ms)']);
    expect(chart.style.seriesColors).toEqual({ 'Energy (J)': '#4472c4', 'Latency (ms)': '#ed7d31' });
    expect(chart.style.title).toBe('Energy per board');
  });

  it('opens as a LaTeX project whose figure FlowTikZ can edit', async () => {
    const zip = await packProject(res);
    const project = await loadProject(zip, 'report.zip');
    expect(project.mainPath).toBe('main.tex');
    const doc = parseDocument(project.mainPath, access(project));
    expect(doc.blocks.some((b) => b.kind === 'flowtikz' && b.figureId === 'fig1')).toBe(true);
    // Six section headings; the title is set as styled text, not a section.
    expect(doc.blocks.filter((b) => b.kind === 'heading').length).toBe(6);
  });

  it.skipIf(!hasTex)('compiles with pdflatex', async () => {
    const out = await compileProject(res);
    expect(out.ok, out.log.slice(-1500)).toBe(true);
    expect(out.pages).toBeGreaterThanOrEqual(1);
  });

  it('explains an old .doc and a non-Word file plainly', async () => {
    await expect(convertDocx(new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4])]), { name: 'old.doc' })).rejects.toThrow(/Word 97-2003/);
    await expect(convertDocx(new Blob(['hello']), { name: 'notes.docx' })).rejects.toThrow(/not a Word document/);
  });
});

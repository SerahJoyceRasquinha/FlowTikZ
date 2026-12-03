import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { flow, type RenderCtx } from '../components/project/TexRender';
import { macros } from '../project/texScan';

/** The preview draws what converted Word documents use, without showing their commands. */

const ctx = (): RenderCtx => ({
  labels: new Map(), citations: new Map(), macros: new Map(), project: null, mainDir: '', graphicsPaths: [],
  px: 1, textWidthPt: 345, fontPt: 10, eqNumbers: [], floatNumbers: [], floatKind: 'figure', footnotes: [], footnoteStart: 1,
});
const html = (src: string) => renderToStaticMarkup(<>{flow(src, ctx())}</>);

describe('the preview of converted Word documents', () => {
  it('shows a fixed-height cell, indents set by assignment and page-end marks as nothing but their text', () => {
    const out = html('\\minrow{44pt}{\\fontsize{9}{9.25}\\selectfont \\leftskip=2pt \\rightskip=-12pt Zone entries} and the \\vadjust{\\penalty-10000}team.');
    expect(out).toContain('Zone entries');
    expect(out).toContain('team.');
    expect(out).not.toMatch(/44pt|=2pt|-12pt|penalty|minrow/);
  });

  it('sets text in by adjustwidth instead of printing its margins', () => {
    const out = html('\\begin{adjustwidth}{19.85pt}{0pt}\nqueue pipeline saturates\n\\end{adjustwidth}');
    expect(out).toContain('queue pipeline saturates');
    expect(out).not.toContain('19.85pt');
    expect(out).toMatch(/margin-left:19\.85px/);
  });

  it('does not expand macros that program TeX (they are drawn by name)', () => {
    const defs = macros('\\newcommand{\\minrow}[2]{\\sbox{\\minrowbox}{#2}\\ifdim\\ht\\minrowbox<#1\\relax#2\\else\\usebox{\\minrowbox}\\fi}\\newcommand{\\R}{\\mathbb{R}}');
    expect(defs.map((d) => d.name)).toEqual(['R']);
  });

  it('places the pieces of a picture environment (text boxes kept by position) instead of printing coordinates', () => {
    const out = html('\\noindent\\begin{picture}(0,0)\n  \\put(163.95,-39.95){\\makebox[0pt][l]{\\textbf{SERAH JOYCE}}}\n  \\put(42.5,-97.65){\\makebox[0pt][l]{EDUCATION}}\n\\end{picture}');
    expect(out).toContain('SERAH JOYCE');
    expect(out).toContain('EDUCATION');
    const visible = out.replace(/<[^>]+>/g, ' ');
    expect(visible).not.toMatch(/163\.95|39\.95|\(0,0\)|\[l\]|0pt/);
    expect(out).toMatch(/left:163\.95px/);
  });
});

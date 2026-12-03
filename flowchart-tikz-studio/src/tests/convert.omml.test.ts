import { describe, expect, it } from 'vitest';
import { parseXml } from '../import/xml/parser';
import { ommlToLatex } from '../convert/docx/omml';
import { escapeText, mathChar, sizeSwitch, classSize } from '../convert/tex';

/** Office Math constructs and the amsmath they become. */

const M = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
const om = (inner: string) => ommlToLatex(parseXml(`<m:oMath ${M}>${inner}</m:oMath>`));
const r = (t: string, plain = false) => `<m:r>${plain ? '<m:rPr><m:sty m:val="p"/></m:rPr>' : ''}<m:t>${t}</m:t></m:r>`;

describe('OMML to LaTeX', () => {
  it('fractions: bar, linear, no bar', () => {
    expect(om(`<m:f><m:num>${r('a')}</m:num><m:den>${r('b')}</m:den></m:f>`)).toBe('\\frac{a}{b}');
    expect(om(`<m:f><m:fPr><m:type m:val="lin"/></m:fPr><m:num>${r('a')}</m:num><m:den>${r('b')}</m:den></m:f>`)).toBe('a/b');
    expect(om(`<m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num>${r('n')}</m:num><m:den>${r('k')}</m:den></m:f>`)).toBe('\\genfrac{}{}{0pt}{}{n}{k}');
  });

  it('scripts, including on a group and before the base', () => {
    expect(om(`<m:sSup><m:e>${r('x')}</m:e><m:sup>${r('2')}</m:sup></m:sSup>`)).toBe('x^2');
    expect(om(`<m:sSub><m:e>${r('x')}</m:e><m:sub>${r('i')}${r('+')}${r('1')}</m:sub></m:sSub>`)).toBe('x_{i+1}');
    expect(om(`<m:sSubSup><m:e>${r('x')}</m:e><m:sub>${r('n')}</m:sub><m:sup>${r('2')}</m:sup></m:sSubSup>`)).toBe('x_n^2');
    expect(om(`<m:sSup><m:e>${r('a')}${r('+')}${r('b')}</m:e><m:sup>${r('2')}</m:sup></m:sSup>`)).toBe('{a+b}^2');
    expect(om(`<m:sPre><m:sub>${r('1')}</m:sub><m:sup>${r('4')}</m:sup><m:e>${r('He')}</m:e></m:sPre>`)).toBe('{}_1^4 He');
  });

  it('roots with and without a degree', () => {
    expect(om(`<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${r('x')}</m:e></m:rad>`)).toBe('\\sqrt{x}');
    expect(om(`<m:rad><m:deg>${r('3')}</m:deg><m:e>${r('x')}</m:e></m:rad>`)).toBe('\\sqrt[3]{x}');
  });

  it('sums take limits above and below, integrals beside', () => {
    const sum = om(`<m:nary><m:naryPr><m:chr m:val="∑"/><m:limLoc m:val="undOvr"/></m:naryPr><m:sub>${r('i')}${r('=')}${r('1')}</m:sub><m:sup>${r('n')}</m:sup><m:e>${r('i')}</m:e></m:nary>`);
    expect(sum).toBe('\\sum_{i=1}^n i');
    const int = om(`<m:nary><m:naryPr><m:limLoc m:val="subSup"/></m:naryPr><m:sub>${r('0')}</m:sub><m:sup>${r('1')}</m:sup><m:e>${r('f')}</m:e></m:nary>`);
    expect(int).toBe('\\int_0^1 f');
    const intLim = om(`<m:nary><m:naryPr><m:chr m:val="∮"/><m:limLoc m:val="undOvr"/></m:naryPr><m:sub>${r('C')}</m:sub><m:sup/><m:e>${r('F')}</m:e></m:nary>`);
    expect(intLim).toBe('\\oint\\limits_C F');
  });

  it('delimiters, separators and matrices', () => {
    expect(om(`<m:d><m:e>${r('x')}</m:e></m:d>`)).toBe('\\left( x \\right)');
    expect(om(`<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val=""/></m:dPr><m:e>${r('a')}</m:e></m:d>`)).toBe('\\left\\{ a \\right.');
    expect(om(`<m:d><m:dPr><m:begChr m:val="⟨"/><m:sepChr m:val="|"/><m:endChr m:val="⟩"/></m:dPr><m:e>${r('a')}</m:e><m:e>${r('b')}</m:e></m:d>`)).toBe('\\left\\langle a \\middle| b \\right\\rangle');
    const m = `<m:m><m:mr><m:e>${r('1')}</m:e><m:e>${r('0')}</m:e></m:mr><m:mr><m:e>${r('0')}</m:e><m:e>${r('1')}</m:e></m:mr></m:m>`;
    expect(om(`<m:d><m:e>${m}</m:e></m:d>`)).toBe('\\begin{pmatrix}1 & 0 \\\\ 0 & 1\\end{pmatrix}');
    expect(om(`<m:d><m:dPr><m:begChr m:val="|"/><m:endChr m:val="|"/></m:dPr><m:e>${m}</m:e></m:d>`)).toBe('\\begin{vmatrix}1 & 0 \\\\ 0 & 1\\end{vmatrix}');
  });

  it('functions, limits and operator names', () => {
    expect(om(`<m:func><m:fName>${r('sin', true)}</m:fName><m:e>${r('θ')}</m:e></m:func>`)).toBe('\\sin \\theta');
    const lim = `<m:func><m:fName><m:limLow><m:e>${r('lim', true)}</m:e><m:lim>${r('x')}${r('→')}${r('0')}</m:lim></m:limLow></m:fName><m:e>${r('f')}</m:e></m:func>`;
    expect(om(lim)).toBe('\\lim_{x\\rightarrow 0} f');
    expect(om(`<m:func><m:fName>${r('sgn', true)}</m:fName><m:e>${r('x')}</m:e></m:func>`)).toBe('\\operatorname{sgn} x');
  });

  it('accents, bars and braces', () => {
    expect(om(`<m:acc><m:accPr><m:chr m:val="̂"/></m:accPr><m:e>${r('x')}</m:e></m:acc>`)).toBe('\\hat{x}');
    expect(om(`<m:acc><m:accPr><m:chr m:val="⃗"/></m:accPr><m:e>${r('v')}</m:e></m:acc>`)).toBe('\\vec{v}');
    expect(om(`<m:acc><m:accPr><m:chr m:val="̃"/></m:accPr><m:e>${r('ab')}</m:e></m:acc>`)).toBe('\\widetilde{ab}');
    expect(om(`<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${r('z')}</m:e></m:bar>`)).toBe('\\overline{z}');
    expect(om(`<m:groupChr><m:e>${r('a')}${r('+')}${r('b')}</m:e></m:groupChr>`)).toBe('\\underbrace{a+b}');
  });

  it('equation arrays align at the relation', () => {
    expect(om(`<m:eqArr><m:e>${r('x')}${r('=')}${r('1')}</m:e><m:e>${r('y')}${r('=')}${r('2')}</m:e></m:eqArr>`)).toBe('\\begin{aligned}x&=1 \\\\ y&=2\\end{aligned}');
  });

  it('styles: plain text, bold, double-struck, script', () => {
    expect(om(r('max', true))).toBe('\\max');
    expect(om(r('speed', true))).toBe('\\mathrm{speed}');
    expect(om('<m:r><m:rPr><m:scr m:val="double-struck"/></m:rPr><m:t>R</m:t></m:r>')).toBe('\\mathbb{R}');
    expect(om('<m:r><m:rPr><m:sty m:val="b"/></m:rPr><m:t>v</m:t></m:r>')).toBe('\\mathbf{v}');
    expect(om('<m:r><m:rPr><m:nor/></m:rPr><m:t>if x &gt; 0</m:t></m:r>')).toBe('\\text{if x \\textgreater{} 0}');
  });

  it('Greek and symbols map to commands', () => {
    // Control words end at the next backslash, so no spaces are needed between them.
    expect(om(r('α≤β∞'))).toBe('\\alpha\\leq\\beta\\infty');
    expect(om(r('αx'))).toBe('\\alpha x');
  });
});

describe('text helpers', () => {
  it('escapes LaTeX specials, quotes, dashes and ligatures', () => {
    expect(escapeText('50% of #1 & $2 {x} _y_ ~ ^')).toBe('50\\% of \\#1 \\& \\$2 \\{x\\} \\_y\\_ \\textasciitilde{} \\textasciicircum{}');
    expect(escapeText('“quoted” – dash — longer…')).toBe("``quoted'' -- dash --- longer\\ldots{}");
    expect(escapeText('ﬁne ﬂow')).toBe('fine flow');
    expect(escapeText('x → y')).toBe('x $\\rightarrow$ y');
  });

  it('maps maths characters and alphanumerics', () => {
    expect(mathChar('∑')).toBe('\\sum');
    expect(mathChar('𝐱')).toBe('\\mathbf{x}');
    expect(mathChar('ℝ')).toBe('\\mathbb{R}');
    expect(mathChar('𝑥')).toBe('x');
  });

  it('picks named sizes when close, exact \\fontsize otherwise', () => {
    expect(classSize(10.95)).toBe(11);
    expect(sizeSwitch(14.35, 11)).toBe('\\Large');
    expect(sizeSwitch(10.95, 11)).toBe('');
    expect(sizeSwitch(26, 11)).toBe('\\fontsize{26}{31.2}\\selectfont');
  });
});

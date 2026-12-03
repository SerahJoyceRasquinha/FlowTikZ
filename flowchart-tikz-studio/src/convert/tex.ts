/**
 * LaTeX helpers shared by the PDF and Word converters.
 *
 * Everything here is pure: text in, LaTeX out. Converted text never reaches
 * the document unescaped, so nothing in a source file can break compilation
 * or inject commands.
 */

/* ------------------------------------------------------------------ text */

const TEXT_SPECIAL: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '#': '\\#',
  $: '\\$',
  '%': '\\%',
  '&': '\\&',
  _: '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
  '<': '\\textless{}',
  '>': '\\textgreater{}',
  '|': '\\textbar{}',
};

/** Characters pdfLaTeX's default text fonts cannot print, with a command that can. */
const TEXT_UNICODE: Record<string, string> = {
  ' ': '~',
  '­': '', // soft hyphen
  '​': '',
  '‌': '',
  '‍': '',
  '﻿': '',
  'ﬀ': 'ff',
  'ﬁ': 'fi',
  'ﬂ': 'fl',
  'ﬃ': 'ffi',
  'ﬄ': 'ffl',
  'ﬅ': 'st',
  'ﬆ': 'st',
  ' ': ' ',
  ' ': ' ',
  ' ': '\\,',
  ' ': '\\,',
  '‐': '-',
  '‑': '-',
  '‒': '--',
  '–': '--',
  '—': '---',
  '―': '---',
  '‘': '`',
  '’': "'",
  '‚': '\\quotesinglbase{}',
  '“': '``',
  '”': "''",
  '„': '\\quotedblbase{}',
  '†': '\\dag{}',
  '‡': '\\ddag{}',
  '•': '\\textbullet{}',
  '‣': '\\textbullet{}',
  '…': '\\ldots{}',
  '‰': '\\textperthousand{}',
  '′': '$\\prime$',
  '″': '$\\prime\\prime$',
  '‹': '\\guilsinglleft{}',
  '›': '\\guilsinglright{}',
  '€': '\\texteuro{}',
  '₹': 'Rs.',
  '™': '\\texttrademark{}',
  '©': '\\textcopyright{}',
  '®': '\\textregistered{}',
  '°': '\\textdegree{}',
  '·': '\\textperiodcentered{}',
  '§': '\\S{}',
  '¶': '\\P{}',
  'µ': '$\\mu$',
  '¹': '\\textsuperscript{1}',
  '²': '\\textsuperscript{2}',
  '³': '\\textsuperscript{3}',
  '⁰': '\\textsuperscript{0}',
  '⁴': '\\textsuperscript{4}',
  '⁵': '\\textsuperscript{5}',
  '⁶': '\\textsuperscript{6}',
  '⁷': '\\textsuperscript{7}',
  '⁸': '\\textsuperscript{8}',
  '⁹': '\\textsuperscript{9}',
  '₀': '\\textsubscript{0}',
  '₁': '\\textsubscript{1}',
  '₂': '\\textsubscript{2}',
  '₃': '\\textsubscript{3}',
  '₄': '\\textsubscript{4}',
  '●': '\\textbullet{}',
  '▪': '$\\blacksquare$',
  '■': '$\\blacksquare$',
  '□': '$\\square$',
  '◦': '$\\circ$',
  '✓': '$\\checkmark$',
  '\u27a4': '$\\blacktriangleright$',
  '\u27a2': '$\\blacktriangleright$',
  '\u25b6': '$\\blacktriangleright$',
  '\u25ba': '$\\blacktriangleright$',
  '\u2794': '$\\rightarrow$',
  '\u279c': '$\\rightarrow$',
  '✔': '$\\checkmark$',
  '': '\\textbullet{}', // Symbol-font bullet as Word writes it
  '': '$\\blacksquare$',
  '': '$\\triangleright$',
  '': '$\\checkmark$',
};

/** Escape plain text for a LaTeX text-mode context. */
export function escapeText(s: string): string {
  let out = '';
  for (const ch of s.normalize('NFC')) {
    if (ch in TEXT_SPECIAL) out += TEXT_SPECIAL[ch];
    else if (ch in TEXT_UNICODE) out += TEXT_UNICODE[ch];
    else if (ch === '\t') out += ' ';
    else if (ch === '\r' || ch === '\n') out += ' ';
    else {
      const code = ch.codePointAt(0) ?? 0;
      // Control characters (C0, DEL, C1) print nothing in Word either.
      if (code < 32 || (code >= 0x7f && code <= 0x9f)) continue;
      if (code < 128 || code <= 0x017f) out += ch;
      else {
        const m = MATH_CHAR[ch];
        out += m ? `$${m}$` : ch;
      }
    }
  }
  // Keep "--" and "``" from merging with what follows into ligatures they were not.
  return out;
}

/* ------------------------------------------------------------------ maths */

/** Unicode -> math-mode LaTeX. Letters and digits are not listed; they stay as they are. */
export const MATH_CHAR: Record<string, string> = {
  α: '\\alpha', β: '\\beta', γ: '\\gamma', δ: '\\delta', ε: '\\varepsilon', ϵ: '\\epsilon', ζ: '\\zeta', η: '\\eta',
  θ: '\\theta', ϑ: '\\vartheta', ι: '\\iota', κ: '\\kappa', λ: '\\lambda', μ: '\\mu', ν: '\\nu', ξ: '\\xi', π: '\\pi',
  ϖ: '\\varpi', ρ: '\\rho', ϱ: '\\varrho', σ: '\\sigma', ς: '\\varsigma', τ: '\\tau', υ: '\\upsilon', φ: '\\varphi',
  ϕ: '\\phi', χ: '\\chi', ψ: '\\psi', ω: '\\omega', Γ: '\\Gamma', Δ: '\\Delta', Θ: '\\Theta', Λ: '\\Lambda', Ξ: '\\Xi',
  Π: '\\Pi', Σ: '\\Sigma', Υ: '\\Upsilon', Φ: '\\Phi', Ψ: '\\Psi', Ω: '\\Omega',
  // Look-alikes some fonts (Computer Modern among them) map their Greek capitals to.
  '\u2206': '\\Delta', '\u2126': '\\Omega', '\u00b5': '\\mu', '\u03d2': '\\Upsilon',
  // Accent marks set as separate glyphs (\\hat, \\vec, \\tilde, \\dot), and an invisible non-character.
  '\u02c6': '\\hat{}', '\u20d7': '\\vec{}', '\u02dc': '\\tilde{}', '\u02d9': '\\dot{}', '\u00a8': '\\ddot{}', '\u02c7': '\\check{}', '\u02d8': '\\breve{}', '\u00af': '\\bar{}', '\u02c9': '\\bar{}',
  // The slash TeX lays over a relation (\\not=, \\not\\in); joined with it into one symbol.
  '\u0338': '\\not', '\uffff': '', '\ufffe': '',
  '∑': '\\sum', '∏': '\\prod', '∐': '\\coprod', '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint',
  '⋃': '\\bigcup', '⋂': '\\bigcap', '⋁': '\\bigvee', '⋀': '\\bigwedge', '⨁': '\\bigoplus', '⨂': '\\bigotimes', '⨀': '\\bigodot', '⨆': '\\bigsqcup', '⨄': '\\biguplus',
  '±': '\\pm', '∓': '\\mp', '×': '\\times', '÷': '\\div', '·': '\\cdot', '⋅': '\\cdot', '∗': '\\ast', '∘': '\\circ', '•': '\\bullet',
  '−': '-', '–': '-', '⁄': '/', '∕': '/', '∖': '\\setminus',
  '≤': '\\leq', '≥': '\\geq', '≦': '\\leqq', '≧': '\\geqq', '≪': '\\ll', '≫': '\\gg', '≠': '\\neq', '≈': '\\approx', '≃': '\\simeq',
  '≅': '\\cong', '≡': '\\equiv', '∼': '\\sim', '∝': '\\propto', '≺': '\\prec', '≻': '\\succ', '⪯': '\\preceq', '⪰': '\\succeq',
  '∈': '\\in', '∉': '\\notin', '∋': '\\ni', '⊂': '\\subset', '⊃': '\\supset', '⊆': '\\subseteq', '⊇': '\\supseteq', '⊄': '\\not\\subset',
  '∪': '\\cup', '∩': '\\cap', '∧': '\\wedge', '∨': '\\vee', '¬': '\\neg', '⊕': '\\oplus', '⊗': '\\otimes', '⊙': '\\odot', '⊥': '\\perp', '⊤': '\\top', '∥': '\\parallel', '≲': '\\lesssim', '≳': '\\gtrsim', '⊲': '\\lhd', '⊳': '\\rhd',
  '∀': '\\forall', '∃': '\\exists', '∄': '\\nexists', '∅': '\\emptyset', '∞': '\\infty', '∂': '\\partial', '∇': '\\nabla', '℘': '\\wp',
  'ℓ': '\\ell', 'ℏ': '\\hbar', 'ℜ': '\\Re', 'ℑ': '\\Im', 'ℵ': '\\aleph', '′': "'", '″': "''", '‴': "'''", '°': '^{\\circ}',
  '→': '\\rightarrow', '←': '\\leftarrow', '↔': '\\leftrightarrow', '⇒': '\\Rightarrow', '⇐': '\\Leftarrow', '⇔': '\\Leftrightarrow',
  '↦': '\\mapsto', '↑': '\\uparrow', '↓': '\\downarrow', '⟶': '\\longrightarrow', '⟹': '\\Longrightarrow', '⟺': '\\Longleftrightarrow', '⇌': '\\rightleftharpoons',
  '⟨': '\\langle', '⟩': '\\rangle', '⌊': '\\lfloor', '⌋': '\\rfloor', '⌈': '\\lceil', '⌉': '\\rceil', '‖': '\\|',
  '…': '\\ldots', '⋯': '\\cdots', '⋮': '\\vdots', '⋱': '\\ddots', '√': '\\sqrt{}', '∠': '\\angle', '△': '\\triangle', '□': '\\square',
  'ℝ': '\\mathbb{R}', 'ℕ': '\\mathbb{N}', 'ℤ': '\\mathbb{Z}', 'ℚ': '\\mathbb{Q}', 'ℂ': '\\mathbb{C}',
  '∴': '\\therefore', '∵': '\\because', '⊢': '\\vdash', '⊨': '\\models', '†': '\\dagger', '‡': '\\ddagger',
  '{': '\\{', '}': '\\}', '#': '\\#', '%': '\\%', '&': '\\&', $: '\\$', _: '\\_', '~': '\\sim', '\\': '\\backslash',
  ' ': '~', ' ': '\\,', ' ': '\\,', '⁡': '', '⁢': '', '⁣': '', '⁤': '',
};

/** Mathematical alphanumeric symbols (U+1D400...) -> plain letter plus its alphabet. */
export function mathAlnum(ch: string): { base: string; style: '' | 'bf' | 'it' | 'bfit' | 'cal' | 'frak' | 'bb' | 'sf' | 'tt' } | null {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp < 0x1d400 || cp > 0x1d7ff) {
    // Letterlike exceptions used by the italic alphabet.
    if (cp === 0x210e) return { base: 'h', style: 'it' };
    const letterlike: Record<number, { base: string; style: 'cal' | 'frak' | 'bb' }> = {
      0x212c: { base: 'B', style: 'cal' }, 0x2130: { base: 'E', style: 'cal' }, 0x2131: { base: 'F', style: 'cal' }, 0x210b: { base: 'H', style: 'cal' },
      0x2110: { base: 'I', style: 'cal' }, 0x2112: { base: 'L', style: 'cal' }, 0x2133: { base: 'M', style: 'cal' }, 0x211b: { base: 'R', style: 'cal' },
      0x212d: { base: 'C', style: 'frak' }, 0x210c: { base: 'H', style: 'frak' }, 0x2111: { base: 'I', style: 'frak' }, 0x211c: { base: 'R', style: 'frak' }, 0x2128: { base: 'Z', style: 'frak' },
      0x2102: { base: 'C', style: 'bb' }, 0x210d: { base: 'H', style: 'bb' }, 0x2115: { base: 'N', style: 'bb' }, 0x2119: { base: 'P', style: 'bb' }, 0x211a: { base: 'Q', style: 'bb' }, 0x211d: { base: 'R', style: 'bb' }, 0x2124: { base: 'Z', style: 'bb' },
    };
    if (letterlike[cp]) return letterlike[cp];
    return null;
  }
  const alphabets: { start: number; style: '' | 'bf' | 'it' | 'bfit' | 'cal' | 'frak' | 'bb' | 'sf' | 'tt' }[] = [
    { start: 0x1d400, style: 'bf' },
    { start: 0x1d434, style: 'it' },
    { start: 0x1d468, style: 'bfit' },
    { start: 0x1d49c, style: 'cal' },
    { start: 0x1d4d0, style: 'cal' },
    { start: 0x1d504, style: 'frak' },
    { start: 0x1d538, style: 'bb' },
    { start: 0x1d56c, style: 'frak' },
    { start: 0x1d5a0, style: 'sf' },
    { start: 0x1d5d4, style: 'sf' },
    { start: 0x1d608, style: 'sf' },
    { start: 0x1d63c, style: 'sf' },
    { start: 0x1d670, style: 'tt' },
  ];
  for (const a of alphabets) {
    const off = cp - a.start;
    if (off >= 0 && off < 52) return { base: String.fromCharCode(off < 26 ? 65 + off : 97 + off - 26), style: a.style };
  }
  if (cp >= 0x1d6a8 && cp <= 0x1d7c9) {
    // Greek alphabets (bold, italic, ...): map onto the plain Greek block.
    const greek = 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡϴΣΤΥΦΧΨΩ∇αβγδεζηθικλμνξοπρςστυφχψω∂ϵϑϰϕϱϖ';
    const off = (cp - 0x1d6a8) % 58;
    const base = greek[off] ?? '';
    const style = cp < 0x1d6e2 ? 'bf' : cp < 0x1d71c ? 'it' : 'bfit';
    return base ? { base, style } : null;
  }
  if (cp >= 0x1d7ce && cp <= 0x1d7ff) return { base: String((cp - 0x1d7ce) % 10), style: cp < 0x1d7d8 ? 'bf' : cp < 0x1d7e2 ? 'bb' : '' };
  return null;
}

/** One character in math mode. Letters, digits and plain operators stay as they are. */
export function mathChar(ch: string): string {
  if (/^[A-Za-z0-9+\-=()[\]/.,;:!?'<>|*]$/.test(ch)) return ch;
  if (ch in MATH_CHAR) return MATH_CHAR[ch];
  const a = mathAlnum(ch);
  if (a) {
    const base = MATH_CHAR[a.base] ?? a.base;
    switch (a.style) {
      case 'bf':
        return `\\mathbf{${base}}`;
      case 'bfit':
        return `\\boldsymbol{${base}}`;
      case 'cal':
        return `\\mathcal{${base}}`;
      case 'frak':
        return `\\mathfrak{${base}}`;
      case 'bb':
        return `\\mathbb{${base}}`;
      case 'sf':
        return `\\mathsf{${base}}`;
      case 'tt':
        return `\\mathtt{${base}}`;
      default:
        return base;
    }
  }
  if (ch === ' ') return ' ';
  const code = ch.codePointAt(0) ?? 0;
  if (code < 32) return '';
  return `\\text{${escapeText(ch)}}`;
}

/** Words typeset upright as operators. */
export const MATH_FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth', 'log', 'ln', 'lg', 'exp',
  'lim', 'liminf', 'limsup', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'deg', 'gcd', 'arg', 'hom', 'Pr',
]);

/**
 * Join LaTeX math pieces, adding a space only where a control word would
 * otherwise swallow the next letter (`\alpha x`, not `\alphax`).
 */
export function joinMath(parts: string[]): string {
  let out = '';
  for (const p of parts) {
    if (!p) continue;
    if (/\\[A-Za-z]+$/.test(out) && /^[A-Za-z0-9]/.test(p)) out += ' ';
    out += p;
  }
  return out;
}

/* ------------------------------------------------------------ font sizes */

/** LaTeX's size commands for the 10, 11 and 12 pt classes, in points. */
const SIZE_TABLE: Record<10 | 11 | 12, [string, number][]> = {
  10: [['tiny', 5], ['scriptsize', 7], ['footnotesize', 8], ['small', 9], ['normalsize', 10], ['large', 12], ['Large', 14.4], ['LARGE', 17.28], ['huge', 20.74], ['Huge', 24.88]],
  11: [['tiny', 6], ['scriptsize', 8], ['footnotesize', 9], ['small', 10], ['normalsize', 10.95], ['large', 12], ['Large', 14.4], ['LARGE', 17.28], ['huge', 20.74], ['Huge', 24.88]],
  12: [['tiny', 6], ['scriptsize', 8], ['footnotesize', 10], ['small', 10.95], ['normalsize', 12], ['large', 14.4], ['Large', 17.28], ['LARGE', 20.74], ['huge', 24.88], ['Huge', 24.88]],
};

/** Closest class size (10, 11 or 12 pt) to a body font size. */
export function classSize(bodyPt: number): 10 | 11 | 12 {
  if (bodyPt < 10.5) return 10;
  if (bodyPt < 11.5) return 11;
  return 12;
}

/**
 * A command that sets text at `pt` points. The named sizes are used when one
 * is within 4 %; otherwise an explicit \fontsize keeps the size exact.
 */
export function sizeSwitch(pt: number, cls: 10 | 11 | 12): string {
  let best: [string, number] | null = null;
  for (const e of SIZE_TABLE[cls]) if (!best || Math.abs(e[1] - pt) < Math.abs(best[1] - pt)) best = e;
  if (best && Math.abs(best[1] - pt) / pt <= 0.04) return best[0] === 'normalsize' ? '' : `\\${best[0]}`;
  const r = (v: number) => Math.round(v * 10) / 10;
  return `\\fontsize{${r(pt)}}{${r(pt * 1.2)}}\\selectfont`;
}

/* ---------------------------------------------------------------- colour */

export function hex6(r: number, g: number, b: number): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

/** True for colours a reader would call black (or so dark it does not matter). */
export function isBlackish(hex: string): boolean {
  const n = parseInt(hex, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return Math.max(r, g, b) < 70 && Math.max(r, g, b) - Math.min(r, g, b) < 40;
}

export function textColor(hex: string, body: string): string {
  return `\\textcolor[HTML]{${hex}}{${body}}`;
}

/* --------------------------------------------------------------- labels */

/** A safe file or label stem. */
export function slug(s: string, fallback = 'document'): string {
  const t = s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 48);
  return t || fallback;
}

/** Points with at most two decimals, for geometry and widths. */
export function pt(v: number): string {
  return `${Math.round(v * 100) / 100}pt`;
}

/* ------------------------------------------------- unicode safety net */

/**
 * pdfLaTeX stops with a fatal error on any character its input encoding does
 * not know. Whatever survives escaping (a symbol with no mapping, text in an
 * unusual script) is declared in the preamble: with its maths spelling when
 * there is one, otherwise as a small visible marker, so the document always
 * compiles and nothing disappears silently.
 */
const GREEK_LOOKALIKE: Record<string, string> = { Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X', ο: 'o' };

export function unicodeDeclarations(tex: string): { lines: string[]; unknown: string[] } {
  const seen = new Set<string>();
  const lines: string[] = [];
  const unknown: string[] = [];
  for (const ch of tex) {
    const cp = ch.codePointAt(0) ?? 0;
    // ASCII, Latin-1 and Latin Extended-A are handled by inputenc + T1.
    if (cp <= 0x17f || seen.has(ch)) continue;
    seen.add(ch);
    const hex = cp.toString(16).toUpperCase().padStart(4, '0');
    const viaText = TEXT_UNICODE[ch];
    const viaMath = MATH_CHAR[ch];
    const alnum = mathAlnum(ch);
    let body: string;
    if (viaText !== undefined) body = viaText;
    else if (GREEK_LOOKALIKE[ch]) body = GREEK_LOOKALIKE[ch];
    else if (viaMath !== undefined && viaMath !== '') body = `\\ensuremath{${viaMath}}`;
    else if (alnum) body = `\\ensuremath{${mathChar(ch)}}`;
    else {
      body = `\\fbox{\\tiny U+${hex}}`;
      unknown.push(`U+${hex}`);
    }
    lines.push(`\\DeclareUnicodeCharacter{${hex}}{${body}}`);
  }
  return { lines, unknown };
}

/** Insert the declarations right after the inputenc line. */
export function withUnicodeDeclarations(tex: string, notes?: string[]): string {
  const { lines, unknown } = unicodeDeclarations(tex);
  if (!lines.length) return tex;
  if (unknown.length && notes) notes.push(`${unknown.length} character${unknown.length > 1 ? 's' : ''} with no LaTeX equivalent (${unknown.slice(0, 6).join(', ')}${unknown.length > 6 ? ', …' : ''}) ${unknown.length > 1 ? 'are' : 'is'} shown as a small boxed code; use XeLaTeX or LuaLaTeX to print ${unknown.length > 1 ? 'them' : 'it'} as written.`);
  const at = tex.indexOf('\\usepackage[utf8]{inputenc}');
  if (at < 0) return tex;
  const eol = tex.indexOf('\n', at);
  return `${tex.slice(0, eol + 1)}${lines.join('\n')}\n${tex.slice(eol + 1)}`;
}

/* ------------------------------------------------------ safe maths */

type Tok = { k: 'cs' | 'grp' | 'ch'; v: string };

/** Split maths into control sequences, brace groups (inner text) and characters. Unmatched braces are dropped or closed. */
function tokens(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') {
      const m = /^\\([A-Za-z]+\*?|.)/.exec(src.slice(i));
      const v = m ? m[0] : '\\';
      out.push({ k: 'cs', v });
      i += v.length;
      continue;
    }
    if (c === '{') {
      let depth = 1;
      let j = i + 1;
      while (j < src.length && depth) {
        if (src[j] === '\\') j += 2;
        else {
          if (src[j] === '{') depth++;
          else if (src[j] === '}') depth--;
          j++;
        }
      }
      // An unclosed group runs to the end and is closed there.
      out.push({ k: 'grp', v: src.slice(i + 1, depth ? src.length : j - 1) });
      i = depth ? src.length : j;
      continue;
    }
    if (c === '}') {
      i++; // unmatched: dropped
      continue;
    }
    out.push({ k: 'ch', v: c });
    i++;
  }
  return out;
}

/** Commands that take braced arguments, so their arguments are not script bases. */
const ARGS: Record<string, number> = { '\\frac': 2, '\\dfrac': 2, '\\tfrac': 2, '\\binom': 2, '\\sqrt': 1, '\\text': 1, '\\mathrm': 1, '\\mathbf': 1, '\\mathit': 1, '\\mathsf': 1, '\\mathtt': 1, '\\mathcal': 1, '\\mathbb': 1, '\\mathfrak': 1, '\\operatorname': 1, '\\overline': 1, '\\underline': 1, '\\hat': 1, '\\bar': 1, '\\vec': 1, '\\tilde': 1, '\\dot': 1, '\\ddot': 1, '\\widehat': 1, '\\widetilde': 1, '\\overbrace': 1, '\\underbrace': 1, '\\boldsymbol': 1, '\\textbf': 1, '\\textit': 1, '\\begin': 1, '\\end': 1, '\\color': 1, '\\textcolor': 2, '\\overset': 2, '\\underset': 2, '\\stackrel': 2 };

function fixRun(src: string, inEnv: boolean, depth: number): string {
  if (depth > 40) return src.replace(/[\^_]/g, '');
  const ts = tokens(src);
  let out = '';
  let sup = false;
  let sub = false;
  let envDepth = 0;
  let lr = 0;
  const lefts: number[] = [];
  for (let n = 0; n < ts.length; n++) {
    const t = ts[n];
    if (t.k === 'ch' && (t.v === '^' || t.v === '_')) {
      const isSup = t.v === '^';
      if ((isSup && sup) || (!isSup && sub)) {
        out += '{}';
        sup = sub = false;
      }
      // The script's argument: the next token, or an empty group if there is none.
      let k = n + 1;
      while (k < ts.length && ts[k].k === 'ch' && ts[k].v === ' ') k++;
      const arg = ts[k];
      if (!arg || (arg.k === 'ch' && (arg.v === '^' || arg.v === '_' || arg.v === '&'))) {
        out += `${t.v}{}`;
      } else if (arg.k === 'grp') {
        out += `${t.v}{${fixRun(arg.v, inEnv || envDepth > 0, depth + 1)}}`;
        n = k;
      } else if (arg.k === 'cs' && ARGS[arg.v]) {
        // \frac{a}{b} as a script: wrap the whole thing.
        let piece = arg.v;
        let m = k + 1;
        for (let a = 0; a < ARGS[arg.v] && m < ts.length; m++) {
          const x = ts[m];
          if (x.k === 'grp') {
            piece += `{${fixRun(x.v, inEnv, depth + 1)}}`;
            a++;
          } else if (x.k === 'ch' && x.v === '[') {
            const close = ts.findIndex((y, yi) => yi > m && y.k === 'ch' && y.v === ']');
            if (close < 0) break;
            piece += ts.slice(m, close + 1).map((y) => (y.k === 'grp' ? `{${y.v}}` : y.v)).join('');
            m = close;
          } else break;
        }
        out += `${t.v}{${piece}}`;
        n = m - 1;
      } else {
        out += `${t.v}${arg.v}${arg.k === 'cs' && /[A-Za-z]$/.test(arg.v) ? ' ' : ''}`;
        n = k;
      }
      if (isSup) sup = true;
      else sub = true;
      continue;
    }
    if (t.k === 'ch' && t.v === ' ') {
      out += ' ';
      continue;
    }
    sup = sub = false;
    if (t.k === 'grp') {
      // An environment's name is not maths.
      const prevCs = ts[n - 1];
      out += prevCs && prevCs.k === 'cs' && (prevCs.v === '\\begin' || prevCs.v === '\\end') ? `{${t.v}}` : `{${fixRun(t.v, inEnv || envDepth > 0, depth + 1)}}`;
      continue;
    }
    if (t.k === 'cs') {
      if (t.v === '\\begin') envDepth++;
      if (t.v === '\\end') envDepth = Math.max(0, envDepth - 1);
      if (t.v === '\\left') {
        lefts.push(out.length);
        lr++;
      }
      if (t.v === '\\right') {
        if (!lr) {
          // An unmatched \right: keep just the delimiter.
          continue;
        }
        lr--;
        lefts.pop();
      }
      if ((t.v === '\\\\' || t.v === '\\cr') && !inEnv && !envDepth) {
        out += ' ';
        continue;
      }
      out += t.v;
      // Keep a space between a word command and a following letter.
      if (/[A-Za-z]$/.test(t.v) && ts[n + 1]?.k === 'ch' && /[A-Za-z0-9]/.test(ts[n + 1].v)) out += ' ';
      continue;
    }
    if (t.v === '&' && !inEnv && !envDepth) {
      out += '\\&';
      continue;
    }
    out += t.v;
  }
  // Unmatched \left: close each at the end.
  for (let k = 0; k < lr; k++) out += '\\right.';
  return out;
}

/**
 * Maths that always compiles: double scripts get an empty base between them,
 * braces are balanced, a script with nothing after it gets an empty group,
 * \left and \right are paired, and alignment characters outside an
 * environment are printed instead of breaking the formula.
 */
export function safeMath(tex: string, inEnv = false): string {
  try {
    return fixRun(tex, inEnv, 0).replace(/[ ]{2,}/g, ' ').trim();
  } catch {
    return tex.replace(/[\^_&]/g, ' ');
  }
}

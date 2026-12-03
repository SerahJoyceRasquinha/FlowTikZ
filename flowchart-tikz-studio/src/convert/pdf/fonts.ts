import type { FontFamily, FontInfo } from './types';

/**
 * What a font's name says about it. PDF fonts carry their PostScript names
 * ("ABCDEF+CMBX10", "Calibri-BoldItalic", "TimesNewRomanPS-ItalicMT"), which
 * is enough to tell weight, slant, maths fonts and the family.
 */

export function cleanFontName(raw: string): string {
  return (raw || '').replace(/^[A-Z]{6}\+/, '').trim();
}

export function classifyFont(raw: string): FontInfo {
  const name = cleanFontName(raw);
  const n = name.replace(/[\s_]/g, '');
  const cm = /^(CM|SF|EC|TC|LM|lm)/.test(n) || /^(rm-)?lmr/i.test(n);

  let math: FontInfo['math'] = 'none';
  if (/^(CMMI|CMMIB|LMMathItalic|lmmi|EUR|rmmi)/i.test(n)) math = 'letters';
  else if (/^(CMSY|CMBSY|LMMathSymbols|lmsy|MSAM|MSBM|RSFS|EUFM|EUSM|wasy|stmary)/i.test(n)) math = 'symbols';
  else if (/^(CMEX|LMMathExtension|lmex|esint)/i.test(n)) math = 'ext';
  else if (/Math|STIX|XITS|Asana|OpenSymbol|^Symbol(MT)?$|^Euclid/i.test(n)) math = 'unicode';

  const bold = /Bold|Black|Heavy|Semibold|SemiBold|Demi|ExtraBold|^CMBX|^CMB\d|^SFBX|^ECBX|^CMMIB|^CMBSY|BX\d|[-,]B$|-BdIt|-Bd\b/.test(n);
  const italic = math === 'none' && /Italic|Oblique|Ital|^CMTI|^CMSL|^SFTI|^SFSL|^ECTI|^ECSL|^CMBXTI|^CMBXSL|^CMSSI|^CMITT|It$|-It\b|BdIt|ItalicMT|Slanted/.test(n);
  const mono = /Courier|Mono|^CMTT|^CMSLTT|^CMITT|^SFTT|^ECTT|Consolas|Menlo|Inconsolata|Cousine|SourceCode|FiraCode|LucidaConsole|^lmtt/i.test(n);
  const smallCaps = /^CMCSC|^SFCC|SmallCaps|-SC\b|SC\d|Caps/i.test(n);

  let family: FontFamily = 'other';
  if (/^(CM|SF|EC|TC)/.test(n)) family = 'cm';
  else if (/^LM|^lm/i.test(n)) family = 'lm';
  else if (/Times|NimbusRom|TeXGyreTermes|LiberationSerif|Tinos|^ptm|^utm|STIXTwoText|STIXGeneral|Termes/i.test(n)) family = 'times';
  else if (/Helvetica|NimbusSan|TeXGyreHeros|^phv|^uhv|Heros/i.test(n)) family = 'helvetica';
  else if (/Arial|LiberationSans|Arimo/i.test(n)) family = 'arial';
  else if (/Courier|NimbusMono|Cousine|LiberationMono/i.test(n)) family = 'courier';
  else if (/Calibri|Carlito/i.test(n)) family = 'calibri';
  else if (/Cambria|Caladea/i.test(n)) family = 'cambria';
  else if (/Georgia|Gelasio/i.test(n)) family = 'georgia';
  else if (/Garamond/i.test(n)) family = 'garamond';
  else if (/Palatino|Palladio|Pagella|^ppl/i.test(n)) family = 'palatino';

  const sans =
    /Sans|Helvetica|Arial|Calibri|Carlito|Verdana|Tahoma|Segoe|Roboto|OpenSans|Lato|Inter|Gill|Futura|Ubuntu|Fira|Heros|^CMSS|^SFSS|LMSans|Aptos|Montserrat|Poppins|Nunito|DejaVuSans|Noto ?Sans/i.test(n) &&
    !/Serif/i.test(n);
  return { name, bold, italic, mono, serif: !sans && !mono, math, family: cm && family === 'other' ? 'cm' : family, smallCaps };
}

/* --------------------------------------------------------------- CMEX */

/**
 * The TeX extension font (OMX encoding) has no Unicode mapping in most PDFs,
 * so its characters arrive as their codes. This is what each code draws.
 * `size` is 0 for text style, 1..4 for \big..\Bigg and 5 for display operators.
 */
export interface CmexGlyph {
  sym: string;
  kind: 'op' | 'delim' | 'radical' | 'accent' | 'piece';
  size: number;
  side?: 'l' | 'r';
  /** Height above and depth below the baseline, in em. */
  height: number;
  depth: number;
}

const DELIMS: [string, 'l' | 'r'][] = [
  ['(', 'l'], [')', 'r'], ['[', 'l'], [']', 'r'], ['\\lfloor', 'l'], ['\\rfloor', 'r'], ['\\lceil', 'l'], ['\\rceil', 'r'],
  ['\\{', 'l'], ['\\}', 'r'], ['\\langle', 'l'], ['\\rangle', 'r'], ['|', 'l'], ['\\|', 'l'], ['/', 'l'], ['\\backslash', 'l'],
];

export function cmexGlyph(code: number): CmexGlyph | null {
  // \big delimiters: 0x00-0x0F; \Big: 0x10-0x11, 0x2E-0x2F...; \bigg: 0x12-0x1F; \Bigg: 0x20-0x2D
  if (code >= 0x00 && code <= 0x0f) {
    const [sym, side] = DELIMS[code];
    return { sym, kind: 'delim', size: 1, side, height: 0.04, depth: 1.16 };
  }
  if (code === 0x10 || code === 0x11) return { sym: code === 0x10 ? '(' : ')', kind: 'delim', size: 2, side: code === 0x10 ? 'l' : 'r', height: 0.04, depth: 1.76 };
  if (code >= 0x12 && code <= 0x1f) {
    const idx = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14, 15][code - 0x12] ?? 0;
    const [sym, side] = DELIMS[idx];
    return { sym, kind: 'delim', size: 3, side, height: 0.04, depth: 2.36 };
  }
  if (code >= 0x20 && code <= 0x2d) {
    const idx = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14, 15][code - 0x20] ?? 0;
    const [sym, side] = DELIMS[idx];
    return { sym, kind: 'delim', size: 4, side, height: 0.04, depth: 2.96 };
  }
  if (code === 0x2e || code === 0x2f) return { sym: code === 0x2e ? '/' : '\\backslash', kind: 'delim', size: 2, side: 'l', height: 0.04, depth: 1.76 };
  if (code >= 0x30 && code <= 0x43) {
    // Pieces of extensible delimiters: top, bottom, extension.
    const map: Record<number, [string, 'l' | 'r']> = {
      0x30: ['(', 'l'], 0x31: [')', 'r'], 0x32: ['[', 'l'], 0x33: [']', 'r'], 0x34: ['[', 'l'], 0x35: [']', 'r'], 0x36: ['[', 'l'], 0x37: [']', 'r'],
      0x38: ['\\{', 'l'], 0x39: ['\\}', 'r'], 0x3a: ['\\{', 'l'], 0x3b: ['\\}', 'r'], 0x3c: ['\\{', 'l'], 0x3d: ['\\}', 'r'], 0x3e: ['\\{', 'l'], 0x3f: ['|', 'l'],
      0x40: ['(', 'l'], 0x41: [')', 'r'], 0x42: ['(', 'l'], 0x43: [')', 'r'],
    };
    const [sym, side] = map[code];
    return { sym, kind: 'piece', size: 4, side, height: 0, depth: 1.8 };
  }
  if (code === 0x44 || code === 0x45) return { sym: code === 0x44 ? '\\langle' : '\\rangle', kind: 'delim', size: 4, side: code === 0x44 ? 'l' : 'r', height: 0.04, depth: 2.96 };
  const ops: Record<number, string> = {
    0x46: '\\bigsqcup', 0x48: '\\oint', 0x4a: '\\bigodot', 0x4c: '\\bigoplus', 0x4e: '\\bigotimes', 0x50: '\\sum', 0x51: '\\prod', 0x52: '\\int',
    0x53: '\\bigcup', 0x54: '\\bigcap', 0x55: '\\biguplus', 0x56: '\\bigwedge', 0x57: '\\bigvee', 0x60: '\\coprod',
  };
  if (code >= 0x46 && code <= 0x61) {
    // Even codes 0x46-0x4F are text size, odd display; 0x50-0x57 text, 0x58-0x5F display; 0x60 text, 0x61 display.
    let base = code;
    let display = false;
    if (code >= 0x46 && code <= 0x4f) {
      display = (code - 0x46) % 2 === 1;
      base = display ? code - 1 : code;
    } else if (code >= 0x58 && code <= 0x5f) {
      display = true;
      base = code - 8;
    } else if (code === 0x61) {
      display = true;
      base = 0x60;
    }
    const sym = ops[base];
    if (!sym) return null;
    const isInt = sym === '\\int' || sym === '\\oint';
    return { sym, kind: 'op', size: display ? 5 : 0, height: display ? 0.1 : 0, depth: display ? (isInt ? 2.22 : 1.4) : isInt ? 1.11 : 1.0 };
  }
  if (code >= 0x62 && code <= 0x67) {
    const acc = ['\\widehat', '\\widehat', '\\widehat', '\\widetilde', '\\widetilde', '\\widetilde'][code - 0x62];
    return { sym: acc, kind: 'accent', size: 0, height: 0.75, depth: 0 };
  }
  if (code >= 0x68 && code <= 0x6f) {
    const [sym, side] = DELIMS[[2, 3, 4, 5, 6, 7, 8, 9][code - 0x68]];
    return { sym, kind: 'delim', size: 2, side, height: 0.04, depth: 1.76 };
  }
  if (code >= 0x70 && code <= 0x76) {
    const depth = [1.16, 1.76, 2.36, 2.96, 1.8, 0.6, 0.6][code - 0x70];
    return { sym: '\\sqrt', kind: 'radical', size: code - 0x70, height: 0.04, depth };
  }
  return null;
}

/** The character codes pdf.js reports when a font has no Unicode mapping. */
export function charCodes(str: string): number[] {
  return Array.from(str).map((c) => c.codePointAt(0) ?? 0);
}

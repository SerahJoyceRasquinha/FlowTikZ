import { cmexGlyph } from './fonts';
import type { TextRun } from './types';
import { MATH_FUNCTIONS, escapeText, joinMath, mathChar, safeMath } from '../tex';

/**
 * Rebuilds LaTeX from the way a formula is laid out on the page.
 *
 * A typeset formula is glyphs at positions plus a few drawn rules (fraction
 * bars, radical overlines). The structure is recovered geometrically:
 * radicals take what sits under their overline, fraction bars split what is
 * above from what is below, big operators take the small glyphs stacked over
 * and under them, and on the remaining row anything smaller and raised or
 * lowered against the main baseline becomes a superscript or subscript. Each
 * part is laid out the same way, recursively.
 */

export interface HRule {
  x1: number;
  x2: number;
  /** Centre line. */
  y: number;
  th: number;
}

type Kind = 'ord' | 'bigop' | 'int' | 'rel' | 'bin' | 'open' | 'close' | 'punct' | 'radical' | 'composite' | 'word';

interface Atom {
  tex: string;
  x: number;
  w: number;
  /** Baseline, or null for built pieces (fractions, roots) that sit on the row. */
  y: number | null;
  size: number;
  top: number;
  bottom: number;
  kind: Kind;
  /** Upright letter from a text font (candidate for a function name or \mathrm). */
  upright?: string;
  /** A big operator in its text size (\\textstyle), set in a display. */
  textOp?: boolean;
  /** For radicals: its height in em, to judge what the overline covers. */
  depth?: number;
  /** For delimiters: the bare symbol ("[", "\\{"), and whether it is a piece of an extensible one. */
  delim?: string;
  piece?: boolean;
  /** Built from stacked pieces: its size is set by its content (\left, \right). */
  tall?: boolean;
}

export interface MathResult {
  tex: string;
  /** 0..1: how sure the reconstruction is (unknown glyphs lower it). */
  confidence: number;
}

const REL = new Set(['=', '<', '>', '\\leq', '\\geq', '\\neq', '\\approx', '\\equiv', '\\sim', '\\simeq', '\\cong', '\\propto', '\\in', '\\notin', '\\subset', '\\supset', '\\subseteq', '\\supseteq', '\\rightarrow', '\\leftarrow', '\\Rightarrow', '\\Leftrightarrow', '\\leftrightarrow', '\\mapsto', '\\ll', '\\gg', '\\to']);
const BIN = new Set(['+', '-', '\\pm', '\\mp', '\\times', '\\div', '\\cdot', '\\ast', '\\circ', '\\cup', '\\cap', '\\wedge', '\\vee', '\\oplus', '\\otimes', '\\setminus', '\\bullet']);
const OPEN = new Set(['(', '[', '\\{', '\\langle', '\\lfloor', '\\lceil']);
const CLOSE = new Set([')', ']', '\\}', '\\rangle', '\\rfloor', '\\rceil']);
const BIG_OPS = new Set(['\\sum', '\\prod', '\\coprod', '\\bigcup', '\\bigcap', '\\bigvee', '\\bigwedge', '\\bigoplus', '\\bigotimes', '\\bigodot', '\\bigsqcup', '\\biguplus']);
const INTS = new Set(['\\int', '\\iint', '\\iiint', '\\oint']);

/** Italic corrections of Computer Modern maths italic (cmmi10), in em. */
const ITALIC_CORRECTION: Record<string, number> = {
  B: 0.05, C: 0.072, D: 0.028, E: 0.058, F: 0.139, H: 0.081, I: 0.078, J: 0.096, K: 0.072, M: 0.109, N: 0.109, O: 0.028, P: 0.139, R: 0.008, S: 0.058, T: 0.139, U: 0.109, V: 0.222, W: 0.139, X: 0.078, Y: 0.222, Z: 0.072,
  f: 0.108, g: 0.036, j: 0.057, l: 0.02, q: 0.036, r: 0.028, v: 0.036, w: 0.027, y: 0.036, z: 0.044,
  β: 0.053, γ: 0.056, δ: 0.038, ζ: 0.074, η: 0.036, θ: 0.028, ν: 0.064, ξ: 0.046, π: 0.036, σ: 0.036, τ: 0.113, υ: 0.036, ψ: 0.036, ω: 0.036,
  Γ: 0.139, Θ: 0.028, Ξ: 0.076, Π: 0.081, Σ: 0.058, Υ: 0.139, Ψ: 0.11, Ω: 0.05,
};

/** The LaTeX spacing commands that add up to `em` of space. */
function spaceFor(em: number, afterOp: boolean): string {
  let out = '';
  let rest = em;
  while (rest > 1.85) {
    out += '\\qquad ';
    rest -= 2;
  }
  if (rest > 0.9) {
    out += '\\quad ';
    rest -= 1;
  }
  const small: [number, string][] = [[0, ''], [1 / 6, '\\,'], [2 / 9, '\\:'], [5 / 18, '\\;'], [1 / 3, '\\ '], [1 / 2, '\\ \\,'], [5 / 9, '\\;\\;'], [2 / 3, '\\ \\ '], [5 / 6, '\\ \\ \\,']];
  const best = small.reduce((p, q) => (Math.abs(q[0] - rest) < Math.abs(p[0] - rest) ? q : p));
  if (afterOp && !out && best[0] < 0.3) return '';
  return out + best[1];
}

const LIMIT_WORDS = new Set(['min', 'max', 'lim', 'sup', 'inf', 'liminf', 'limsup', 'det', 'Pr', 'gcd']);

const BIG_SIZE = ['', '\\big', '\\Big', '\\bigg', '\\Bigg'];

let unknown = 0;
/** The formula being rebuilt is a display (text-size operators in it were asked for). */
let displayMode = false;
/** Size of the formula's main symbols (to tell a \\tfrac in a display). */
let rootSize = 10;
let rootBaselines: number[] = [];
let total = 0;

/** One run, split into one atom per character (widths shared out evenly). */
function atomsOfRun(r: TextRun): Atom[] {
  const out: Atom[] = [];
  const chars = Array.from(r.str);
  const codes = r.codes ?? [];
  const n = chars.length || 1;
  const adv = r.adv && r.adv.length === chars.length ? r.adv : chars.map(() => 1 / n);
  let acc = 0;
  chars.forEach((ch, idx) => {
    const x = r.x + acc * r.w;
    const cw = adv[idx] * r.w;
    acc += adv[idx];
    if (!ch.trim()) return;
    total++;
    const base: Omit<Atom, 'tex' | 'kind'> = { x, w: cw, y: r.y, size: r.size, top: r.y - r.size * 0.7, bottom: r.y + r.size * 0.2 };
    const code = codes[idx] ?? ch.codePointAt(0) ?? 0;
    // Variation selectors (U+FE00-FE0F) only pick a glyph size.
    if (code >= 0xfe00 && code <= 0xfe0f) {
      total--;
      return;
    }
    if (r.font.math === 'ext' && code >= 0x80 && code < 0xe000) {
      // A Unicode maths extension font (Latin Modern Math's Type 1 cuts): real
      // characters, hanging below their baseline like the TeX extension font.
      const tex = mathChar(String.fromCodePoint(code));
      const isOp = BIG_OPS.has(tex) || INTS.has(tex);
      const isDelim = OPEN.has(tex) || CLOSE.has(tex);
      out.push({ ...base, tex, kind: isOp ? (INTS.has(tex) ? 'int' : 'bigop') : isDelim ? (OPEN.has(tex) ? 'open' : 'close') : 'ord', top: r.y, bottom: r.y + r.size * (INTS.has(tex) ? 1.11 : 1.0), y: null, w: Math.max(cw, r.size * 0.9), delim: isDelim ? tex : undefined });
      return;
    }
    if (r.font.math === 'ext') {
      const g = cmexGlyph(code);
      if (!g) {
        unknown++;
        return;
      }
      const top = r.y - g.height * r.size;
      const bottom = r.y + g.depth * r.size;
      if (g.kind === 'op') out.push({ ...base, tex: g.sym, kind: INTS.has(g.sym) ? 'int' : 'bigop', top, bottom, y: null, textOp: g.size === 0 });
      else if (g.kind === 'radical') out.push({ ...base, tex: '\\sqrt', kind: 'radical', top, bottom, y: null, depth: g.depth });
      else if (g.kind === 'delim' || g.kind === 'piece') {
        const big = BIG_SIZE[Math.min(4, Math.max(1, g.size))];
        const lr = OPEN.has(g.sym) ? 'l' : CLOSE.has(g.sym) ? 'r' : '';
        const tex = g.kind === 'piece' ? `\\Bigg${lr}${g.sym}` : `${big}${lr}${g.sym}`;
        out.push({ ...base, tex, kind: lr === 'l' ? 'open' : lr === 'r' ? 'close' : 'ord', top, bottom, y: null, delim: g.sym, piece: g.kind === 'piece' });
      } else out.push({ ...base, tex: g.sym, kind: 'ord', top, bottom, y: null });
      return;
    }
    if (ch === '√') {
      // TeX's radical (cmsy "p", and its Type 1 versions) has height 0.04 em and
      // depth 0.96 em: it hangs below its baseline, top level with the overline.
      // Other fonts draw it standing on the baseline.
      const tex = r.font.family === 'cm' || r.font.family === 'lm' || r.font.math === 'symbols';
      out.push({ ...base, tex: '\\sqrt', kind: 'radical', top: tex ? r.y - r.size * 0.04 : r.y - r.size * 0.85, bottom: tex ? r.y + r.size * 0.96 : r.y + r.size * 0.25, y: null, depth: 1 });
      return;
    }
    // The capitals of TeX's maths symbol font are its calligraphic alphabet.
    // TeX adds a maths italic letter's italic correction to its width.
    if (r.font.math === 'letters' && (r.font.family === 'cm' || r.font.family === 'lm' || /^(cmmi|lmmathitalic)/i.test(r.font.name))) base.w += (ITALIC_CORRECTION[ch] ?? 0) * r.size;
    const tex = /^[A-Z]$/.test(ch) && r.font.math === 'symbols' && /^(cmsy|lmsy|lmmathsymbols)/i.test(r.font.name) ? `\\mathcal{${ch}}` : mathChar(ch);
    if (tex.startsWith('\\text{')) unknown += 0.5;
    let kind: Kind = 'ord';
    if (REL.has(tex)) kind = 'rel';
    else if (BIN.has(tex)) kind = 'bin';
    else if (OPEN.has(tex)) kind = 'open';
    else if (CLOSE.has(tex)) kind = 'close';
    else if (tex === ',' || tex === ';' || tex === '.') kind = 'punct';
    else if (BIG_OPS.has(tex)) kind = 'bigop';
    else if (INTS.has(tex)) kind = 'int';
    const a: Atom = { ...base, tex, kind };
    if (kind === 'bigop' || kind === 'int') {
      // Unicode big operators sit on the baseline but reach above and below it.
      a.top = r.y - r.size * 0.95;
      a.bottom = r.y + r.size * 0.3;
    }
    // Letters set in an upright text font (not a maths italic) may be part of a word.
    if (/^[A-Za-z]$/.test(ch) && r.font.math === 'none' && !r.font.italic) a.upright = ch;
    if (/^[A-Za-z]$/.test(ch) && r.font.math === 'unicode') {
      // Unicode maths fonts write italic variables as plain letters only when upright.
      a.upright = ch;
    }
    out.push(a);
  });
  return out;
}

const cx = (a: Atom) => a.x + a.w / 2;
const cy = (a: Atom) => (a.top + a.bottom) / 2;

const ACCENT = /^\\(hat|vec|tilde|dot|ddot|check|breve|bar)\{\}$/;

/** Arrows TeX builds from two glyphs pushed together (\joinrel). */
const JOINED: Record<string, string> = {
  '\\Leftarrow|\\Rightarrow': '\\Longleftrightarrow',
  '\\leftarrow|\\rightarrow': '\\longleftrightarrow',
  '=|\\Rightarrow': '\\Longrightarrow',
  '\\Leftarrow|=': '\\Longleftarrow',
  '-|\\rightarrow': '\\longrightarrow',
  '\\leftarrow|-': '\\longleftarrow',
};
const NEGATED: Record<string, string> = { '=': '\\neq', '\\in': '\\notin', '\\equiv': '\\not\\equiv', '<': '\\not<', '>': '\\not>', '\\leq': '\\not\\leq', '\\geq': '\\not\\geq', '\\subset': '\\not\\subset', '\\sim': '\\not\\sim', '\\approx': '\\not\\approx' };

/**
 * Symbols TeX draws as two glyphs on top of each other or pushed together:
 * a relation with a slash through it (\neq, \notin), the long arrows and
 * \iff, an accent over its letter (\hat c), and \| drawn as a pair of
 * "parallel" glyphs around a norm.
 */
function combine(atoms: Atom[]): Atom[] {
  const out = atoms.slice().sort((a, b) => a.x - b.x);
  const S = (() => {
    const s = out.filter((a) => a.y !== null).map((a) => a.size).sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)] ?? 10;
  })();
  const overlaps = (a: Atom, b: Atom) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > Math.min(a.w, b.w) * 0.3;
  // Negations: a slash (the \not glyph, or "/" for \notin) over a relation.
  for (const n of out.filter((a) => a.tex === '\\not' || a.tex === '/')) {
    if (!out.includes(n)) continue;
    // TeX's \\not glyph has no width: it sits where the relation starts.
    const rel = out.find((a) => a !== n && a.kind === 'rel' && (overlaps(a, n) || (n.tex === '\\not' && n.x >= a.x - S * 0.15 && n.x <= a.x + a.w * 0.6)) && a.y !== null && n.y !== null && Math.abs(a.y - n.y) < S * 0.3);
    if (rel) {
      rel.tex = NEGATED[rel.tex] ?? `\\not${rel.tex}`;
      rel.x = Math.min(rel.x, n.x);
      rel.w = Math.max(rel.x + rel.w, n.x + n.w) - rel.x;
      out.splice(out.indexOf(n), 1);
    } else if (n.tex === '\\not') {
      out.splice(out.indexOf(n), 1);
    }
  }
  // Two arrows (or an arrow and a bar) joined into one.
  for (let k = 0; k + 1 < out.length; k++) {
    const a = out[k];
    const b = out[k + 1];
    const joined = JOINED[`${a.tex}|${b.tex}`];
    if (!joined || a.y === null || b.y === null || Math.abs(a.y - b.y) > S * 0.1) continue;
    if (b.x - (a.x + a.w) > S * 0.05) continue;
    const before = out[k - 1];
    const after = out[k + 2];
    // \iff is \Longleftrightarrow with a thick space on each side.
    const wide = before && after && a.x - (before.x + before.w) > S * 0.42 && after.x - (b.x + b.w) > S * 0.42;
    a.tex = joined === '\\Longleftrightarrow' && wide ? '\\iff' : joined;
    a.kind = 'rel';
    a.w = b.x + b.w - a.x;
    out.splice(k + 1, 1);
  }
  // Accents: over the letter they share most of their width with.
  for (const acc of out.filter((a) => ACCENT.test(a.tex))) {
    if (!out.includes(acc)) continue;
    const base = out
      .filter((a) => a !== acc && !ACCENT.test(a.tex) && a.y !== null && acc.y !== null && a.y >= acc.y - S * 0.15 && a.y - acc.y < S * 0.8 && Math.abs(cx(a) - cx(acc)) < Math.max(a.w, acc.w) * 0.8)
      .sort((p, q) => Math.abs(cx(p) - cx(acc)) - Math.abs(cx(q) - cx(acc)))[0];
    if (!base) continue;
    base.tex = acc.tex.replace('{}', `{${base.tex}}`);
    base.upright = undefined;
    base.top = Math.min(base.top, base.y! - base.size * 0.95);
    out.splice(out.indexOf(acc), 1);
  }
  // A norm written with \parallel glyphs (the same glyph as \|).
  const par = out.filter((a) => a.tex === '\\parallel');
  if (par.length >= 2 && par.length % 2 === 0) for (const p of par) p.tex = '\\|', p.kind = 'ord';
  return out;
}

/** Rebuild LaTeX from the runs of one formula and the rules drawn with it. */
export function mathFromRuns(runs: TextRun[], rules: HRule[], display = false): MathResult {
  displayMode = display;
  unknown = 0;
  total = 0;
  const atoms = combine(runs.flatMap(atomsOfRun));
  const sizedAtoms = atoms.filter((a) => a.y !== null);
  rootSize = Math.max(8, ...sizedAtoms.map((a) => a.size));
  // The main line: where the formula starts (a fraction's parts are never first).
  {
    const mains = sizedAtoms.filter((q) => q.size >= rootSize * 0.9).sort((p, q) => p.x - q.x);
    rootBaselines = mains.length ? [mains[0].y as number] : [];
  }
  const rows = splitRows(atoms, rules);
  let tex: string;
  if (rows) {
    const rs = rules.slice();
    const body = rows.map((r) => {
      const b = bounds(r);
      const mine = within(rs, b.x1 - 3, b.x2 + 3, b.y1 - 3, b.y2 + 3);
      for (const m of mine) rs.splice(rs.indexOf(m), 1);
      return layout(r, mine).trim();
    });
    const lefts = rows.map((r) => bounds(r).x1);
    const mids = rows.map((r) => (bounds(r).x1 + bounds(r).x2) / 2);
    const S = Math.max(...atoms.map((a) => a.size), 8);
    const leftAligned = Math.max(...lefts) - Math.min(...lefts) < S * 0.6;
    const centred = Math.max(...mids) - Math.min(...mids) < S * 0.6;
    tex = !leftAligned && centred ? `\\begin{gathered}${body.join(' \\\\ ')}\\end{gathered}` : `\\begin{aligned}${body.map((b) => `&${b}`).join(' \\\\ ')}\\end{aligned}`;
  } else tex = layout(atoms, rules.slice()).trim();
  const confidence = total ? Math.max(0, 1 - unknown / total) : 0;
  // Whatever the layout produced, the formula must compile.
  return { tex: safeMath(tex), confidence };
}

/**
 * Several rows of a display set one under the other with no brace or
 * bracket around them (an optimisation problem with its constraints, a
 * derivation): one row per baseline, unless a fraction bar joins two of
 * them or a tall delimiter reaches over them.
 */
function splitRows(atoms: Atom[], rules: HRule[]): Atom[][] | null {
  const sized = atoms.filter((a) => a.y !== null);
  if (!sized.length) return null;
  const big = Math.max(...sized.map((a) => a.size));
  const S = big;
  const mains = sized.filter((a) => a.size >= big * 0.9);
  const bases = clusters(mains.map((a) => a.y as number), S * 0.9).map((c) => c.reduce((x, y) => x + y, 0) / c.length);
  if (bases.length < 2) return null;
  if (bases.some((b, k) => k > 0 && b - bases[k - 1] < S * 1.6)) return null;
  for (const a of atoms) {
    if (a.y !== null) continue;
    if (bases.filter((b) => a.top < b - S * 0.3 && a.bottom > b + S * 0.05).length >= 2 && a.kind !== 'bigop' && a.kind !== 'int') return null;
  }
  const rowOf = (a: Atom) => {
    const yy = a.y ?? (a.top + a.bottom) / 2 + S * 0.25;
    let best = 0;
    bases.forEach((b, k) => {
      if (Math.abs(yy - b) < Math.abs(yy - bases[best])) best = k;
    });
    return best;
  };
  const rows: Atom[][] = bases.map(() => []);
  for (const a of atoms) rows[rowOf(a)].push(a);
  // A bar with one row's symbols over it and the next row's under it is a fraction.
  for (const ru of rules) {
    const span = (a: Atom) => cx(a) >= ru.x1 - 1 && cx(a) <= ru.x2 + 1;
    for (let k = 0; k + 1 < rows.length; k++) {
      if (ru.y > bases[k] - S * 0.5 && ru.y < bases[k + 1] && rows[k].some((a) => span(a) && a.bottom <= ru.y + S * 0.3) && rows[k + 1].some((a) => span(a) && a.top >= ru.y - S * 0.3)) return null;
    }
  }
  if (rows.some((r) => !r.length)) return null;
  return rows;
}

function within<T extends { x1: number; x2: number; y: number }>(rules: T[], x1: number, x2: number, y1: number, y2: number): T[] {
  return rules.filter((r) => r.x1 >= x1 - 1 && r.x2 <= x2 + 1 && r.y >= y1 - 1 && r.y <= y2 + 1);
}

function bounds(as: Atom[]): { x1: number; x2: number; y1: number; y2: number } {
  return {
    x1: Math.min(...as.map((a) => a.x)),
    x2: Math.max(...as.map((a) => a.x + a.w)),
    y1: Math.min(...as.map((a) => a.top)),
    y2: Math.max(...as.map((a) => a.bottom)),
  };
}

function composite(tex: string, x1: number, x2: number, top: number, bottom: number, size: number): Atom {
  return { tex, x: x1, w: x2 - x1, y: null, size, top, bottom, kind: 'composite' };
}

const MATRIX_ENV: Record<string, string> = { '[': 'bmatrix', '(': 'pmatrix', '|': 'vmatrix', '\\|': 'Vmatrix', '\\{': 'Bmatrix' };
const PAIR: Record<string, string> = { '[': ']', '(': ')', '\\{': '\\}', '|': '|', '\\|': '\\|', '\\langle': '\\rangle', '\\lfloor': '\\rfloor', '\\lceil': '\\rceil' };

/** Split sorted values into clusters wherever the gap exceeds `gap`. */
function clusters(values: number[], gap: number): number[][] {
  const xs = [...values].sort((a, b) => a - b);
  const out: number[][] = [];
  for (const v of xs) {
    const last = out[out.length - 1];
    if (last && v - last[last.length - 1] <= gap) last.push(v);
    else out.push([v]);
  }
  return out;
}

/**
 * Tall delimiters around several rows are a matrix (or a column vector):
 * rows from the baselines, columns from the gaps every row shares. A tall
 * pair around a single row stays a pair of sized delimiters.
 */
function matrices(atoms: Atom[], rules: HRule[]): Atom[] {
  // Extensible delimiters arrive as stacked pieces (top, repeats, bottom, all at
  // one x): join them into one tall delimiter, built with \left ... \right.
  const stacked = atoms.filter((a) => a.delim && a.y === null).sort((a, b) => a.top - b.top);
  for (const p of stacked) {
    if (!atoms.includes(p)) continue;
    const all = [p];
    for (let grew = true; grew; ) {
      grew = false;
      for (const q of stacked) {
        if (all.includes(q) || !atoms.includes(q) || q.delim !== p.delim || Math.abs(q.x - p.x) > Math.max(1.5, p.w * 0.4)) continue;
        const top = Math.min(...all.map((a) => a.top));
        const bottom = Math.max(...all.map((a) => a.bottom));
        if (q.top <= bottom + p.size * 0.6 && q.bottom >= top - p.size * 0.6) {
          all.push(q);
          grew = true;
        }
      }
    }
    if (all.length < 2 && !p.piece) continue;
    const top = Math.min(...all.map((a) => a.top));
    const bottom = Math.max(...all.map((a) => a.bottom));
    atoms = atoms.filter((a) => a === p || !all.includes(a));
    Object.assign(p, { top, bottom, w: Math.max(...all.map((a) => a.w)), tall: true });
  }
  // A bar is a delimiter with no side: in a formula they come in pairs, opening then closing.
  const bars = atoms.filter((a) => (a.delim === '|' || a.delim === '\\|') && a.y === null && a.tall).sort((a, b) => a.x - b.x);
  bars.forEach((b, k) => {
    b.kind = k % 2 === 0 ? 'open' : 'close';
  });
  const sized = atoms.filter((a) => a.y !== null);
  const S = sized.length ? [...sized.map((a) => a.size)].sort((a, b) => a - b)[Math.floor(sized.length / 2)] : 10;
  const opens = atoms.filter((a) => a.kind === 'open' && a.y === null && a.bottom - a.top > S * 1.6).sort((a, b) => a.x - b.x);
  for (const open of opens) {
    if (!atoms.includes(open)) continue;
    const h = open.bottom - open.top;
    const want = PAIR[open.delim ?? ''];
    const close = atoms
      .filter((a) => a.kind === 'close' && a.y === null && a.x > open.x && Math.abs(a.top - open.top) < h * 0.25 && Math.abs(a.bottom - open.bottom) < h * 0.25 && (!want || a.delim === want))
      .sort((a, b) => a.x - b.x)[0];
    if (!close) continue;
    const inner = atoms.filter((a) => a !== open && a !== close && cx(a) > open.x + open.w * 0.5 && cx(a) < close.x + close.w * 0.5 && cy(a) > open.top - S * 0.2 && cy(a) < open.bottom + S * 0.2);
    if (!inner.length) continue;
    const main = inner.filter((a) => a.y !== null && a.size >= S * 0.9);
    const baseRows = clusters(main.map((a) => a.y as number), S * 0.55).map((c) => c.reduce((x, y) => x + y, 0) / c.length);
    // A fraction inside the pair (its parts sit on two baselines) is not a matrix.
    const ib = bounds(inner);
    const barInside = rules.some((ru) => ru.x1 >= ib.x1 - 2 && ru.x2 <= ib.x2 + 2 && ru.y > ib.y1 && ru.y < ib.y2 && inner.some((a) => a.bottom <= ru.y + S * 0.3 && cx(a) >= ru.x1 && cx(a) <= ru.x2) && inner.some((a) => a.top >= ru.y - S * 0.3 && cx(a) >= ru.x1 && cx(a) <= ru.x2));
    if (baseRows.length < 2 || barInside) {
      // One row inside a pair built from pieces: \left ... \right around it.
      if (!open.tall && !close.tall && !barInside) continue;
      const b = bounds(inner);
      const rs = within(rules, b.x1 - 2, b.x2 + 2, b.y1 - 2, b.y2 + 2);
      for (const ru of rs) rules.splice(rules.indexOf(ru), 1);
      const body = layout(inner, rs);
      atoms = atoms.filter((a) => a !== open && a !== close && !inner.includes(a));
      // A delimiter set at a fixed size (\\Bigl) keeps that size; one built from pieces stretches (\\left).
      const fixed = !open.tall && !close.tall && !open.piece && !close.piece && /^\\[bB]ig/.test(open.tex) && /^\\[bB]ig/.test(close.tex);
      const c = composite(fixed ? `${open.tex}${body}${close.tex}` : `\\left${open.delim ?? '.'}${body}\\right${close.delim ?? '.'}`, open.x, close.x + close.w, open.top, open.bottom, S);
      // It sits on the baseline of what it encloses, so scripts after it attach to it.
      const ys = main.map((a) => a.y as number).sort((p, q) => p - q);
      if (ys.length) c.y = ys[Math.floor(ys.length / 2)];
      atoms.push(c);
      continue;
    }
    const body = gridBody(inner, baseRows, S, rules);
    const env = open.delim && close.delim === want ? MATRIX_ENV[open.delim] : undefined;
    const tex = env ? `\\begin{${env}}${body}\\end{${env}}` : `\\left${open.delim ?? '.'}\\begin{matrix}${body}\\end{matrix}\\right${close.delim ?? '.'}`;
    atoms = atoms.filter((a) => a !== open && a !== close && !inner.includes(a));
    atoms.push(composite(tex, open.x, close.x + close.w, open.top, open.bottom, S));
  }
  // A tall brace with nothing closing it, before several rows: cases.
  for (const open of atoms.filter((a) => a.delim === '\\{' && a.y === null && a.bottom - a.top > S * 1.6).sort((a, b) => a.x - b.x)) {
    if (!atoms.includes(open)) continue;
    const inner = atoms.filter((a) => a !== open && cx(a) > open.x + open.w * 0.5 && cy(a) > open.top - S * 0.2 && cy(a) < open.bottom + S * 0.2);
    const main = inner.filter((a) => a.y !== null && a.size >= S * 0.9);
    const baseRows = clusters(main.map((a) => a.y as number), S * 0.55).map((c) => c.reduce((x, y) => x + y, 0) / c.length);
    if (baseRows.length < 2) continue;
    const body = gridBody(inner, baseRows, S, rules, 2);
    const b = bounds(inner);
    atoms = atoms.filter((a) => a !== open && !inner.includes(a));
    atoms.push(composite(`\\begin{cases}${body}\\end{cases}`, open.x, b.x2, open.top, open.bottom, S));
  }
  return atoms;
}

/** Rows and columns of a matrix (or cases), each cell laid out on its own. `maxCols` folds later columns into the last. */
function gridBody(inner: Atom[], baseRows: number[], S: number, rules: HRule[], maxCols = Infinity): string {
  // Each atom joins the row whose baseline is nearest to it.
  const rowOf = (a: Atom) => {
    const yy = a.y ?? cy(a) + S * 0.25;
    let best = 0;
    baseRows.forEach((b, k) => {
      if (Math.abs(yy - b) < Math.abs(yy - baseRows[best])) best = k;
    });
    return best;
  };
  // Columns: x-intervals of every entry, joined where they overlap or nearly touch.
  const iv = inner.map((a) => [a.x, a.x + a.w] as [number, number]).sort((a, b) => a[0] - b[0]);
  const cols: [number, number][] = [];
  for (const [a, b] of iv) {
    const last = cols[cols.length - 1];
    if (last && a - last[1] < S * 0.75) last[1] = Math.max(last[1], b);
    else cols.push([a, b]);
  }
  const colOf = (a: Atom) => {
    const c = cx(a);
    let best = 0;
    cols.forEach((col, k) => {
      const d = c < col[0] ? col[0] - c : c > col[1] ? c - col[1] : 0;
      const db = c < cols[best][0] ? cols[best][0] - c : c > cols[best][1] ? c - cols[best][1] : 0;
      if (d < db) best = k;
    });
    return best;
  };
  const nCols = Math.min(cols.length, maxCols);
  const grid: Atom[][][] = baseRows.map(() => Array.from({ length: nCols }, () => [] as Atom[]));
  for (const a of inner) grid[rowOf(a)][Math.min(nCols - 1, colOf(a))].push(a);
  const cell = (as: Atom[]) => {
    if (!as.length) return '';
    const b = bounds(as);
    const rs = within(rules, b.x1, b.x2, b.y1, b.y2);
    for (const ru of rs) rules.splice(rules.indexOf(ru), 1);
    return layout(as, rs);
  };
  return grid.map((row) => row.map(cell).join(' & ')).join(' \\\\ ');
}

function layout(input: Atom[], rules: HRule[]): string {
  let atoms = input.filter(Boolean);
  if (!atoms.length) return '';
  atoms = matrices(atoms, rules);

  /* -------------------------------------------------------- radicals */
  const radicals = atoms.filter((a) => a.kind === 'radical').sort((a, b) => b.bottom - b.top - (a.bottom - a.top));
  for (const r of radicals) {
    if (!atoms.includes(r)) continue;
    const sz = r.size;
    // The overline starts where the sign ends and sits level with its top.
    const h = r.bottom - r.top;
    const bar = rules
      .filter((ru) => ru.x1 >= r.x + r.w * 0.3 - 1 && ru.x1 <= r.x + r.w + sz * 0.5 && ru.y <= r.top + Math.max(sz * 0.6, h * 0.35) && ru.y >= r.top - sz * 0.6)
      .sort((p, q) => Math.abs(p.x1 - (r.x + r.w)) + Math.abs(p.y - r.top) - (Math.abs(q.x1 - (r.x + r.w)) + Math.abs(q.y - r.top)))[0];
    let inner: Atom[];
    let x2: number;
    let top: number;
    if (bar) {
      rules.splice(rules.indexOf(bar), 1);
      inner = atoms.filter((a) => a !== r && cx(a) >= bar.x1 - 0.5 && cx(a) <= bar.x2 + 0.5 && cy(a) > bar.y && a.top >= bar.y - sz * 0.3 && a.bottom <= r.bottom + sz * 0.4);
      x2 = bar.x2;
      top = bar.y;
    } else {
      // No overline found: the radicand is the atom right after the sign.
      const next = atoms.filter((a) => a !== r && a.x >= r.x + r.w * 0.5).sort((p, q) => p.x - q.x)[0];
      inner = next ? [next] : [];
      x2 = next ? next.x + next.w : r.x + r.w;
      top = r.top;
    }
    const index = atoms.filter((a) => a !== r && !inner.includes(a) && a.x + a.w <= r.x + r.w * 0.75 && a.x >= r.x - sz * 1.2 && a.bottom <= r.top + (r.bottom - r.top) * 0.6 && a.size < sz * 0.85);
    const innerRules = inner.length ? (() => {
      const b = bounds(inner);
      return within(rules, b.x1, b.x2, b.y1, b.y2);
    })() : [];
    for (const ru of innerRules) rules.splice(rules.indexOf(ru), 1);
    const body = layout(inner, innerRules);
    const idx = index.length ? layout(index, []) : '';
    atoms = atoms.filter((a) => a !== r && !inner.includes(a) && !index.includes(a));
    atoms.push(composite(idx ? `\\sqrt[${idx}]{${body}}` : `\\sqrt{${body}}`, r.x, x2, top, Math.max(r.bottom, ...inner.map((a) => a.bottom)), sz));
  }

  /* -------------------------------------------------------- fractions */
  const bars = rules.slice().sort((a, b) => b.x2 - b.x1 - (a.x2 - a.x1));
  for (const bar of bars) {
    if (!rules.includes(bar)) continue;
    const span = (a: Atom) => cx(a) >= bar.x1 - 1 && cx(a) <= bar.x2 + 1;
    const near = Math.max(...atoms.map((a) => a.size), 8) * 2.6;
    const above = atoms.filter((a) => span(a) && a.bottom <= bar.y + a.size * 0.3 && bar.y - a.bottom < near && cy(a) < bar.y);
    const below = atoms.filter((a) => span(a) && a.top >= bar.y - a.size * 0.3 && a.top - bar.y < near && cy(a) > bar.y);
    if (!above.length && below.length) {
      // A bar just over some symbols with nothing on it: \overline.
      const under = below.filter((a) => a.top - bar.y < a.size * 0.45 && a.x >= bar.x1 - a.size * 0.3 && a.x + a.w <= bar.x2 + a.size * 0.4);
      const sz = Math.max(...under.map((a) => a.size), 1);
      if (under.length && Math.min(...under.map((a) => a.top)) - bar.y > -sz * 0.35 && Math.abs(under.reduce((m, a) => Math.min(m, a.x), Infinity) - bar.x1) < sz * 0.5) {
        rules.splice(rules.indexOf(bar), 1);
        atoms = atoms.filter((a) => !under.includes(a));
        const c = composite(`\\overline{${layout(under, [])}}`, bar.x1, bar.x2, bar.y - bar.th, Math.max(...under.map((a) => a.bottom)), sz);
        const ys = under.filter((a) => a.y !== null).map((a) => a.y as number);
        if (ys.length) {
          c.y = ys[0];
          c.kind = 'ord';
        }
        atoms.push(c);
      }
      continue;
    }
    if (!above.length || !below.length) continue;
    rules.splice(rules.indexOf(bar), 1);
    const take = (part: Atom[]) => {
      const b = bounds(part);
      const rs = within(rules, b.x1, b.x2, b.y1, b.y2);
      for (const ru of rs) rules.splice(rules.indexOf(ru), 1);
      return layout(part, rs);
    };
    const num = take(above);
    const den = take(below);
    atoms = atoms.filter((a) => !above.includes(a) && !below.includes(a));
    const sz = Math.max(...above.map((a) => a.size), ...below.map((a) => a.size));
    // A fraction's box has \\nulldelimiterspace (0.12 em) beyond each end of its bar.
    const nd = sz * 0.12;
    // In a display, a fraction in small type on the main line is a \\tfrac.
    const onAxis = rootBaselines.some((y) => y - bar.y > rootSize * 0.1 && y - bar.y < rootSize * 0.45);
    const cmd = displayMode && sz < rootSize * 0.85 && sz > rootSize * 0.55 && onAxis ? '\\tfrac' : '\\frac';
    atoms.push(composite(`${cmd}{${num}}{${den}}`, bar.x1 - nd, bar.x2 + nd, Math.min(...above.map((a) => a.top)), Math.max(...below.map((a) => a.bottom)), sz));
  }

  /* ------------------------------------------------ operator limits */
  for (const op of atoms.filter((a) => a.kind === 'bigop').sort((a, b) => a.x - b.x)) {
    if (!atoms.includes(op)) continue;
    const sz = op.size;
    const xs = (a: Atom) => cx(a) >= op.x - op.w * 0.6 && cx(a) <= op.x + op.w * 1.6;
    const up = atoms.filter((a) => a !== op && xs(a) && a.bottom <= op.top + sz * 0.25 && op.top - a.bottom < sz * 1.3 && a.size <= sz);
    const lo = atoms.filter((a) => a !== op && xs(a) && a.top >= op.bottom - sz * 0.25 && a.top - op.bottom < sz * 1.3 && a.size <= sz);
    if (!up.length && !lo.length) continue;
    const sub = lo.length ? `_{${layout(lo, [])}}` : '';
    const sup = up.length ? `^{${layout(up, [])}}` : '';
    atoms = atoms.filter((a) => a !== op && !up.includes(a) && !lo.includes(a));
    const all = [op, ...up, ...lo];
    const b = bounds(all);
    const c = composite(`${op.tex}${sub}${sup}`, b.x1, b.x2, b.y1, b.y2, sz);
    c.kind = 'bigop';
    atoms.push(c);
  }

  /* ------------------------------------------------------- the row */
  atoms.sort((a, b) => a.x - b.x || a.top - b.top);
  const ordinary = atoms.filter((a) => a.y !== null && a.kind !== 'bigop' && a.kind !== 'int');
  const maxSize = Math.max(...ordinary.map((a) => a.size), ...atoms.filter((a) => a.kind === 'composite').map((a) => a.size), 0);
  const mains = ordinary.filter((a) => a.size >= maxSize * 0.92);
  let B: number | null = null;
  if (mains.length) {
    const votes = new Map<number, number>();
    for (const a of mains) {
      const key = Math.round(a.y! * 2) / 2;
      votes.set(key, (votes.get(key) ?? 0) + a.w);
    }
    B = [...votes.entries()].sort((p, q) => q[1] - p[1])[0][0];
  }
  const S = maxSize || 10;

  type Item = { base: Atom; sub: Atom[]; sup: Atom[] };
  const items: Item[] = [];
  const role = (a: Atom): 'base' | 'sup' | 'sub' => {
    if (B === null || a.y === null || a.kind === 'bigop' || a.kind === 'int' || a.kind === 'composite') return 'base';
    const shift = a.y - B;
    if (a.size < S * 0.9 || Math.abs(shift) > S * 0.25) {
      if (shift < -S * 0.15) return 'sup';
      if (shift > S * 0.08) return 'sub';
    }
    return 'base';
  };
  for (const a of atoms) {
    const r = role(a);
    const last = items[items.length - 1];
    // A small prime is a script: of the subscript before it when there is one (g_{t'}).
    if (r === 'base' && last && (a.tex === "'" || a.tex === '\\prime') && a.size < S * 0.9) {
      (last.sub.length && a.x >= Math.max(...last.sub.map((q) => q.x)) ? last.sub : last.sup).push(a);
      continue;
    }
    if (r === 'base' || !last) items.push({ base: a, sub: [], sup: [] });
    else last[r].push(a);
  }
  // A prime set smaller than the subscript before it belongs to that subscript (g_{t'}).
  for (const it of items) {
    if (!it.sub.length || !it.sup.length) continue;
    const subSize = Math.min(...it.sub.map((a) => a.size));
    const lastSub = Math.max(...it.sub.map((a) => a.x));
    for (const p of it.sup.slice()) {
      if ((p.tex === "'" || p.tex === '\\prime') && p.size < subSize * 0.85 && p.x >= lastSub) {
        it.sup.splice(it.sup.indexOf(p), 1);
        it.sub.push({ ...p, y: Math.min(...it.sub.map((a) => a.y ?? 0)) - p.size * 0.6 });
      }
    }
  }
  // Limits under "min", "max", "lim"... in a display sit under the middle of the word: they belong to all of it.
  for (let k = 0; k < items.length; k++) {
    if (!items[k].base.upright) continue;
    let j = k;
    while (j + 1 < items.length && items[j + 1].base.upright && items[j + 1].base.x - (items[j].base.x + items[j].base.w) < S * 0.12) j++;
    const word = items.slice(k, j + 1).map((it) => it.base.upright).join('');
    if (j > k && LIMIT_WORDS.has(word) && items.slice(k, j).some((it) => it.sub.length || it.sup.length)) {
      for (let q = k; q < j; q++) {
        items[j].sub.unshift(...items[q].sub);
        items[j].sup.unshift(...items[q].sup);
        items[q].sub = [];
        items[q].sup = [];
      }
    }
    k = j;
  }

  // Upright letters run together into words: function names or \mathrm.
  const parts: string[] = [];
  let prev: Atom | null = null;
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    let tex = it.base.tex;
    let end = it.base.x + it.base.w;
    let startAtom = it.base;
    if (it.base.upright && !it.sub.length && !it.sup.length) {
      let word = it.base.upright;
      let spaced = false;
      while (k + 1 < items.length && items[k + 1].base.upright && items[k + 1].base.x - end < S * 0.35) {
        if (items[k + 1].base.x - end > S * 0.15) {
          word += ' ';
          spaced = true;
        }
        k++;
        word += items[k].base.upright;
        end = items[k].base.x + items[k].base.w;
        if (items[k].sub.length || items[k].sup.length) break;
      }
      const last = items[k];
      if (MATH_FUNCTIONS.has(word)) tex = `\\${word}`;
      else if (word.length === 1) tex = /^[A-Za-z]$/.test(word) && it.base.size >= S * 0.9 ? `\\mathrm{${word}}` : word;
      else tex = spaced ? `\\text{${escapeText(word)}}` : `\\mathrm{${word}}`;
      if (word.length === 1 && it.base.y !== null && B !== null && it.base.size < S * 0.9) tex = word;
      it.sub = last.sub;
      it.sup = last.sup;
      startAtom = it.base;
    }
    // Space the author asked for beyond what TeX puts between these two kinds of symbol (\, \; \quad).
    if (prev) {
      const gap = startAtom.x - (prev.x + prev.w);
      const pk = prev.kind;
      let nk = startAtom.kind;
      // A binary sign with nothing before it to combine is a sign (unary minus).
      if (nk === 'bin' && ['rel', 'bin', 'open', 'punct'].includes(pk)) nk = 'ord';
      const pk2 = pk;
      const mu = pk2 === 'rel' || nk === 'rel' ? (pk2 === 'rel' && nk === 'rel' ? 0 : pk2 === 'open' || nk === 'close' || nk === 'punct' ? 0 : 5) : pk2 === 'bin' || nk === 'bin' ? 4 : pk2 === 'punct' ? 3 : pk2 === 'bigop' || pk2 === 'int' || nk === 'bigop' || nk === 'int' ? 3 : 0;
      const extra = (gap - ((mu + (prev.tex === '\\iff' || startAtom.tex === '\\iff' ? 5 : 0)) / 18) * S) / S;
      const glue = pk === 'open' || nk === 'close' || (nk === 'punct' && mu === 0);
      if (!glue && extra > (mu === 0 ? 0.13 : 0.1)) {
        parts.push(spaceFor(extra, pk === 'bigop' || pk === 'int'));
      }
    }
    // A text-size operator in a display: \\textstyle'd, with its scripts beside it.
    if (displayMode && it.base.textOp && (it.base.kind === 'bigop' || it.base.kind === 'int')) tex = `\\mathop{\\textstyle${tex}}\\nolimits`;
    let script = '';
    if (it.sub.length) script += `_{${layout(it.sub, [])}}`;
    if (it.sup.length) script += `^{${layout(it.sup, [])}}`;
    // A lone prime is written as one.
    script = script.replace(/\^\{'\}$/, "'").replace(/\^\{\\prime\}$/, "'");
    parts.push(script ? `${tex}${script}` : tex);
    prev = { ...startAtom, x: startAtom.x, w: end - startAtom.x };
    const sEnd = Math.max(end, ...it.sub.map((a) => a.x + a.w), ...it.sup.map((a) => a.x + a.w));
    prev.w = sEnd - prev.x;
  }
  return tidy(joinMath(parts));
}

function tidy(s: string): string {
  return s
    .replace(/\^\{\\ast\}/g, '^{*}')
    .replace(/\^\{([A-Za-z0-9*])\}/g, '^$1')
    .replace(/_\{([A-Za-z0-9])\}/g, '_$1')
    // "^na" means ^{n}a, but reads badly: keep a space after a one-token script.
    .replace(/([_^])([A-Za-z0-9*])(?=[A-Za-z0-9])/g, '$1$2 ')
    .replace(/\s+/g, ' ')
    .trim();
}

const BULLET_CHARS = /^[•◦▪▫▸►‣⁃●○■□➢➤✓✔❖◆◇\uf0b7\uf0a7\uf0d8\uf0fc\s]+$/;

/** Is this run part of a formula? Symbol fonts used for bullets are not. */
export function runIsMath(r: TextRun): boolean {
  if (!r.str.trim() && !r.glyph) return false;
  if (BULLET_CHARS.test(r.str)) return false;
  if (r.font.math === 'letters' || r.font.math === 'symbols' || r.font.math === 'ext') return true;
  if (r.font.math === 'unicode') return /Math/i.test(r.font.name) || mostlyMathy(r.str);
  return mostlyMathy(r.str);
}

/** A text-font run is maths only when maths symbols make up most of it ("∆T", "≤"), not a sentence with one in it. */
function mostlyMathy(str: string): boolean {
  const chars = Array.from(str.replace(/\s/g, ''));
  if (!chars.length) return false;
  const m = chars.filter((c) => MATHY.test(c)).length;
  if (!m) return false;
  const letters = chars.filter((c) => /\p{L}/u.test(c) && !MATHY.test(c)).length;
  return m >= chars.length * 0.5 || letters <= 1;
}

/**
 * Cut a text-font run where maths symbols start and stop, so "a difference ∆"
 * gives the words as text and the ∆ as maths (which then joins the T after it).
 */
export function splitMathy(r: TextRun): TextRun[] {
  if (r.font.math !== 'none' && r.font.math !== 'unicode') return [r];
  const chars = Array.from(r.str);
  if (chars.length < 2 || !chars.some((c) => MATHY.test(c)) || mostlyMathy(r.str)) return [r];
  const adv = r.adv && r.adv.length === chars.length ? r.adv : chars.map(() => 1 / chars.length);
  const out: TextRun[] = [];
  let start = 0;
  let acc = 0;
  const kind = (c: string) => (MATHY.test(c) ? 1 : 0);
  for (let k = 1; k <= chars.length; k++) {
    if (k < chars.length && kind(chars[k]) === kind(chars[start])) continue;
    const frac = adv.slice(start, k).reduce((a, b) => a + b, 0);
    out.push({ ...r, str: chars.slice(start, k).join(''), x: r.x + acc * r.w, w: frac * r.w, adv: adv.slice(start, k).map((v) => v / (frac || 1)), codes: r.codes?.slice(start, k), i: r.i + start / 1000 });
    acc += frac;
    start = k;
  }
  return out;
}

/** Characters that only appear in formulas. */
export const MATHY = /[∑∏∫∮√∞≤≥≠≈≡∝∂∇±∓×÷∈∉⊂⊃⊆⊇∪∩∀∃→←⇒⇔↦αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ∆Ω\u{1d400}-\u{1d7ff}]/u;

/** Where a formula's ink is on the page: its glyphs (with the true reach of big delimiters and roots) and its rules. */
export function formulaBounds(runs: TextRun[], rules: HRule[]): { x: number; y: number; w: number; h: number } | null {
  try {
    const atoms = runs.flatMap(atomsOfRun);
    if (!atoms.length) return null;
    const b = bounds(atoms);
    let x1 = b.x1;
    let x2 = b.x2;
    let y1 = b.y1;
    let y2 = b.y2;
    for (const r of rules) {
      x1 = Math.min(x1, r.x1);
      x2 = Math.max(x2, r.x2);
      y1 = Math.min(y1, r.y - 1);
      y2 = Math.max(y2, r.y + 1);
    }
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  } catch {
    return null;
  }
}

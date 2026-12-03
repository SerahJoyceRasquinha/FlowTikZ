import type { FontInfo, TextRun } from './types';
import type { MathPicture } from './verify';
import type { Line } from './layout';
import { mathFromRuns, runIsMath, splitMathy, type HRule } from './math';
import { escapeText, isBlackish, safeMath, sizeSwitch, textColor } from '../tex';

/**
 * Lines of running text to LaTeX: the words with their weight, slant,
 * typewriter and small-caps fonts, colour, size, underline, links, and the
 * formulas that sit in the text rebuilt as $...$.
 */

export interface InlineCtx {
  bodySize: number;
  bodyFont: FontInfo;
  cls: 10 | 11 | 12;
  rules: HRule[];
  counters: { inlineMath: number; strike: boolean; links: number };
  /** Left and right edges of the text block, to recognise text pushed to the right margin (\hfill). */
  left?: number;
  right?: number;
  /** Page of the block being written (for formula pictures). */
  page?: number;
  /**
   * Called for every formula as it is written. A picture returned replaces
   * the rebuilt LaTeX (the formula did not match the page).
   */
  onMath?: MathHook;
}

export type MathHook = (page: number, runs: TextRun[], rules: HRule[], tex: string, display: boolean, confidence: number) => MathPicture | null;

const r2 = (v: number) => Math.round(v * 100) / 100;

/** A formula picture sitting on the text's baseline, with the rebuilt LaTeX kept beside it. */
export function inlinePicture(p: MathPicture): string {
  return `\\raisebox{-${r2(p.depth)}pt}{\\includegraphics[height=${r2(p.h)}pt]{${p.path}}}`;
}

/** The rebuilt LaTeX as a one-line comment (a formula that could not be rebuilt exactly). */
export function mathComment(tex: string): string {
  return `% FlowTikZ rebuilt: ${tex.replace(/[\r\n]+/g, ' ')}`;
}

/**
 * Where a line's right-aligned part starts (a date or a place set with
 * \hfill): a wide gap after which the text runs to the right margin.
 * Returns the index of the first run of that part, or -1.
 */
export function rightPartStart(line: Line, ctx: Pick<InlineCtx, 'right' | 'bodySize'>): number {
  if (ctx.right === undefined) return -1;
  const runs = line.runs;
  if (Math.abs(line.right - ctx.right) > Math.max(3, ctx.bodySize * 0.4)) return -1;
  let best = -1;
  let bestGap = ctx.bodySize * 1.6;
  let prevEnd: number | null = null;
  runs.forEach((r, k) => {
    if (!r.str.trim() && !r.glyph) return;
    if (prevEnd !== null && r.x - prevEnd > bestGap) {
      bestGap = r.x - prevEnd;
      best = k;
    }
    prevEnd = Math.max(prevEnd ?? -Infinity, r.x + r.w);
  });
  return best;
}

export interface InlineOpts {
  /** Leave out bold / size / colour: a heading or caption sets them itself. */
  plainBold?: boolean;
  plainSize?: boolean;
  plainColor?: boolean;
  plainItalic?: boolean;
}

interface Style {
  b: boolean;
  i: boolean;
  tt: boolean;
  sc: boolean;
  color: string;
  size: string;
  u: boolean;
  s: boolean;
  link: string;
  script: '' | 'sup' | 'sub';
  hl: string;
}

type Seg = { kind: 'text'; style: Style; text: string } | { kind: 'math'; tex: string; runs: TextRun[]; rules: HRule[]; confidence: number } | { kind: 'space' } | { kind: 'hfill' };

const isSpaceRun = (r: TextRun) => !r.str.trim() && !r.glyph;
const isMathRun = runIsMath;
const OPERATORISH = /^[=+\-−×·<>≤≥()[\]{}|/0-9.,′'!:;]+$/;

function styleKey(s: Style): string {
  return `${+s.b}${+s.i}${+s.tt}${+s.sc}|${s.color}|${s.size}|${+s.u}${+s.s}|${s.link}|${s.script}|${s.hl}`;
}

/**
 * TeX sets the point of a decimal number in maths ("$0.8$") from the maths
 * italic font while the digits around it are upright text: such a point,
 * touching a digit on both sides, is part of a plain number.
 */
const ACCENTS = /[\u02c6\u02dc\u00a8\u02d9\u02c7\u02d8\u00af\u02c9\u20d7]$/;

/**
 * A maths accent (\\hat c) is drawn from the text font, often in the same run
 * as the bracket before it: cut it off and make it maths, so it sits on its letter.
 */
function accentsAsMath(runs: TextRun[]): TextRun[] {
  const out: TextRun[] = [];
  runs.forEach((r, k) => {
    if (r.font.math !== 'none' || !ACCENTS.test(r.str)) return void out.push(r);
    const next = runs.slice(k + 1).find((q) => q.str.trim());
    const chars = Array.from(r.str);
    const n = chars.length;
    const adv = r.adv && r.adv.length === n ? r.adv : chars.map(() => 1 / n);
    const accX = r.x + adv.slice(0, n - 1).reduce((a, b) => a + b, 0) * r.w;
    const accW = adv[n - 1] * r.w;
    if (!next || !runIsMath(next) || next.x > accX + accW + r.size * 0.1) return void out.push(r);
    if (n > 1) out.push({ ...r, str: chars.slice(0, -1).join(''), w: accX - r.x, adv: r.adv ? adv.slice(0, -1).map((a) => a / (1 - adv[n - 1])) : undefined });
    out.push({ ...r, str: chars[n - 1], x: accX, w: accW, adv: undefined, font: { ...r.font, math: 'letters' } });
  });
  return out;
}

function numbersAsText(runs: TextRun[]): TextRun[] {
  const solid = runs.filter((r) => !isSpaceRun(r));
  const digitAt = (r: TextRun | undefined, end: boolean) => !!r && r.font.math === 'none' && (end ? /\d$/ : /^\d/).test(r.str);
  const out = runs.slice();
  for (let k = 1; k < solid.length - 1; k++) {
    const r = solid[k];
    if (r.font.math === 'none' || !/^[.,]$/.test(r.str)) continue;
    const a = solid[k - 1];
    const b = solid[k + 1];
    if (!digitAt(a, true) || !digitAt(b, false)) continue;
    if (r.x - (a.x + a.w) > r.size * 0.12 || b.x - (r.x + r.w) > r.size * 0.12) continue;
    out[out.indexOf(r)] = { ...r, font: a.font };
  }
  return out;
}

export function inlineLatex(lines: Line[], ctx: InlineCtx, opts: InlineOpts = {}): string {
  const segs: Seg[] = [];
  const pushSpace = () => {
    if (segs.length && segs[segs.length - 1].kind !== 'space') segs.push({ kind: 'space' });
  };

  lines.forEach((line, li) => {
    const runs = numbersAsText(accentsAsMath(line.runs).flatMap(splitMathy));
    // Hyphenated line end joins the word without a space.
    if (li > 0) {
      const last = segs[segs.length - 1];
      const firstSolid = runs.find((r) => !isSpaceRun(r));
      if (last && last.kind === 'text' && /\p{L}-$/u.test(last.text) && firstSolid && /^\p{Ll}/u.test(firstSolid.str)) {
        last.text = last.text.slice(0, -1);
      } else pushSpace();
    }
    const scriptOf = (r: TextRun): '' | 'sup' | 'sub' => {
      if (r.size >= line.size * 0.86) return '';
      const d = r.y - line.y;
      if (d < -line.size * 0.15) return 'sup';
      if (d > line.size * 0.08) return 'sub';
      return '';
    };
    let prev: TextRun | null = null;
    const flushAt = rightPartStart({ ...line, runs }, ctx);
    for (let k = 0; k < runs.length; k++) {
      const r = runs[k];
      if (k === flushAt) {
        if (segs.length && segs[segs.length - 1].kind === 'space') segs.pop();
        segs.push({ kind: 'hfill' });
        prev = null;
      }
      if (isSpaceRun(r)) {
        if (r.str.length) pushSpace();
        continue;
      }
      if (prev) {
        const gap = r.x - (prev.x + prev.w);
        if (gap > Math.min(prev.size, r.size) * 0.16 && segs[segs.length - 1]?.kind !== 'hfill') pushSpace();
      }
      /* a formula: a maths run, and what continues it */
      // A bar set between words as a separator ("SQLite | HTML") is text.
      const nextSolid = runs.slice(k + 1).find((q) => !isSpaceRun(q));
      const separator = r.font.math === 'none' && /^\s*[|/]\s*$/.test(r.str) && !(prev && isMathRun(prev)) && !(nextSolid && isMathRun(nextSolid));
      if (!separator && (isMathRun(r) || (scriptOf(r) && prev && isMathRun(prev)))) {
        const span: TextRun[] = [r];
        let j = k + 1;
        let lastIn = k;
        for (; j < runs.length; j++) {
          const t = runs[j];
          if (isSpaceRun(t)) continue;
          if (isMathRun(t) || (scriptOf(t) && t.x - (runs[lastIn].x + runs[lastIn].w) < t.size)) {
            for (let q = lastIn + 1; q <= j; q++) if (!isSpaceRun(runs[q])) span.push(runs[q]);
            lastIn = j;
            continue;
          }
          if (OPERATORISH.test(t.str.trim()) && !/^[.,;:!]+$/.test(t.str.trim())) {
            // Take an operator or number only if more maths follows it.
            let n = j + 1;
            while (n < runs.length && isSpaceRun(runs[n])) n++;
            const after = runs[n];
            if (after && (isMathRun(after) || (OPERATORISH.test(after.str.trim()) && !/^[.,;:!]+$/.test(after.str.trim()) && runs.slice(n + 1).some((x) => isMathRun(x) && x.x - after.x < after.size * 3)))) {
              for (let q = lastIn + 1; q <= j; q++) if (!isSpaceRun(runs[q])) span.push(runs[q]);
              lastIn = j;
              continue;
            }
          }
          break;
        }
        // Leading operator/number that belongs to the formula ("2" in "2x", "(" in "(a+b)").
        const lastSeg = segs[segs.length - 1];
        void lastSeg;
        const box = {
          // A fraction bar may reach a little past its numerator and denominator.
          x1: Math.min(...span.map((s) => s.x)) - 3,
          x2: Math.max(...span.map((s) => s.x + s.w)) + 3,
          y1: line.top - 2,
          y2: line.bottom + 2,
        };
        const rules = [...ctx.rules, ...(line.rules ?? [])].filter((ru) => ru.x1 >= box.x1 && ru.x2 <= box.x2 && ru.y >= box.y1 && ru.y <= box.y2);
        const m = mathFromRuns(span, rules);
        if (m.tex) {
          segs.push({ kind: 'math', tex: m.tex, runs: span, rules, confidence: m.confidence });
          ctx.counters.inlineMath++;
        }
        prev = runs[lastIn];
        k = lastIn;
        continue;
      }
      /* plain text */
      const f = r.font;
      const bf = ctx.bodyFont;
      const sizeDiff = Math.abs(r.size - ctx.bodySize) / ctx.bodySize > 0.06;
      const script = scriptOf(r);
      const style: Style = {
        b: !opts.plainBold && f.bold && !bf.bold,
        i: !opts.plainItalic && f.italic && !bf.italic,
        tt: f.mono && !bf.mono,
        sc: f.smallCaps && !bf.smallCaps,
        color: !opts.plainColor && r.color && !isBlackish(r.color) ? r.color : '',
        size: !opts.plainSize && sizeDiff && !script ? sizeSwitch(r.size, ctx.cls) : '',
        u: !!r.underline,
        s: !!r.strike,
        link: r.link ?? '',
        script,
        hl: r.highlight ?? '',
      };
      const text = r.glyph ? '' : r.str;
      if (!text) {
        prev = r;
        continue;
      }
      const last = segs[segs.length - 1];
      const beforeLast = segs[segs.length - 2];
      if (last && last.kind === 'text' && styleKey(last.style) === styleKey(style)) last.text += text;
      else if (last && last.kind === 'space' && beforeLast && beforeLast.kind === 'text' && styleKey(beforeLast.style) === styleKey(style)) {
        segs.pop();
        beforeLast.text += ` ${text}`;
      } else segs.push({ kind: 'text', style, text });
      prev = r;
    }
  });

  // An accent that came apart from its letter (\\hat over c) joins the formula after it.
  for (let k = segs.length - 2; k >= 0; k--) {
    const a = segs[k];
    if (a.kind !== 'math' || !/^\\[a-z]+\{\}$/.test(a.tex.trim())) continue;
    let j = k + 1;
    while (j < segs.length && segs[j].kind === 'space') j++;
    const b = segs[j];
    if (!b || b.kind !== 'math') continue;
    const runs = [...a.runs, ...b.runs].sort((p, q) => p.x - q.x);
    const rules = [...a.rules, ...b.rules];
    const m = mathFromRuns(runs, rules);
    if (!m.tex) continue;
    segs.splice(k, j - k + 1, { kind: 'math', tex: m.tex, runs, rules, confidence: m.confidence });
    ctx.counters.inlineMath--;
  }
  // Formulas that touch are one formula.
  for (let k = segs.length - 1; k > 0; k--) {
    const a = segs[k - 1];
    const b = segs[k];
    if (a.kind === 'math' && b.kind === 'math') {
      a.tex = `${a.tex}${/\\[A-Za-z]+$/.test(a.tex) && /^[A-Za-z0-9]/.test(b.tex) ? ' ' : ''}${b.tex}`;
      a.runs = [...a.runs, ...b.runs];
      a.rules = [...a.rules, ...b.rules];
      a.confidence = Math.min(a.confidence, b.confidence);
      segs.splice(k, 1);
      ctx.counters.inlineMath--;
    }
  }
  // Render. Two dollar signs in a row would open display maths: keep them apart.
  let out = '';
  const put = (piece: string) => {
    if (out.endsWith('$') && piece.startsWith('$')) out += '{}';
    out += piece;
  };
  segs.forEach((s, k) => {
    // No space between a formula and the punctuation after it (a fraction's null delimiters look like one).
    if (s.kind === 'space' && segs[k - 1]?.kind === 'math') {
      const nx = segs[k + 1];
      if (nx && nx.kind === 'text' && /^[.,;:!?)]/.test(nx.text)) return;
    }
    if (s.kind === 'space') out += ' ';
    else if (s.kind === 'hfill') out += ' \\hfill ';
    else if (s.kind === 'math') {
      const pic = ctx.onMath?.(ctx.page ?? 0, s.runs, s.rules, safeMath(s.tex), false, s.confidence) ?? null;
      put(pic ? inlinePicture(pic) : `$${safeMath(s.tex)}$`);
    }
    else put(wrap(s.text, s.style, ctx));
  });
  return out.replace(/ {2,}/g, ' ').trim();
}

function wrap(raw: string, st: Style, ctx: InlineCtx): string {
  const lead = /^\s/.test(raw) ? ' ' : '';
  const trail = /\s$/.test(raw) ? ' ' : '';
  if (lead || trail) return lead + wrap(raw.trim(), st, ctx) + trail;
  let s = escapeText(raw);
  if (!s.trim()) return s;
  if (st.sc) s = `\\textsc{${s}}`;
  if (st.tt) s = `\\texttt{${s}}`;
  if (st.i) s = `\\textit{${s}}`;
  if (st.b) s = `\\textbf{${s}}`;
  if (st.u) s = `\\underline{${s}}`;
  if (st.s) {
    s = `\\fdstrike{${s}}`;
    ctx.counters.strike = true;
  }
  if (st.script === 'sup') s = `\\textsuperscript{${s}}`;
  if (st.script === 'sub') s = `\\textsubscript{${s}}`;
  if (st.size) s = `{${st.size} ${s}}`;
  if (st.color) s = textColor(st.color, s);
  if (st.hl) s = `\\colorbox[HTML]{${st.hl}}{${s}}`;
  if (st.link) {
    s = `\\href{${st.link.replace(/([%#\\{}])/g, '\\$1')}}{${s}}`;
    ctx.counters.links++;
  }
  return s;
}

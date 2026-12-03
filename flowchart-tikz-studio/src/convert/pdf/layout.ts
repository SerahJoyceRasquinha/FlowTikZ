import type { Box, FontInfo, Graphic, PageData, TextRun } from './types';
import { bottom, intersects, right, union } from './types';
import { MATHY, mathFromRuns, runIsMath, type HRule } from './math';
import { cmexGlyph } from './fonts';

/**
 * Reading order and structure of a PDF, from geometry alone.
 *
 * The page is first cleared of what is not running text: page numbers and
 * repeated headers, tables (rows of text between drawn rules), figures
 * (clusters of drawn shapes and images, with the labels inside them),
 * underlines and the rules that belong to formulas. The remaining text is
 * cut into columns and lines; lines become headings, list items, display
 * formulas and paragraphs.
 */

export interface Line {
  runs: TextRun[];
  x: number;
  right: number;
  /** Baseline of the main runs. */
  y: number;
  top: number;
  bottom: number;
  size: number;
  /** Size of most of the line's characters (a few larger words do not change it). */
  dom: number;
  page: number;
  /** Fraction bars and radical overlines drawn inside the line (inline formulas). */
  rules?: HRule[];
}

export interface Region extends Box {
  page: number;
  runs: TextRun[];
  hasImage: boolean;
  /** Highest native resolution of an image in it, in pixels per point. */
  pxPerPt: number;
}

export interface TableCell {
  runs: TextRun[];
  span: number;
  /** Cell background. */
  shade?: string;
}

export interface TableData {
  rows: TableCell[][];
  cols: ('l' | 'c' | 'r')[];
  /** Rule kind above each row index (rows.length entries + 1 for the bottom). */
  rules: ('' | 'top' | 'mid' | 'bottom' | 'hline')[];
  vrules: boolean[];
  /** Background colour per row, if the row is shaded. */
  shade: (string | null)[];
  /** Column widths in points, when the columns are fixed by vertical rules. */
  widths?: number[];
}

export type Block =
  | { t: 'heading'; level: number; number: string | null; lines: Line[]; y: number; page: number; style: HeadingStyle }
  | { t: 'para'; lines: Line[]; align: 'justify' | 'left' | 'center' | 'right'; indent: boolean; y: number; page: number; gapsBefore: number[] }
  | { t: 'list'; ordered: boolean; items: ListItem[]; y: number; page: number; itemGap: number; indent: number }
  | { t: 'math'; runs: TextRun[]; rules: HRule[]; tag: string | null; y: number; page: number; box: Box }
  | { t: 'figure'; region: Region; caption: Line[] | null; y: number; page: number; spanning: boolean }
  | { t: 'table'; table: TableData; caption: Line[] | null; captionAbove: boolean; y: number; page: number; box: Box }
  | { t: 'rule'; w: number; th: number; y: number; page: number; color?: string };

export interface ListItem {
  label: string;
  lines: Line[];
  level: number;
}

export interface HeadingStyle {
  size: number;
  bold: boolean;
  italic: boolean;
  color: string | null;
  font: FontInfo;
}

export interface DocStats {
  bodySize: number;
  bodyFont: FontInfo;
  lineGap: number;
  textLeft: number;
  textRight: number;
  textTop: number;
  textBottom: number;
  pageW: number;
  pageH: number;
  twoColumn: boolean;
  parIndent: number;
  parskip: boolean;
  ragged: boolean;
  pageNumbers: boolean;
  fonts: string[];
}

export interface LayoutResult {
  blocks: Block[];
  stats: DocStats;
  regions: Region[];
  /** Pages kept whole as an image because their layout could not be read. */
  failedPages?: number[];
}

/* ================================================================ helpers */

const isSpace = (r: TextRun) => !r.str.trim() && !r.glyph;
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(s.length * p)))];
};

/** Vertical extent of a run's ink. */
export function runBox(r: TextRun): { top: number; bottom: number } {
  if (r.font.math === 'ext' && r.codes?.length) {
    let top = Infinity;
    let bot = -Infinity;
    for (const c of r.codes) {
      const g = cmexGlyph(c);
      top = Math.min(top, r.y - (g ? g.height : 0.7) * r.size);
      bot = Math.max(bot, r.y + (g ? g.depth : 0.2) * r.size);
    }
    return { top, bottom: bot };
  }
  return { top: r.y - r.size * 0.7, bottom: r.y + r.size * 0.22 };
}

/** Characters set in a maths font, or symbols only formulas use. */
function mathCharCount(r: TextRun): { math: number; words: number } {
  if (isSpace(r)) return { math: 0, words: 0 };
  if (r.font.math === 'ext') return { math: Math.max(1, Array.from(r.str.trim()).length), words: 0 };
  let math = 0;
  let words = 0;
  const mathRun = runIsMath(r);
  for (const ch of r.str) {
    if (!ch.trim()) continue;
    const isLetter = /\p{L}/u.test(ch);
    if ((mathRun && r.font.math !== 'none') || MATHY.test(ch)) math++;
    else if (isLetter) words++;
  }
  return { math, words };
}

function lineText(l: Line): string {
  return l.runs.map((r) => r.str).join('').replace(/\s+/g, ' ').trim();
}

const BULLETS = new Set(['•', '◦', '▪', '▫', '▸', '►', '‣', '⁃', '●', '○', '■', '□', '➢', '➤', '✓', '✔', '–', '—', '-', '*', '·', '', '', '', '', '❖', '◆', '◇']);
const ENUM = /^(\(?\d{1,3}[.)]|\(?[a-zA-Z][.)]|\(?(?:i{1,3}|iv|v|vi{1,3}|ix|x|xi{1,3})[.)]|\(\d{1,3}\)|\([a-z]\)|\([ivx]{1,5}\))$/;

/* ================================================================ analyse */

export function analyse(pages: PageData[]): LayoutResult {
  const all = pages.flatMap((p) => p.runs.filter((r) => !r.rotated && !isSpace(r)));
  /* ---------------------------------------------------- body font & size */
  const sizeVotes = new Map<number, number>();
  const fontVotes = new Map<string, { n: number; f: FontInfo }>();
  for (const r of all) {
    if (r.font.math !== 'none') continue;
    const n = r.str.replace(/\s/g, '').length;
    const key = Math.round(r.size * 10) / 10;
    sizeVotes.set(key, (sizeVotes.get(key) ?? 0) + n);
  }
  const bodySize = [...sizeVotes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
  for (const r of all) {
    if (r.font.math !== 'none' || Math.abs(r.size - bodySize) > 0.3) continue;
    const n = r.str.replace(/\s/g, '').length;
    const e = fontVotes.get(r.font.name) ?? { n: 0, f: r.font };
    e.n += n;
    fontVotes.set(r.font.name, e);
  }
  const bodyFont = [...fontVotes.values()].sort((a, b) => Number(a.f.bold || a.f.italic) - Number(b.f.bold || b.f.italic) || b.n - a.n)[0]?.f ?? {
    name: 'CMR10', bold: false, italic: false, mono: false, serif: true, math: 'none', family: 'cm', smallCaps: false,
  };
  const fonts = [...new Set(all.map((r) => r.font.name))];

  /* ------------------------------------------------ headers and footers */
  const pageW = pages[0]?.width ?? 612;
  const pageH = pages[0]?.height ?? 792;
  const repeated = new Map<string, number>();
  const edgeKey = (r: TextRun, p: PageData) => `${Math.round(r.y / 4)}|${r.str.trim().replace(/\d+/g, '#')}|${r.y < p.height / 2 ? 't' : 'b'}`;
  for (const p of pages) {
    const seen = new Set<string>();
    for (const r of p.runs) {
      if (r.y > p.height * 0.08 && r.y < p.height * 0.93) continue;
      if (!r.str.trim()) continue;
      const k = edgeKey(r, p);
      if (!seen.has(k)) repeated.set(k, (repeated.get(k) ?? 0) + 1);
      seen.add(k);
    }
  }
  // Rules at the top or bottom edge, at the same place on several pages: part of a running header or footer.
  const ruleKey = (gr: Graphic) => `${Math.round(gr.y / 3)}|${Math.round(gr.w / 5)}`;
  const edgeRules = new Map<string, number>();
  const nearEdge = (gr: Graphic, p: PageData) => gr.kind !== 'image' && gr.h <= 2.4 && gr.w > p.width * 0.25 && (gr.y < p.height * 0.1 || gr.y > p.height * 0.92);
  for (const p of pages) {
    const seen = new Set<string>();
    for (const gr of p.graphics) if (nearEdge(gr, p)) seen.add(ruleKey(gr));
    for (const k of seen) edgeRules.set(k, (edgeRules.get(k) ?? 0) + 1);
  }
  const edgeRule = (gr: Graphic, p: PageData) => pages.length > 1 && nearEdge(gr, p) && (edgeRules.get(ruleKey(gr)) ?? 0) >= Math.min(3, pages.length);
  let pageNumberHits = 0;
  const flowRuns: TextRun[][] = pages.map((p) => {
    // Running headers and footers sit apart from the text block.
    const edge = (r: TextRun) => r.y < p.height * 0.08 || r.y > p.height * 0.93;
    const lineOf = (r: TextRun) => p.runs.filter((q) => Math.abs(q.y - r.y) < 2 && q.str.trim());
    const drop = new Set<TextRun>();
    for (const r of p.runs) {
      if (!edge(r) || !r.str.trim()) continue;
      const line = lineOf(r);
      const text = line.map((q) => q.str).join(' ').trim();
      const isNumber = /^(page\s*)?[-–]?\s*\d{1,4}\s*[-–]?(\s*(of|\/)\s*\d+)?$/i.test(text) || /^[ivxlc]{1,6}$/i.test(text);
      const rep = pages.length > 1 && (repeated.get(edgeKey(r, p)) ?? 0) >= Math.min(3, pages.length);
      if (isNumber || rep) {
        if (isNumber && r.y > p.height / 2) pageNumberHits++;
        for (const q of line) drop.add(q);
      }
    }
    return p.runs.filter((r) => !drop.has(r));
  });

  /* ---------------------------------------------- text block estimates */
  const bodyRuns = flowRuns.flat().filter((r) => !r.rotated && !isSpace(r) && Math.abs(r.size - bodySize) < 0.6 && r.font.math === 'none');
  const textLeft = pct(bodyRuns.map((r) => r.x), 0.02);
  const textRight = pct(bodyRuns.map((r) => r.x + r.w), 0.98);
  const textTop = pct(flowRuns.flat().map((r) => runBox(r).top), 0.01);
  const textBottom = pct(flowRuns.flat().map((r) => runBox(r).bottom), 0.99);
  const textWidth = Math.max(100, textRight - textLeft);

  /* ------------------------------------------------------ page by page */
  const blocks: Block[] = [];
  const regions: Region[] = [];
  let twoColumnPages = 0;
  const lineGaps: number[] = [];
  // Every pair of body lines, for documents with too few continuation lines to measure.
  const looseGaps: number[] = [];
  const allLines: Line[] = [];

  const failedPages: number[] = [];
  pages.forEach((p, pi) => {
    // A page whose layout cannot be worked out is kept whole, as an image:
    // one odd page must never cost the rest of the document.
    const nBlocks = blocks.length;
    const nRegions = regions.length;
    const nGaps = lineGaps.length;
    const nLoose = looseGaps.length;
    const nLines = allLines.length;
    try {
      analysePage(p, pi);
    } catch {
      blocks.length = nBlocks;
      regions.length = nRegions;
      lineGaps.length = nGaps;
      looseGaps.length = nLoose;
      allLines.length = nLines;
      failedPages.push(pi);
      const region: Region = { x: 0, y: 0, w: p.width, h: p.height, page: pi, runs: [], hasImage: true, pxPerPt: 0 };
      regions.push(region);
      blocks.push({ t: 'figure', region, caption: null, y: 0, page: pi, spanning: false });
    }
  });
  function analysePage(p: PageData, pi: number) {
    let runs = flowRuns[pi];
    // A white fill draws nothing on a white page. A page-wide one is a background
    // (web pages paint theirs) and one behind lines of text is a text area: neither
    // is part of a figure. Small white boxes stay: they hold diagrams and legends together.
    const isWhite = (gr: Graphic) => gr.kind === 'fill' && /^(FFFFFF|FEFEFE|FDFDFD)$/i.test(gr.color ?? '');
    const textLinesIn = (gr: Graphic) => {
      const rows = new Map<number, number>();
      for (const r of runs) {
        if (isSpace(r) || r.x < gr.x || r.x + r.w > gr.x + gr.w || r.y < gr.y || r.y > gr.y + gr.h) continue;
        // Body-size text only: a chart's labels and legend are set smaller.
        if (Math.abs(r.size - bodySize) > bodySize * 0.2) continue;
        const k = Math.round(r.y / 2);
        rows.set(k, (rows.get(k) ?? 0) + r.str.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length);
      }
      return [...rows.values()].filter((n) => n >= 4).length;
    };
    const g = p.graphics.filter((gr) => {
      if (!isWhite(gr)) return true;
      if (gr.w * gr.h > 0.5 * p.width * p.height) return false;
      const prose = textLinesIn(gr);
      return !(prose >= 3 || (prose >= 1 && gr.w > p.width * 0.85));
    });
    const thinH = (gr: Graphic) => gr.kind !== 'image' && gr.h <= 2.4 && gr.w >= 2.5;
    const thinV = (gr: Graphic) => gr.kind !== 'image' && gr.w <= 2.4 && gr.h >= 2.5;
    const used = new Set<Graphic>();
    // The rule under a running header (or over a footer) goes with it.
    for (const gr of g) if (edgeRule(gr, p)) used.add(gr);

    /* tables ----------------------------------------------------------- */
    const tables = findTables(p, g, runs, bodySize, used);
    for (const t of tables) runs = runs.filter((r) => !t.runs.includes(r));

    /* highlighter: a filled band behind one line of text ----------------- */
    for (const gr of g) {
      if (used.has(gr) || gr.kind !== 'fill' || gr.color === 'FFFFFF' || gr.h < 3) continue;
      const inner = runs.filter((r) => !isSpace(r) && r.x + r.w / 2 > gr.x && r.x + r.w / 2 < gr.x + gr.w && r.y - r.size * 0.3 > gr.y && r.y - r.size * 0.3 < gr.y + gr.h);
      if (!inner.length) continue;
      const maxSize = Math.max(...inner.map((r) => r.size));
      const oneLine = new Set(inner.map((r) => Math.round(r.y))).size === 1;
      if (oneLine && gr.h <= maxSize * 1.9) {
        for (const r of inner) r.highlight = gr.color;
        used.add(gr);
      }
    }

    /* drawn underscores (OT1 \_ is a rule, not a glyph) ------------------- */
    for (const gr of g) {
      if (used.has(gr) || !thinH(gr) || gr.h > 1.2) continue;
      const yc = gr.y + gr.h / 2;
      const xc = gr.x + gr.w / 2;
      const r = runs.find((q) => q.str.includes(' ') && xc > q.x && xc < q.x + q.w && Math.abs(yc - q.y) < q.size * 0.15 && gr.w < q.size * 0.8);
      if (!r) continue;
      const chars = Array.from(r.str);
      const adv = r.adv && r.adv.length === chars.length ? r.adv : chars.map(() => 1 / chars.length);
      let acc = 0;
      for (let k = 0; k < chars.length; k++) {
        const x0 = r.x + acc * r.w;
        acc += adv[k];
        const x1 = r.x + acc * r.w;
        if (chars[k] === ' ' && xc >= x0 - 1 && xc <= x1 + 1) {
          chars[k] = '_';
          r.str = chars.join('');
          used.add(gr);
          break;
        }
      }
    }

    /* underline / strike ------------------------------------------------ */
    for (const gr of g) {
      if (used.has(gr) || !thinH(gr) || gr.w > textWidth * 1.05) continue;
      const yc = gr.y + gr.h / 2;
      const hit = runs.filter((r) => {
        if (isSpace(r)) return false;
        const ov = Math.min(r.x + r.w, gr.x + gr.w) - Math.max(r.x, gr.x);
        return ov > Math.min(r.w, gr.w) * 0.6 && ov > 0;
      });
      const under = hit.filter((r) => yc >= r.y + r.size * 0.02 && yc <= r.y + r.size * 0.32);
      const strike = hit.filter((r) => yc <= r.y - r.size * 0.12 && yc >= r.y - r.size * 0.45);
      // A fraction bar has text both above and below; an underline does not.
      const belowText = runs.some((r) => r.y - r.size * 0.7 > yc && r.y - r.size * 0.7 - yc < r.size * 0.6 && r.x < gr.x + gr.w && r.x + r.w > gr.x);
      // A short bar with digits or letters just under it is a fraction (\frac12), not an underline.
      const fraction = belowText && gr.w < 60 && runs.some((r) => r.y - r.size * 0.7 > yc && r.y - r.size * 0.7 - yc < r.size * 0.6 && r.x + r.w / 2 > gr.x && r.x + r.w / 2 < gr.x + gr.w);
      if (under.length && gr.h <= 1.6 && !fraction && under.every((r) => !runIsMath(r))) {
        under.forEach((r) => (r.underline = true));
        used.add(gr);
      } else if (strike.length && strike.every((r) => r.font.math === 'none') && gr.w >= Math.min(...strike.map((r) => r.w)) * 0.8) {
        strike.forEach((r) => (r.strike = true));
        used.add(gr);
      }
    }

    /* figures ----------------------------------------------------------- */
    // Shapes, images and the lines between them (arrows, axes) are joined
    // into clusters; a cluster with at least one real shape, image or
    // several lines spanning an area is a figure.
    const cand = g.filter((gr) => !used.has(gr) && (gr.kind === 'image' || gr.w > 1 || gr.h > 1));
    const parent = cand.map((_, k) => k);
    const find = (k: number): number => (parent[k] === k ? k : (parent[k] = find(parent[k])));
    for (let a = 0; a < cand.length; a++) {
      for (let b = a + 1; b < cand.length; b++) {
        const A = cand[a];
        const B = cand[b];
        const thin = thinH(A) || thinV(A) || thinH(B) || thinV(B);
        if (intersects(A, B, thin ? 3 : 6)) parent[find(a)] = find(b);
      }
    }
    const clusters = new Map<number, Graphic[]>();
    cand.forEach((gr, k) => {
      const root = find(k);
      clusters.set(root, [...(clusters.get(root) ?? []), gr]);
    });
    let boxes: (Box & { gs: Graphic[] })[] = [];
    for (const gs of clusters.values()) {
      const solid = gs.filter((x) => x.kind === 'image' || (!thinH(x) && !thinV(x)));
      const bb = gs.reduce<Box>((acc, x) => union(acc, x), { x: gs[0].x, y: gs[0].y, w: gs[0].w, h: gs[0].h });
      const lineArt = !solid.length && gs.length >= 3 && bb.w > 12 && bb.h > 12;
      if (!solid.length && !lineArt) continue;
      boxes.push({ ...bb, gs });
    }
    // Clusters that overlap after growing are one figure.
    for (let changed = true; changed; ) {
      changed = false;
      outer: for (let a = 0; a < boxes.length; a++) {
        for (let b = a + 1; b < boxes.length; b++) {
          if (intersects(boxes[a], boxes[b], 2)) {
            const u = union(boxes[a], boxes[b]);
            boxes[a] = { ...u, gs: [...boxes[a].gs, ...boxes[b].gs] };
            boxes.splice(b, 1);
            changed = true;
            break outer;
          }
        }
      }
    }
    boxes = boxes.filter((bx) => {
      const hasImage = bx.gs.some((x) => x.kind === 'image');
      if (!hasImage && (bx.w < 12 || bx.h < 8)) return false;
      // A frame or shading behind several lines of text is a text box, not a figure.
      const inner = runs.filter((r) => !isSpace(r) && r.x >= bx.x - 1 && r.x + r.w <= bx.x + bx.w + 1 && r.y >= bx.y && r.y <= bx.y + bx.h);
      const rectsOnly = bx.gs.every((x) => x.kind !== 'image' && (x.straight === false || thinH(x) || thinV(x)));
      const lines = new Set(inner.map((r) => Math.round(r.y))).size;
      const textArea = inner.reduce((s, r) => s + r.w * r.size, 0);
      if (!hasImage && rectsOnly && bx.gs.length <= 4 && lines >= 2 && textArea > bx.w * bx.h * 0.18) return false;
      // Lines of running text (several words at the body size) are never part of a picture:
      // web pages and slides draw backgrounds and borders behind their text.
      const rows = new Map<number, TextRun[]>();
      for (const r of inner) {
        if (Math.abs(r.size - bodySize) > bodySize * 0.25) continue;
        const k = Math.round(r.y / 2);
        rows.set(k, [...(rows.get(k) ?? []), r]);
      }
      const prose = [...rows.values()].filter((row) => row.map((r) => r.str).join(' ').split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length >= 5).length;
      if ((!hasImage && prose >= 3) || prose >= 8) return false;
      return true;
    });
    for (const bx of boxes) {
      for (const gr of bx.gs) used.add(gr);
      const inner = runs.filter((r) => {
        const b = runBox(r);
        const cxr = r.x + r.w / 2;
        const cyr = (b.top + b.bottom) / 2;
        return cxr >= bx.x - 2 && cxr <= bx.x + bx.w + 2 && cyr >= bx.y - 2 && cyr <= bx.y + bx.h + 2;
      });
      let reg: Box = { x: bx.x, y: bx.y, w: bx.w, h: bx.h };
      for (const r of inner) {
        const b = runBox(r);
        reg = union(reg, { x: r.x, y: b.top, w: r.w, h: b.bottom - b.top });
      }
      // Labels just outside a chart's frame (tick numbers, axis titles, a
      // legend) belong to the figure: short lines of text hugging the box.
      const margin = bodySize * 2.2;
      for (let grow = true; grow; ) {
        grow = false;
        const near = runs.filter((r) => !inner.includes(r) && !isSpace(r) && !r.rotated);
        const rows = new Map<number, TextRun[]>();
        for (const r of near) {
          const key = Math.round(r.y);
          const k = [...rows.keys()].find((q) => Math.abs(q - key) <= 1.5) ?? key;
          rows.set(k, [...(rows.get(k) ?? []), r]);
        }
        for (const row of rows.values()) {
          const x1 = Math.min(...row.map((r) => r.x));
          const x2 = Math.max(...row.map((r) => r.x + r.w));
          const tops = Math.min(...row.map((r) => runBox(r).top));
          const bots = Math.max(...row.map((r) => runBox(r).bottom));
          const text = row.sort((a, b) => a.x - b.x).map((r) => r.str).join(' ').trim();
          if (FIG_CAP.test(text) || TAB_CAP.test(text) || FIG_CAP_LOOSE.test(text)) continue;
          // Tick numbers sit further out than words (a width of a few digits plus the tick).
          const numericRow = /^[\s\d.,−\-+%$€()×10^eE]+$/.test(row.map((r) => r.str).join(' ').trim());
          const reach = numericRow ? Math.max(margin, bodySize * 5) : margin;
          const withinX = x1 >= reg.x - reach && x2 <= reg.x + reg.w + reach;
          const besideY = tops < reg.y + reg.h + reach && bots > reg.y - reach;
          if (!withinX || !besideY) continue;
          const words = text.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length;
          const numeric = /^[\s\d.,−\-+%$€()]+$/.test(text) || row.every((r) => /^[\s\d.,−\-+%]+$/.test(r.str));
          const insideY = tops >= reg.y - 2 && bots <= reg.y + reg.h + 2;
          // Short labels only: tick numbers, a few words; never a sentence.
          if (!(numeric || (words <= 4 && text.length <= 40 && (insideY || x2 - x1 < reg.w * 0.8)))) continue;
          if (row.some((r) => r.size > bodySize * 1.15)) continue;
          for (const r of row) {
            inner.push(r);
            const b = runBox(r);
            reg = union(reg, { x: r.x, y: b.top, w: r.w, h: b.bottom - b.top });
          }
          grow = true;
        }
      }
      // Rotated labels (axis titles) just outside the cluster are part of it.
      for (const r of p.runs.filter((q) => q.rotated && !inner.includes(q))) {
        if (Math.abs(r.x - bx.x) < 30 || Math.abs(r.x - (bx.x + bx.w)) < 30) {
          if (r.y > bx.y - 10 && r.y < bx.y + bx.h + 10) {
            inner.push(r);
            reg = union(reg, { x: r.x - r.size * 1.25, y: r.y - Math.max(r.w, r.size) * 1.05, w: r.size * 1.7, h: Math.max(r.w, r.size) * 1.15 });
          }
        }
      }
      const pad = 2;
      const imgs = bx.gs.filter((x) => x.kind === 'image' && x.pxW && x.w > 0);
      const region: Region = {
        x: Math.max(0, reg.x - pad),
        y: Math.max(0, reg.y - pad),
        w: Math.min(p.width, reg.x + reg.w + pad) - Math.max(0, reg.x - pad),
        h: Math.min(p.height, reg.y + reg.h + pad) - Math.max(0, reg.y - pad),
        page: pi,
        runs: inner,
        hasImage: imgs.length > 0 || bx.gs.some((x) => x.kind === 'image'),
        pxPerPt: imgs.length ? Math.max(...imgs.map((x) => (x.pxW ?? 0) / x.w)) : 0,
      };
      regions.push(region);
      runs = runs.filter((r) => !inner.includes(r));
    }

    /* formula rules and separator rules -------------------------------- */
    const mathRules: HRule[] = [];
    const sepRules: Graphic[] = [];
    for (const gr of g) {
      if (used.has(gr) || !thinH(gr)) continue;
      if (gr.w >= textWidth * 0.3) {
        const nearMath = runs.some((r) => runIsMath(r) && Math.abs(r.y - gr.y) < r.size * 1.5 && r.x < gr.x + gr.w && r.x + r.w > gr.x);
        if (!nearMath) {
          sepRules.push(gr);
          continue;
        }
      }
      mathRules.push({ x1: gr.x, x2: gr.x + gr.w, y: gr.y + gr.h / 2, th: gr.h });
    }

    /* columns ----------------------------------------------------------- */
    const textRuns = runs.filter((r) => !r.rotated);
    const gutter = findGutter(textRuns, p.width, bodySize);
    if (gutter !== null) twoColumnPages++;
    const groups: { col: number; runs: TextRun[] }[] =
      gutter === null
        ? [{ col: 0, runs: textRuns }]
        : [
            { col: 1, runs: textRuns.filter((r) => r.x + r.w <= gutter) },
            { col: 2, runs: textRuns.filter((r) => r.x >= gutter) },
            { col: 0, runs: textRuns.filter((r) => r.x < gutter && r.x + r.w > gutter) },
          ];

    type Item =
      | { kind: 'line'; line: Line; col: number }
      | { kind: 'block'; block: Block; col: number; y: number };
    const items: Item[] = [];
    for (const grp of groups) {
      for (const line of mergeDelimiterLines(mergeFractionLines(buildLines(grp.runs, pi), mathRules, textRight))) {
        items.push({ kind: 'line', line, col: grp.col });
        allLines.push(line);
      }
    }
    const colOf = (b: Box) => (gutter === null ? 0 : b.x + b.w <= gutter + 4 ? 1 : b.x >= gutter - 4 ? 2 : 0);
    for (const t of tables) items.push({ kind: 'block', col: colOf(t.box), y: t.box.y, block: { t: 'table', table: t.table, caption: null, captionAbove: false, y: t.box.y, page: pi, box: t.box } });
    for (const r of regions.filter((x) => x.page === pi)) {
      const col = colOf(r);
      items.push({ kind: 'block', col, y: r.y, block: { t: 'figure', region: r, caption: null, y: r.y, page: pi, spanning: gutter !== null && col === 0 } });
    }
    // Borders are often drawn twice (fill and stroke): keep one of each.
    const uniqueRules = sepRules.filter((r, k) => !sepRules.slice(0, k).some((q) => Math.abs(q.y - r.y) < 2.5 && Math.abs(q.x - r.x) < 3 && Math.abs(q.w - r.w) < 3));
    for (const s of uniqueRules) items.push({ kind: 'block', col: colOf(s), y: s.y, block: { t: 'rule', w: s.w, th: s.h, y: s.y, page: pi, color: s.color } });

    /* reading order: bands between full-width items, left column then right */
    const yOf = (it: Item) => (it.kind === 'line' ? it.line.top : it.y);
    const spans = items.filter((it) => it.col === 0).sort((a, b) => yOf(a) - yOf(b));
    const ordered: Item[] = [];
    if (gutter === null) ordered.push(...items.sort((a, b) => yOf(a) - yOf(b)));
    else {
      let lastY = -Infinity;
      const cols = items.filter((it) => it.col !== 0);
      const bandCut = [...spans.map(yOf), Infinity];
      let si = 0;
      for (const cut of bandCut) {
        const band = cols.filter((it) => yOf(it) >= lastY && yOf(it) < cut);
        ordered.push(...band.filter((it) => it.col === 1).sort((a, b) => yOf(a) - yOf(b)));
        ordered.push(...band.filter((it) => it.col === 2).sort((a, b) => yOf(a) - yOf(b)));
        if (si < spans.length) ordered.push(spans[si++]);
        lastY = cut;
      }
    }

    /* line gaps for paragraph spacing ----------------------------------- */
    const ls = ordered.filter((it): it is Extract<Item, { kind: 'line' }> => it.kind === 'line').map((it) => it.line);
    // Only a line that continues the one before it (not a new list item, not
    // after a line ending well short of the margin) shows the plain line distance.
    const startsItem = (l: Line) => {
      const t = l.runs.map((r) => r.str).join('').trimStart();
      return /^([•●○◦▪▫■□‣∙·◆◇►▸➢✓✔–—*-]|\(?\d{1,3}[.)]|\(?[a-z][.)]\s)/.test(t);
    };
    for (let k = 1; k < ls.length; k++) {
      const d = ls[k].y - ls[k - 1].y;
      if (Math.abs(ls[k].size - bodySize) >= 0.5 || Math.abs(ls[k - 1].size - bodySize) >= 0.5 || d <= 0 || d >= bodySize * 2) continue;
      looseGaps.push(d);
      if (startsItem(ls[k])) continue;
      // A line ending well before the margin ends its paragraph (ragged lines end a little short).
      if (ls[k - 1].right < textLeft + (textRight - textLeft) * 0.6) continue;
      lineGaps.push(d);
    }

    /* blocks ------------------------------------------------------------ */
    const colBounds = (col: number) => {
      const lsC = ordered.filter((it) => it.kind === 'line' && it.col === col).map((it) => (it as { line: Line }).line);
      const bl = lsC.filter((l) => Math.abs(l.size - bodySize) < 0.6);
      if (gutter === null || col === 0) return { left: textLeft, right: textRight };
      return { left: pct(bl.map((l) => l.x), 0.05), right: pct(bl.map((l) => l.right), 0.95) };
    };
    const seq: (Line | Block)[] = ordered.map((it) => (it.kind === 'line' ? it.line : it.block));
    const colSeq = ordered.map((it) => it.col);
    blocks.push(...buildBlocks(seq, colSeq, colBounds, { bodySize, mathRules, page: pi, firstPage: pi === 0 }));
  }

  /* ------------------------------------------------- headings: levels */
  assignHeadingLevels(blocks, bodySize);
  attachCaptions(blocks);
  continueListsOverPages(blocks);

  const lineGap = (lineGaps.length >= 3 ? median(lineGaps) : median(looseGaps)) || bodySize * 1.2;
  const paras = blocks.filter((b): b is Extract<Block, { t: 'para' }> => b.t === 'para' && b.align === 'justify');
  const indents = paras.filter((b) => b.indent).length;
  const indentAmounts = paras.filter((b) => b.indent).map((b) => b.lines[0].x - textLeft);
  const parskip = paras.length > 2 && indents < paras.length * 0.2;
  // Ragged right: inside paragraphs, lines (other than the last) end short of each other.
  let raggedVotes = 0;
  let justVotes = 0;
  for (const b of paras) {
    if (b.lines.length < 2) continue;
    const maxR = Math.max(...b.lines.map((l) => l.right));
    const inner = b.lines.slice(0, -1);
    const off = inner.filter((l) => maxR - l.right > bodySize * 0.8).length;
    if (off >= Math.max(1, inner.length * 0.4)) raggedVotes++;
    else justVotes++;
  }
  void allLines;
  const ragged = raggedVotes > justVotes;
  // Full-width tables and rules show where the right margin is when text is ragged.
  let blockRight = textRight;
  for (const b of blocks) {
    const r = b.t === 'table' ? b.box.x + b.box.w : b.t === 'rule' ? textLeft + b.w : 0;
    if (r > blockRight && r < pageW - 18) blockRight = r;
  }

  return {
    blocks,
    regions,
    failedPages,
    stats: {
      bodySize,
      bodyFont,
      lineGap,
      textLeft,
      textRight: blockRight,
      textTop,
      textBottom,
      pageW,
      pageH,
      twoColumn: twoColumnPages > pages.length / 2,
      parIndent: median(indentAmounts) || 0,
      parskip,
      ragged,
      pageNumbers: pageNumberHits >= Math.max(1, Math.floor(pages.length / 2)),
      fonts,
    },
  };
}

/* ================================================================ columns */

function findGutter(runs: TextRun[], pageW: number, bodySize: number): number | null {
  const body = runs.filter((r) => !isSpace(r) && Math.abs(r.size - bodySize) < 1.5);
  if (body.length < 30) return null;
  let best: { x: number; score: number } | null = null;
  for (let x = pageW * 0.3; x <= pageW * 0.7; x += 1) {
    let crossing = 0;
    let left = 0;
    let rightN = 0;
    for (const r of body) {
      if (r.x < x - 2 && r.x + r.w > x + 2) crossing++;
      else if (r.x + r.w <= x) left++;
      else rightN++;
    }
    if (crossing > body.length * 0.02) continue;
    const score = Math.min(left, rightN);
    if (left > body.length * 0.25 && rightN > body.length * 0.25 && (!best || score > best.score)) best = { x, score };
  }
  if (!best) return null;
  // The gutter must be a real gap, not a coincidence in one paragraph.
  const xs = body.map((r) => r.x).filter((x) => x > best!.x);
  const ends = body.map((r) => r.x + r.w).filter((x) => x < best!.x);
  const gap = Math.min(...xs) - Math.max(...ends);
  if (gap < 6) return null;
  // Lines must start on both sides at a consistent margin.
  const lineStartsRight = new Set(body.filter((r) => r.x > best!.x).map((r) => Math.round(r.x / 3)));
  if (lineStartsRight.size > body.length * 0.6) return null;
  const g = (Math.min(...xs) + Math.max(...ends)) / 2;
  // Columns of prose fill their width; the columns of a table (or a list of
  // short entries next to numbers) do not. Without full lines on both sides
  // this is not a two-column page.
  const fullness = (side: TextRun[], x1: number, x2: number) => {
    const rows = new Map<number, { a: number; b: number }>();
    for (const r of side) {
      const k = Math.round(r.y / 2);
      const row = rows.get(k) ?? { a: Infinity, b: -Infinity };
      row.a = Math.min(row.a, r.x);
      row.b = Math.max(row.b, r.x + r.w);
      rows.set(k, row);
    }
    const ws = [...rows.values()].map((row) => row.b - row.a).sort((p, q) => p - q);
    return ws.length ? ws[Math.floor(ws.length / 2)] / Math.max(1, x2 - x1) : 0;
  };
  const leftSide = body.filter((r) => r.x + r.w <= g);
  const rightSide = body.filter((r) => r.x >= g);
  const lx = Math.min(...leftSide.map((r) => r.x));
  const rx = Math.max(...rightSide.map((r) => r.x + r.w));
  if (g - lx < pageW * 0.28 || rx - g < pageW * 0.28) return null;
  if (fullness(leftSide, lx, g) < 0.6 || fullness(rightSide, g, rx) < 0.6) return null;
  return g;
}

/* ================================================================== lines */

export function buildLines(runs: TextRun[], page: number): Line[] {
  const sorted = runs.filter((r) => r.str.length || r.codes).slice().sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: { runs: TextRun[]; top: number; bottom: number; coreTop: number; coreBottom: number; size: number }[] = [];
  for (const r of sorted) {
    if (isSpace(r) && !lines.length) continue;
    const b = runBox(r);
    const h = b.bottom - b.top;
    let best: (typeof lines)[number] | null = null;
    let bestOv = 0;
    for (const l of lines) {
      const ov = Math.min(b.bottom, l.coreBottom) - Math.max(b.top, l.coreTop);
      const need = Math.min(h, l.coreBottom - l.coreTop) * (r.font.math === 'ext' ? 0.15 : 0.45);
      if (ov > need && ov > bestOv) {
        // Two stacked pieces of a fraction overlap in x; a line's runs do not.
        const clash = l.runs.some((q) => !isSpace(q) && !isSpace(r) && Math.min(q.x + q.w, r.x + r.w) - Math.max(q.x, r.x) > Math.min(q.w, r.w) * 0.6 && Math.abs(q.y - r.y) > Math.min(q.size, r.size) * 0.5);
        if (clash) continue;
        best = l;
        bestOv = ov;
      }
    }
    if (best) {
      best.runs.push(r);
      best.top = Math.min(best.top, b.top);
      best.bottom = Math.max(best.bottom, b.bottom);
      if (r.size > best.size + 0.2 && r.font.math !== 'ext') {
        best.size = r.size;
        best.coreTop = b.top;
        best.coreBottom = b.bottom;
      }
    } else if (!isSpace(r)) {
      const isExt = r.font.math === 'ext';
      lines.push({ runs: [r], top: b.top, bottom: b.bottom, coreTop: isExt ? r.y - r.size * 0.2 : b.top, coreBottom: isExt ? r.y + r.size * 1.2 : b.bottom, size: isExt ? r.size * 0.9 : r.size });
    }
  }
  return lines
    .map((l) => {
      const rs = l.runs.sort((a, b) => a.x - b.x || a.i - b.i);
      const solid = rs.filter((r) => !isSpace(r));
      const mainSize = Math.max(...solid.filter((r) => r.font.math !== 'ext').map((r) => r.size), 0) || l.size;
      const mains = solid.filter((r) => Math.abs(r.size - mainSize) < 0.3 && r.font.math !== 'ext');
      const votes = new Map<number, number>();
      for (const r of mains) votes.set(Math.round(r.y * 4) / 4, (votes.get(Math.round(r.y * 4) / 4) ?? 0) + r.w + 0.1);
      const y = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? solid[0]?.y ?? 0;
      const sizeChars = new Map<number, number>();
      for (const r of solid) if (r.font.math === 'none') sizeChars.set(Math.round(r.size * 10) / 10, (sizeChars.get(Math.round(r.size * 10) / 10) ?? 0) + r.str.length);
      const dom = [...sizeChars.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? mainSize;
      return {
        runs: rs,
        x: Math.min(...solid.map((r) => r.x)),
        right: Math.max(...solid.map((r) => r.x + r.w)),
        y,
        top: l.top,
        bottom: l.bottom,
        size: mainSize,
        dom,
        page,
      };
    })
    .filter((l) => Number.isFinite(l.x))
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

/**
 * A fraction set inside a line of text (\frac in $...$) puts its numerator
 * just above the line and its denominator just below it, often far enough to
 * be read as lines of their own. A short line of nothing but maths that sits
 * across a fraction bar from the text line it belongs to is merged back into
 * that line, so the formula is rebuilt in one piece and stays in the sentence.
 */
/**
 * A numbered display equation: a tag such as "(3)" at the right margin, set
 * well apart from the rest, which is indented and has an "=" or maths in it.
 * Catches formulas written with upright words (MOTA, IDTP...) that the
 * maths-glyph count alone misses.
 */
export function isEquationLine(l: Line, right: number, left: number, bodySize: number): boolean {
  const solid = l.runs.filter((r) => !isSpace(r)).sort((a, b) => a.x - b.x);
  if (solid.length < 2) return false;
  // The tag may arrive as one run or as "(", "3", ")".
  let k = solid.length;
  let tag = '';
  while (k > 0 && tag.length < 8) {
    k--;
    tag = solid[k].str.trim() + tag;
    if (/^\(\s*\d+[a-z]?(\.\d+)?\s*\)$/.test(tag)) break;
  }
  if (!/^\(\s*\d+[a-z]?(\.\d+)?\s*\)$/.test(tag)) return false;
  const tagRun = solid[k];
  const last = solid[solid.length - 1];
  if (Math.abs(last.x + last.w - right) > Math.max(6, bodySize * 0.8)) return false;
  const rest = solid.slice(0, k);
  if (!rest.length) return false;
  const restEnd = Math.max(...rest.map((r) => r.x + r.w));
  if (tagRun.x - restEnd < bodySize * 2) return false;
  if (rest[0].x - left < bodySize * 2) return false;
  return rest.some((r) => /[=<>≤≥≈]/.test(r.str) || runIsMath(r));
}

/**
 * A tall brace or bracket built from pieces (cases, a matrix) reaches over
 * several baselines, so its rows arrive as separate lines. Every line inside
 * the delimiter's height that has something to its right is one formula.
 */
export function mergeDelimiterLines(lines: Line[]): Line[] {
  const out = lines.slice();
  const pieces: { x: number; top: number; bottom: number; size: number }[] = [];
  for (const l of out) {
    for (const r of l.runs) {
      if (r.font.math !== 'ext' || !r.codes?.length) continue;
      const g = cmexGlyph(r.codes[0]);
      if (!g || (g.kind !== 'delim' && g.kind !== 'piece')) continue;
      const b = runBox(r);
      pieces.push({ x: r.x, top: b.top, bottom: b.bottom, size: r.size });
    }
  }
  // Pieces at one x, touching vertically, are one delimiter.
  pieces.sort((a, b) => a.x - b.x || a.top - b.top);
  const tall: { x: number; top: number; bottom: number; size: number }[] = [];
  for (const p of pieces) {
    const t = tall.find((q) => Math.abs(q.x - p.x) < 1.5 && p.top <= q.bottom + p.size * 0.3 && p.bottom >= q.top - p.size * 0.3);
    if (t) {
      t.top = Math.min(t.top, p.top);
      t.bottom = Math.max(t.bottom, p.bottom);
    } else tall.push({ ...p });
  }
  for (const d of tall) {
    if (d.bottom - d.top < d.size * 2.2) continue;
    const mid = (l: Line) => (l.top + l.bottom) / 2;
    const group = out.filter((l) => mid(l) > d.top - 1 && mid(l) < d.bottom + 1 && l.right > d.x);
    if (group.length < 2) continue;
    const centre = (d.top + d.bottom) / 2;
    const host = group.slice().sort((a, b) => Math.abs(a.y - centre) - Math.abs(b.y - centre))[0];
    for (const l of group) {
      if (l === host) continue;
      host.runs = [...host.runs, ...l.runs];
      host.top = Math.min(host.top, l.top);
      host.bottom = Math.max(host.bottom, l.bottom);
      host.x = Math.min(host.x, l.x);
      host.right = Math.max(host.right, l.right);
      host.size = Math.max(host.size, l.size);
      if (l.rules) host.rules = [...(host.rules ?? []), ...l.rules];
      out.splice(out.indexOf(l), 1);
    }
    host.runs.sort((a, b) => a.x - b.x || a.i - b.i);
  }
  return out;
}

export function mergeFractionLines(lines: Line[], rules: HRule[], right?: number): Line[] {
  const eqLine = (l: Line) => right !== undefined && isEquationLine(l, right, -Infinity, 10);
  const out = lines.slice();
  // Two passes: a numerator can only join once its denominator has joined the line.
  for (let pass = 0; pass < 2; pass++)
  for (const ru of rules) {
    if (ru.x2 - ru.x1 > 200) continue;
    const spans = (r: TextRun) => r.x + r.w / 2 >= ru.x1 - 1 && r.x + r.w / 2 <= ru.x2 + 1;
    for (const part of out.slice()) {
      const solid = part.runs.filter((r) => !isSpace(r));
      if (!solid.length || solid.length > 12) continue;
      if (!solid.every((r) => spans(r))) continue;
      // A numerator or denominator of plain digits ("1" over f_s) is maths too.
      const allMath = solid.every((r) => runIsMath(r)) || (solid.length <= 3 && /^[\d.+\-−()]+$/.test(solid.map((r) => r.str.trim()).join('')));
      const below = part.top >= ru.y - 1;
      const above = part.bottom <= ru.y + 1;
      if (!below && !above) continue;
      if (Math.min(Math.abs(part.top - ru.y), Math.abs(part.bottom - ru.y)) > part.size * 1.2) continue;
      // The line it belongs to has the other half of the fraction across the bar.
      const host = out
        .filter((l) => l !== part && l.runs.some((r) => !isSpace(r) && spans(r) && (below ? runBox(r).bottom <= ru.y + 1 : runBox(r).top >= ru.y - 1)) && Math.abs(l.y - ru.y) < l.size * 1.1 && l.runs.some((r) => !spans(r) && !isSpace(r)))
        .sort((a, b) => Math.abs(a.y - ru.y) - Math.abs(b.y - ru.y))[0] ??
        // Neither half has joined yet: the line whose maths axis the bar sits on.
        out.find((l) => l !== part && l.y - ru.y > 0 && l.y - ru.y < l.size * 0.45 && l.runs.some((r) => !spans(r) && !isSpace(r)) && l.x < ru.x2 && l.right > ru.x1);
      if (!host) continue;
      // Words above or below a bar join only a numbered equation (2 IDTP over 2 IDTP + IDFP + IDFN).
      if (!allMath && !eqLine(host)) continue;
      host.runs = [...host.runs, ...part.runs].sort((a, b) => a.x - b.x || a.i - b.i);
      host.top = Math.min(host.top, part.top);
      host.bottom = Math.max(host.bottom, part.bottom);
      out.splice(out.indexOf(part), 1);
    }
  }
  // A numerator taken into the line of text above the formula (it sits close under that line) comes back.
  for (const ru of rules) {
    if (ru.x2 - ru.x1 > 200) continue;
    const spans = (r: TextRun) => r.x + r.w / 2 >= ru.x1 - 1 && r.x + r.w / 2 <= ru.x2 + 1 && !isSpace(r);
    const host = out.find((l) => l.runs.some((r) => spans(r) && r.y - r.size * 0.75 > ru.y - 1 && r.y - ru.y < r.size * 1.6) && l.runs.some((r) => !spans(r) && !isSpace(r) && Math.abs(r.y - l.y) < 1) && l.y - ru.y > 0 && l.y - ru.y < l.size * 0.45);
    if (!host || host.runs.some((r) => spans(r) && r.y < ru.y)) continue;
    for (const l of out) {
      if (l === host || l.y > ru.y - l.size * 0.3) continue;
      const solid = l.runs.filter((r) => !isSpace(r));
      const take = solid.filter((r) => spans(r) && r.y < ru.y - r.size * 0.1 && ru.y - r.y < r.size * 1.2);
      if (!take.length || take.length === solid.length) continue;
      const rest = solid.filter((r) => !take.includes(r));
      const gap = Math.min(...rest.map((r) => Math.max(take[0].x - (r.x + r.w), r.x - (take[take.length - 1].x + take[take.length - 1].w))));
      if (gap < take[0].size * 0.8) continue;
      l.runs = l.runs.filter((r) => !take.includes(r));
      l.x = Math.min(...rest.map((r) => r.x));
      l.right = Math.max(...rest.map((r) => r.x + r.w));
      host.runs = [...host.runs, ...take].sort((a, b) => a.x - b.x || a.i - b.i);
      host.top = Math.min(host.top, ...take.map((r) => r.y - r.size * 0.75));
      break;
    }
  }
  for (const l of out) {
    const rs = rules.filter((ru) => ru.x2 - ru.x1 <= 200 && ru.x1 >= l.x - 4 && ru.x2 <= l.right + 4 && ru.y >= l.top - 2 && ru.y <= l.bottom + 2);
    if (rs.length) l.rules = rs;
  }
  return out;
}

/* ================================================================= tables */

interface FoundTable {
  box: Box;
  runs: TextRun[];
  table: TableData;
}

function findTables(p: PageData, g: Graphic[], runs: TextRun[], bodySize: number, used: Set<Graphic>): FoundTable[] {
  const hr = g.filter((x) => x.kind !== 'image' && x.h <= 2.4 && x.w >= 30);
  const vr = g.filter((x) => x.kind !== 'image' && x.w <= 2.4 && x.h >= 6);
  // Group horizontal rules that share their left and right ends.
  const groups: Graphic[][] = [];
  // Far-apart rules of the same width still frame one table when everything
  // between them sits inside their width and falls into columns (a long table).
  const tableBetween = (top: Graphic, bottom: Graphic) => {
    const between = runs.filter((r) => !isSpace(r) && r.y > top.y && r.y < bottom.y);
    if (between.length < 4) return false;
    if (between.some((r) => r.x < top.x - 2 || r.x + r.w > top.x + top.w + 2)) return false;
    const box: Box = { x: top.x, y: top.y, w: top.w, h: bottom.y - top.y };
    try {
      return columnBands(buildLines(between, p.index), [], box, bodySize).length >= 2;
    } catch {
      return false;
    }
  };
  for (const r of hr.sort((a, b) => a.y - b.y)) {
    const grp = groups.find((gg) => Math.abs(gg[0].x - r.x) < 4 && Math.abs(gg[0].x + gg[0].w - (r.x + r.w)) < 4 && (r.y - gg[gg.length - 1].y < bodySize * 6 || (gg.length >= 2 && gg[1].y - gg[0].y < bodySize * 6 && tableBetween(gg[gg.length - 1], r))));
    if (grp) grp.push(r);
    else groups.push([r]);
  }
  const out: FoundTable[] = [];
  for (const grp of groups) {
    if (grp.length < 2) continue;
    const box: Box = { x: grp[0].x, y: grp[0].y, w: grp[0].w, h: grp[grp.length - 1].y + grp[grp.length - 1].h - grp[0].y };
    const inner = runs.filter((r) => r.x >= box.x - 2 && r.x + r.w <= box.x + box.w + 2 && r.y > box.y && r.y < box.y + box.h);
    const solid = inner.filter((r) => !isSpace(r));
    if (!solid.length) continue;
    const vrs = vr.filter((v) => v.x >= box.x - 3 && v.x <= box.x + box.w + 3 && v.y >= box.y - 3 && v.y + v.h <= box.y + box.h + 3);
    const lines = buildLines(inner, p.index);
    if (lines.length < 2 && !vrs.length) continue;
    // A table's text is split into columns; a framed paragraph is not.
    const cols = columnBands(lines, vrs, box, bodySize);
    if (cols.length < 2) continue;
    const rows: TableCell[][] = lines.map((l) => {
      const cells: TableCell[] = cols.map(() => ({ runs: [], span: 1 }));
      for (const r of l.runs) {
        const c = r.x + Math.min(r.w, 4) / 2;
        let idx = cols.findIndex((band) => c >= band.x1 - 2 && c <= band.x2 + 2);
        if (idx < 0) idx = cols.reduce((bi, band, k) => (Math.abs(band.x1 - r.x) < Math.abs(cols[bi].x1 - r.x) ? k : bi), 0);
        cells[idx].runs.push(r);
      }
      // A run spanning several bands makes a multicolumn cell. Walk the
      // columns and build a new row, so merging never shifts what is read.
      const merged: TableCell[] = [];
      for (let ci = 0; ci < cells.length; ) {
        const cell = cells[ci];
        const rs = cell.runs.filter((r) => !isSpace(r));
        let span = 1;
        if (rs.length) {
          const endX = Math.max(...rs.map((r) => r.x + r.w));
          while (ci + span < cols.length && endX > cols[ci + span].x1 + 2 && !cells[ci + span].runs.some((r) => !isSpace(r))) span++;
        }
        for (let q = 1; q < span; q++) cell.runs.push(...cells[ci + q].runs);
        merged.push({ ...cell, span });
        ci += span;
      }
      cells.length = 0;
      cells.push(...merged);
      return cells;
    });
    // Alignment per column from the cells' edges.
    const alignOf = (ci: number): 'l' | 'c' | 'r' => {
      const band = cols[ci];
      const lefts: number[] = [];
      const rights: number[] = [];
      const centres: number[] = [];
      for (const row of rows) {
        let k = 0;
        for (const cell of row) {
          if (k === ci && cell.span === 1) {
            const rs = cell.runs.filter((r) => !isSpace(r));
            if (rs.length) {
              const l = Math.min(...rs.map((r) => r.x));
              const r = Math.max(...rs.map((q) => q.x + q.w));
              lefts.push(l);
              rights.push(r);
              centres.push((l + r) / 2);
            }
          }
          k += cell.span;
        }
      }
      if (lefts.length < 2) return 'l';
      const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
      const sl = spread(lefts);
      const sr = spread(rights);
      const sc = spread(centres);
      void band;
      if (sl <= 1.5 && sl <= sr) return 'l';
      if (sr <= 1.5) return 'r';
      if (sc <= 2) return 'c';
      return sl <= sr ? 'l' : sr < sc ? 'r' : 'c';
    };
    const ruleAt: TableData['rules'] = new Array(rows.length + 1).fill('');
    const widths = grp.map((r) => r.h);
    const booktabs = grp.length === 3 && widths[0] > widths[1] * 1.3 && widths[2] > widths[1] * 1.3 && !vrs.length;
    grp.forEach((r, k) => {
      const yc = r.y + r.h / 2;
      let idx = lines.findIndex((l) => l.y > yc);
      if (idx < 0) idx = lines.length;
      ruleAt[idx] = booktabs ? (k === 0 ? 'top' : k === grp.length - 1 ? 'bottom' : 'mid') : 'hline';
    });
    const vrules = new Array(cols.length + 1).fill(false);
    for (const v of vrs) {
      const xc = v.x + v.w / 2;
      let idx = cols.findIndex((band) => xc < band.x1 + 1);
      if (idx < 0) idx = cols.length;
      vrules[idx] = true;
    }
    // Shaded rows (a filled rectangle behind a whole row).
    // Shading: filled rectangles inside the table, per cell.
    const fills = g.filter((x) => x.kind === 'fill' && x.h > 3 && x.w > 3 && x.y >= box.y - 2 && x.y + x.h <= box.y + box.h + 2 && x.x >= box.x - 2 && x.x + x.w <= box.x + box.w + 2);
    const shade: (string | null)[] = rows.map((row, ri) => {
      const l = lines[ri];
      let k = 0;
      for (const cell of row) {
        const band = cols[k];
        const bandEnd = cols[Math.min(cols.length - 1, k + cell.span - 1)];
        const cxm = (band.x1 + bandEnd.x2) / 2;
        const f = fills.find((ff) => cxm > ff.x && cxm < ff.x + ff.w && l.y - l.size * 0.3 > ff.y && l.y - l.size * 0.3 < ff.y + ff.h);
        if (f && f.color !== 'FFFFFF') cell.shade = f.color;
        k += cell.span;
      }
      const cs = row.map((c) => c.shade ?? null);
      return cs.every((c) => c && c === cs[0]) ? cs[0] : null;
    });
    for (const r of grp) used.add(r);
    for (const v of vrs) used.add(v);
    for (const f of fills) used.add(f);
    const colWidths = vrs.length >= 2 ? cols.map((c) => c.x2 - c.x1) : undefined;
    out.push({ box, runs: inner, table: { rows, cols: cols.map((_, k) => alignOf(k)), rules: ruleAt, vrules, shade, widths: colWidths } });
  }
  return out;
}

function columnBands(lines: Line[], vrs: Graphic[], box: Box, bodySize: number): { x1: number; x2: number }[] {
  if (vrs.length >= 2) {
    const xs = [...new Set(vrs.map((v) => Math.round(v.x + v.w / 2)))].sort((a, b) => a - b);
    const edges = [box.x, ...xs.filter((x) => x > box.x + 3 && x < box.x + box.w - 3), box.x + box.w];
    const bands: { x1: number; x2: number }[] = [];
    for (let k = 0; k + 1 < edges.length; k++) bands.push({ x1: edges[k], x2: edges[k + 1] });
    return bands;
  }
  // Without vertical rules: columns are the x ranges no gap ever crosses.
  const pieces: { x1: number; x2: number }[] = [];
  for (const l of lines) {
    const rs = l.runs.filter((r) => !isSpace(r));
    let cur: { x1: number; x2: number } | null = null;
    for (const r of rs) {
      if (cur && r.x - cur.x2 < bodySize * 0.9) cur.x2 = Math.max(cur.x2, r.x + r.w);
      else {
        if (cur) pieces.push(cur);
        cur = { x1: r.x, x2: r.x + r.w };
      }
    }
    if (cur) pieces.push(cur);
  }
  pieces.sort((a, b) => a.x1 - b.x1);
  const bands: { x1: number; x2: number }[] = [];
  for (const pc of pieces) {
    const last = bands[bands.length - 1];
    if (last && pc.x1 <= last.x2 + 1) last.x2 = Math.max(last.x2, pc.x2);
    else bands.push({ ...pc });
  }
  return bands;
}

/* ================================================================= blocks */

interface BuildCtx {
  bodySize: number;
  mathRules: HRule[];
  page: number;
  firstPage: boolean;
}

function isMathLine(l: Line): boolean {
  let math = 0;
  let words = 0;
  for (const r of l.runs) {
    const c = mathCharCount(r);
    math += c.math;
    // Words set small (subscripts such as "total" in E_total) belong to the formula.
    if (r.size >= l.size * 0.9) words += c.words;
  }
  return math > 0 && math >= (math + words) * 0.55;
}

function headingCandidate(l: Line, bodySize: number, bounds: { left: number; right: number }): boolean {
  const text = lineText(l);
  if (!text || text.length > 160) return false;
  const solid = l.runs.filter((r) => !isSpace(r));
  const words = solid.filter((r) => /\p{L}/u.test(r.str));
  if (!words.length) return false;
  if (solid.some((r) => r.font.math !== 'none')) return false;
  const letters = (rs: TextRun[]) => rs.reduce((n, r) => n + (r.str.match(/\p{L}/gu)?.length ?? 0), 0);
  const total = letters(words);
  const big = l.size >= bodySize * 1.12 && letters(words.filter((r) => r.size >= bodySize * 1.12)) >= total * 0.75;
  const allBold = words.every((r) => r.font.bold);
  const short = l.right - l.x < (bounds.right - bounds.left) * 0.8;
  if (big) return true;
  if (allBold && short && !/[.,;:]$/.test(text)) return true;
  return false;
}

function enumLabel(l: Line): { label: string; textX: number; rest: TextRun[] } | null {
  const solid = l.runs.filter((r) => !isSpace(r));
  if (!solid.length) return null;
  const first = solid[0];
  const str = first.str.trim();
  const next = solid[1];
  if (next) {
    const gap = next.x - (first.x + first.w);
    const bullet = (BULLETS.has(str) || first.glyph || /^[\uf000-\uf0ff]$/.test(str)) && first.font.math !== 'ext' && first.font.math !== 'letters';
    if (bullet && gap > first.size * 0.15) return { label: str || '•', textX: next.x, rest: l.runs.filter((r) => r !== first && r.x >= next.x - 0.5) };
    if (ENUM.test(str) && gap > first.size * 0.2) return { label: str, textX: next.x, rest: l.runs.filter((r) => r !== first && r.x >= next.x - 0.5) };
  }
  // "1. Text" or "• Text" in one run: cut the label off the run.
  const m = /^(\(?\d{1,3}[.)]|\(?[a-z][.)]|\([ivx]{1,5}\)|[•●▪◦–])\s+/.exec(first.str);
  if (m && solid.length) {
    const chars = Array.from(first.str);
    const n = Array.from(m[0]).length;
    const adv = first.adv && first.adv.length === chars.length ? first.adv : chars.map(() => 1 / chars.length);
    const frac = adv.slice(0, n).reduce((a, b) => a + b, 0);
    const restRun: TextRun = { ...first, str: chars.slice(n).join(''), x: first.x + first.w * frac, w: first.w * (1 - frac), adv: adv.slice(n).map((v) => v / Math.max(1e-6, 1 - frac)) };
    return { label: m[1], textX: restRun.x, rest: [restRun, ...l.runs.filter((r) => r !== first && r.x >= first.x)] };
  }
  return null;
}

function buildBlocks(seq: (Line | Block)[], cols: number[], colBounds: (col: number) => { left: number; right: number }, ctx: BuildCtx): Block[] {
  const out: Block[] = [];
  const { bodySize } = ctx;
  let para: Line[] = [];
  let paraGaps: number[] = [];
  let list: { ordered: boolean; items: ListItem[]; xs: number[] } | null = null;
  let listCol = 0;
  let seenBody = false;

  const centerOf = (l: Line, col: number) => {
    const b = colBounds(col);
    const lm = l.x - b.left;
    const rm = b.right - l.right;
    return { centered: lm > bodySize * 1.5 && Math.abs(lm - rm) < Math.max(4, (b.right - b.left) * 0.03), right: rm < 3 && lm > (b.right - b.left) * 0.3 };
  };

  const flushPara = (col: number) => {
    if (!para.length) return;
    const first = para[0];
    const b = colBounds(col);
    const allCentered = para.every((l) => centerOf(l, col).centered);
    const allRight = para.every((l) => centerOf(l, col).right);
    const indent = first.x - b.left > bodySize * 0.6 && first.x - b.left < bodySize * 4.5 && !allCentered && !allRight;
    out.push({ t: 'para', lines: para, align: allCentered ? 'center' : allRight ? 'right' : 'justify', indent, y: first.top, page: ctx.page, gapsBefore: paraGaps });
    para = [];
    paraGaps = [];
    if (!allCentered) seenBody = true;
  };
  const flushList = () => {
    if (!list) return;
    // Baseline of an item's last line to the next item's first line.
    const gaps = list.items.slice(1).map((it, k) => it.lines[0].y - list!.items[k].lines[list!.items[k].lines.length - 1].y).filter((d) => d > 0);
    const textX = list.items.find((it) => it.level === 0)?.lines[0].x ?? list.items[0].lines[0].x;
    out.push({ t: 'list', ordered: list.ordered, items: list.items, y: list.items[0].lines[0].top, page: ctx.page, itemGap: median(gaps), indent: textX - colBounds(listCol).left });
    list = null;
  };

  for (let k = 0; k < seq.length; k++) {
    const it = seq[k];
    const col = cols[k];
    if (!('runs' in it)) {
      flushPara(col);
      flushList();
      out.push(it);
      continue;
    }
    const l = it as Line;
    const b = colBounds(col);

    /* display formulas: consecutive maths lines */
    if ((isMathLine(l) || isEquationLine(l, b.right, b.left, bodySize)) && l.right - l.x < (b.right - b.left) * 0.95) {
      const zone: Line[] = [l];
      while (k + 1 < seq.length && 'runs' in seq[k + 1] && cols[k + 1] === col) {
        const n = seq[k + 1] as Line;
        const lastZ = zone[zone.length - 1];
        const gap = n.top - lastZ.bottom;
        const tagOnly = /^\(\s*[\w.]+\s*\)$/.test(lineText(n));
        if ((isMathLine(n) || tagOnly) && gap < bodySize * 1.1) {
          zone.push(n);
          k++;
        } else break;
      }
      // A one-line maths "zone" sitting inside a paragraph at the left margin is still a display
      // only if it is set apart (centred, or with space around it).
      const runs = zone.flatMap((z) => z.runs).filter((r) => !isSpace(r));
      const box: Box = {
        x: Math.min(...zone.map((z) => z.x)),
        y: Math.min(...zone.map((z) => z.top)),
        w: Math.max(...zone.map((z) => z.right)) - Math.min(...zone.map((z) => z.x)),
        h: Math.max(...zone.map((z) => z.bottom)) - Math.min(...zone.map((z) => z.top)),
      };
      let tag: string | null = null;
      const tagRun = runs.find((r) => /^\(\s*[\w.]+\s*\)$/.test(r.str.trim()) && r.x > (b.left + b.right) / 2 + (b.right - b.left) * 0.2);
      let mathRuns = runs;
      if (tagRun) {
        tag = tagRun.str.trim().slice(1, -1).trim();
        mathRuns = runs.filter((r) => r !== tagRun);
      }
      // Tag split into "(", "1", ")" runs.
      if (!tag) {
        const tail = runs.filter((r) => r.x > (b.left + b.right) / 2 + (b.right - b.left) * 0.25).sort((a, c) => a.x - c.x);
        const t = tail.map((r) => r.str).join('').trim();
        const rest = runs.filter((r) => !tail.includes(r));
        if (/^\(\s*[\w.]+\s*\)$/.test(t) && rest.length && tail[0].x - Math.max(...rest.map((r) => r.x + r.w)) > bodySize * 2) {
          tag = t.slice(1, -1).trim();
          mathRuns = rest;
        }
      }
      const rules = ctx.mathRules.filter((r) => r.x1 >= box.x - 3 && r.x2 <= box.x + box.w + 3 && r.y >= box.y - 3 && r.y <= box.y + box.h + 3);
      // Formula lines that are really part of a list item or paragraph text stay inline.
      const centred = centerOf({ ...l, x: box.x, right: box.x + box.w }, col).centered || box.x - b.left > bodySize * 2;
      if (centred || zone.length > 1 || rules.length) {
        flushPara(col);
        flushList();
        out.push({ t: 'math', runs: mathRuns, rules, tag, y: box.y, page: ctx.page, box });
        continue;
      }
    }

    /* headings */
    const centered = centerOf(l, col).centered;
    const titleArea = ctx.firstPage && !seenBody && centered;
    if (!titleArea && headingCandidate(l, bodySize, b) && (l.size >= bodySize * 1.12 || !enumLabelIsList(l, seq, k))) {
      flushPara(col);
      flushList();
      const lines = [l];
      // A heading that wraps continues on the next line in the same style.
      while (k + 1 < seq.length && 'runs' in seq[k + 1]) {
        const n = seq[k + 1] as Line;
        if (Math.abs(n.size - l.size) < 0.3 && n.top - lines[lines.length - 1].bottom < l.size * 0.6 && headingCandidate(n, bodySize, b) && !/^\d+(\.\d+)*\s/.test(lineText(n))) {
          lines.push(n);
          k++;
        } else break;
      }
      const text = lines.map(lineText).join(' ');
      const m = /^(\d+(?:\.\d+)*|[A-Z]|[IVX]+)\.?\s+(?=\S)/.exec(text);
      const words = l.runs.filter((r) => /\p{L}/u.test(r.str));
      const lead = words[words.length > 1 ? 1 : 0] ?? l.runs[0];
      out.push({
        t: 'heading',
        level: 0,
        number: m ? m[1] : null,
        lines,
        y: l.top,
        page: ctx.page,
        style: { size: l.size, bold: words.every((r) => r.font.bold), italic: words.every((r) => r.font.italic), color: lead.color ?? null, font: lead.font },
      });
      seenBody = true;
      continue;
    }

    /* list items */
    const lab = enumLabel(l);
    const prevLine = para.length ? para[para.length - 1] : list ? lastLine(list) : null;
    if (lab && !(para.length && prevLine && Math.abs(lab.textX - prevLine.x) < 1 && !list)) {
      flushPara(col);
      const ordered = !BULLETS.has(lab.label) && !/^[-]$/.test(lab.label) && lab.label !== '•';
      const labelX = l.x;
      if (!list || list.ordered !== ordered && list.xs.length === 1 && labelX <= list.xs[0] + 2) {
        flushList();
        list = { ordered, items: [], xs: [labelX] };
        listCol = col;
      }
      let level = list.xs.findIndex((x) => Math.abs(x - labelX) < 4);
      if (level < 0) {
        if (labelX > list.xs[list.xs.length - 1]) {
          list.xs.push(labelX);
          level = list.xs.length - 1;
        } else {
          level = 0;
        }
      }
      const restLine: Line = { ...l, runs: lab.rest, x: lab.textX };
      list.items.push({ label: lab.label, lines: [restLine], level });
      continue;
    }
    if (list) {
      const last = list.items[list.items.length - 1];
      const ll = last.lines[last.lines.length - 1];
      if (Math.abs(l.x - last.lines[0].x) < 3 && l.top - ll.bottom < bodySize * 0.9) {
        last.lines.push(l);
        continue;
      }
      flushList();
    }

    /* paragraphs */
    if (para.length) {
      const prev = para[para.length - 1];
      const gap = l.y - prev.y;
      const lineStep = Math.max(prev.dom, l.dom) * 1.22 + Math.max(0, l.size - l.dom) * 0.9;
      const indented = l.x - b.left > bodySize * 0.6 && l.x - b.left < bodySize * 4.5;
      const prevShort = prev.right < b.right - bodySize * 2;
      const sizeChange = Math.abs(prev.dom - l.dom) > 0.6;
      const prevCentered = centerOf(prev, col).centered;
      const curCentered = centerOf(l, col).centered;
      const bothCentered = prevCentered && curCentered;
      const breakHere =
        (gap > lineStep * (bothCentered ? 2.2 : 1.35)) ||
        (sizeChange && !bothCentered) ||
        prevCentered !== curCentered ||
        (indented && !curCentered && (prevShort || prev.x - b.left < bodySize * 0.5)) ||
        (prevShort && !prevCentered && !curCentered && /[.!?:)'"”]$/.test(lineText(prev)));
      if (breakHere) flushPara(col);
      else paraGaps.push(gap);
    }
    if (!para.length) paraGaps = [];
    para.push(l);
  }
  flushPara(cols[cols.length - 1] ?? 0);
  flushList();
  return out;
}

function lastLine(list: { items: ListItem[] }): Line {
  const it = list.items[list.items.length - 1];
  return it.lines[it.lines.length - 1];
}

/** "1. Text" lines in a numbered list are not headings even when bold. */
function enumLabelIsList(l: Line, seq: (Line | Block)[], k: number): boolean {
  const lab = enumLabel(l);
  if (!lab) return false;
  const n = seq[k + 1];
  if (n && 'runs' in n && enumLabel(n as Line)) return true;
  return l.size < 13 && lab.label.length < 4 && !/^\d+$/.test(lab.label);
}

/**
 * A list broken by a page break: the rest of the last item (a line starting
 * in lower case) and the bullets after it on the next page are read there as
 * paragraphs. They go back into the list.
 */
function continueListsOverPages(blocks: Block[]): void {
  for (let k = 0; k < blocks.length; k++) {
    const list = blocks[k];
    if (list.t !== 'list') continue;
    let j = k + 1;
    // Skip what belongs to the page edge (a rule under a running header).
    while (j < blocks.length && blocks[j].t === 'rule' && blocks[j].page > list.page) j++;
    if (j >= blocks.length || blocks[j].page !== list.page + 1) continue;
    let changed = false;
    const first = blocks[j];
    if (first.t === 'para' && /^\p{Ll}/u.test(lineText(first.lines[0]))) {
      const last = list.items[list.items.length - 1];
      last.lines.push(...first.lines);
      blocks.splice(j, 1);
      changed = true;
    }
    while (j < blocks.length && blocks[j].t === 'para') {
      const b = blocks[j] as Extract<Block, { t: 'para' }>;
      const l0 = b.lines[0];
      const solid = l0.runs.filter((r) => r.str.trim() || r.glyph);
      const head = solid[0];
      if (!head) break;
      const m = /^\s*([•●▪◦–])\s*/.exec(head.str);
      if (!m && !(head.glyph && solid.length > 1)) break;
      const label = m ? m[1] : '•';
      let runs: TextRun[];
      if (m && head.str.trim().length > m[0].trim().length) {
        const cut = m[0].length / head.str.length;
        runs = l0.runs.map((r) => (r === head ? { ...r, str: head.str.slice(m[0].length), x: head.x + head.w * cut, w: head.w * (1 - cut), adv: undefined } : r));
      } else runs = l0.runs.filter((r) => r !== head);
      const rest = runs.filter((r) => r.str.trim());
      const line: Line = { ...l0, runs, x: rest.length ? Math.min(...rest.map((r) => r.x)) : l0.x };
      list.items.push({ label, lines: [line, ...b.lines.slice(1)], level: list.items[0]?.level ?? 0 });
      blocks.splice(j, 1);
      changed = true;
    }
    void changed;
  }
}

/** Baselines of a block's first and last line (box edges for pictures). */
export function blockBaselines(b: Block): { first: number; last: number } {
  switch (b.t) {
    case 'heading':
    case 'para':
      return { first: b.lines[0].y, last: b.lines[b.lines.length - 1].y };
    case 'list': {
      const ls = b.items.flatMap((i) => i.lines);
      return { first: ls[0].y, last: ls[ls.length - 1].y };
    }
    case 'math':
      return { first: b.box.y + b.box.h * 0.7, last: b.box.y + b.box.h * 0.7 };
    case 'figure':
      return { first: b.region.y + b.region.h, last: b.caption ? b.caption[b.caption.length - 1].y : b.region.y + b.region.h };
    case 'table':
      return { first: b.box.y, last: b.box.y + b.box.h };
    case 'rule':
      return { first: b.y, last: b.y };
  }
}

/* =============================================================== headings */

function assignHeadingLevels(blocks: Block[], bodySize: number): void {
  const hs = blocks.filter((b): b is Extract<Block, { t: 'heading' }> => b.t === 'heading');
  if (!hs.length) return;
  // Numbered headings: the depth of the number is the level.
  const keyOf = (h: Extract<Block, { t: 'heading' }>) => `${Math.round(h.style.size * 2) / 2}|${h.style.bold ? 'b' : ''}${h.style.italic ? 'i' : ''}|${h.style.color ?? ''}`;
  const styles = [...new Set(hs.map(keyOf))].sort((a, b) => {
    const [sa, fa] = a.split('|');
    const [sb, fb] = b.split('|');
    return Number(sb) - Number(sa) || (fb.includes('b') ? 1 : 0) - (fa.includes('b') ? 1 : 0);
  });
  const levelByStyle = new Map<string, number>();
  // A style used by numbered headings takes the depth of their numbers.
  for (const st of styles) {
    const nums = hs.filter((h) => keyOf(h) === st && h.number && /^\d+(\.\d+)*$/.test(h.number)).map((h) => h.number!.split('.').length);
    if (nums.length) levelByStyle.set(st, Math.min(4, median(nums)));
  }
  let next = 1;
  for (const st of styles) {
    if (levelByStyle.has(st)) {
      next = Math.max(next, levelByStyle.get(st)! + 1);
      continue;
    }
    const size = Number(st.split('|')[0]);
    levelByStyle.set(st, Math.min(4, size >= bodySize * 1.12 || next === 1 ? next : Math.max(next, 3)));
    next++;
  }
  for (const h of hs) {
    h.level = levelByStyle.get(keyOf(h)) ?? 1;
    if (h.number && /^\d+(\.\d+)*$/.test(h.number)) h.level = Math.min(4, h.number.split('.').length);
  }
  // The document title: the biggest heading, used once, at the start of page 1.
  const first = hs[0];
  if (first && first.page === 0 && !first.number && first.style.size >= bodySize * 1.5 && hs.filter((h) => keyOf(h) === keyOf(first)).length === 1 && hs.every((h) => h === first || h.style.size < first.style.size)) {
    first.level = 0;
    // Everything else moves up a level when the title had taken the first one.
    const rest = hs.filter((h) => h !== first && !h.number);
    const minLevel = Math.min(...rest.map((h) => h.level), 99);
    if (minLevel > 1 && minLevel < 99) for (const h of rest) h.level = Math.max(1, h.level - (minLevel - 1));
  }
}

/* =============================================================== captions */

const FIG_CAP = /^(Figure|Fig\.?|FIGURE|Abbildung|Image|Chart|Graph|Diagram)\s*([0-9]+[a-z]?(?:[.-][0-9]+)?)\s*[:.–—-]\s*/;
const TAB_CAP = /^(Table|TABLE|Tab\.?)\s*([0-9]+[a-z]?(?:[.-][0-9]+)?)\s*[:.–—-]\s*/;
const FIG_CAP_LOOSE = /^(Figure|Fig\.?|FIGURE)\s*([0-9]+[a-z]?)\s+\S/;
const TAB_CAP_LOOSE = /^(Table|TABLE)\s*([0-9]+[a-z]?)\s+\S/;
/** A caption: "Figure 2: ..." - or "Figure 2 ..." when it is set as its own centred line. */
function isCaption(p: Extract<Block, { t: 'para' }>, kind: 'figure' | 'table'): boolean {
  const t = lineText(p.lines[0]);
  if ((kind === 'figure' ? FIG_CAP : TAB_CAP).test(t)) return true;
  return p.align === 'center' && (kind === 'figure' ? FIG_CAP_LOOSE : TAB_CAP_LOOSE).test(t);
}

function attachCaptions(blocks: Block[]): void {
  for (let k = 0; k < blocks.length; k++) {
    const b = blocks[k];
    if (b.t === 'figure') {
      const n = blocks[k + 1];
      if (n && n.t === 'para' && n.page === b.page && isCaption(n, 'figure') && n.lines[0].top - bottom(b.region) < 40) {
        b.caption = n.lines;
        blocks.splice(k + 1, 1);
        continue;
      }
      const pv = blocks[k - 1];
      if (pv && pv.t === 'para' && pv.page === b.page && isCaption(pv, 'figure') && b.region.y - pv.lines[pv.lines.length - 1].bottom < 30) {
        b.caption = pv.lines;
        blocks.splice(k - 1, 1);
        k--;
      }
    } else if (b.t === 'table') {
      const pv = blocks[k - 1];
      if (pv && pv.t === 'para' && pv.page === b.page && isCaption(pv, 'table') && b.box.y - pv.lines[pv.lines.length - 1].bottom < 30) {
        b.caption = pv.lines;
        b.captionAbove = true;
        blocks.splice(k - 1, 1);
        k--;
        continue;
      }
      const n = blocks[k + 1];
      if (n && n.t === 'para' && n.page === b.page && isCaption(n, 'table') && n.lines[0].top - bottom(b.box) < 40) {
        b.caption = n.lines;
        blocks.splice(k + 1, 1);
      }
    }
  }
}

/** "Figure 3:", "Fig. 3.", "Table 2 -" ... with the number in group 2. */
export const CAPTION_PREFIX = {
  figure: /^(Figure|Fig\.?|FIGURE|Abbildung|Image|Chart|Graph|Diagram)\s*([0-9]+[a-z]?(?:[.-][0-9]+)?)\s*[:.–—-]?\s*/,
  table: /^(Table|TABLE|Tab\.?)\s*([0-9]+[a-z]?(?:[.-][0-9]+)?)\s*[:.–—-]?\s*/,
};
export { lineText, right as boxRight };
export const mathOf = mathFromRuns;

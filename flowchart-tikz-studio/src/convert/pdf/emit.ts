import type { Block, DocStats, LayoutResult, Line, ListItem, Region, TableData } from './layout';
import { CAPTION_PREFIX, blockBaselines, lineText } from './layout';
import { inlineLatex, mathComment, rightPartStart, type InlineCtx, type MathHook } from './inline';
import { mathFromRuns } from './math';
import { classSize, escapeText, isBlackish, pt, sizeSwitch } from '../tex';
import type { ConversionReport } from '../project';

/**
 * Writes the LaTeX document for an analysed PDF: a preamble that reproduces
 * the page (paper size, margins, base size, font family, column layout) and
 * a body of ordinary, editable LaTeX - sections, paragraphs, lists, tables,
 * equations and figures.
 */

export interface EmitInput {
  layout: LayoutResult;
  /** Image file for each figure region. */
  figurePath: Map<Region, string>;
  /** Called for every formula; a picture returned replaces the rebuilt LaTeX. */
  onMath?: MathHook;
  report: ConversionReport;
  title?: string;
}

const LEVEL_CMD = ['section', 'section', 'subsection', 'subsubsection', 'paragraph'];

export function emitDocument(input: EmitInput): string {
  const { layout, figurePath, report } = input;
  const st = layout.stats;
  const cls = classSize(st.bodySize);
  const pkgs = new Set<string>();
  const ctx: InlineCtx & { captionPlain?: boolean } = { bodySize: st.bodySize, bodyFont: st.bodyFont, cls, rules: [], counters: { inlineMath: 0, strike: false, links: 0 }, left: st.textLeft, right: st.textRight, onMath: input.onMath };
  const ruled = headingRules(layout);

  const body: string[] = [];
  const counters = [0, 0, 0, 0, 0];
  // Captions styled differently from the text (Word's small, bold, coloured captions).
  const capBlock = layout.blocks.find((b) => (b.t === 'figure' || b.t === 'table') && b.caption) as Extract<Block, { t: 'figure' | 'table' }> | undefined;
  const capRun = capBlock?.caption?.[0].runs.find((r) => r.str.trim());
  let captionSetup = '';
  if (capRun) {
    const size = Math.abs(capRun.size - st.bodySize) / st.bodySize > 0.06 ? sizeSwitch(capRun.size, cls) : '';
    const color = capRun.color && !isBlackish(capRun.color) ? `\\color[HTML]{${capRun.color}}` : '';
    const bold = capRun.font.bold && !st.bodyFont.bold ? '\\bfseries' : '';
    const ital = capRun.font.italic && !st.bodyFont.italic ? '\\itshape' : '';
    const fam = familySwitch(capRun.font, st.bodyFont);
    const capLine = capBlock!.caption![0];
    const leftAligned = Math.abs(capLine.x - st.textLeft) < 3 && capLine.right - capLine.x < (st.textRight - st.textLeft) * 0.9;
    if (size || color || bold || ital || fam || leftAligned) {
      captionSetup = [
        '\\usepackage{caption}',
        `\\DeclareCaptionFont{fdcap}{${size}${fam}${bold}${ital}${color}}`,
        `\\captionsetup{font=fdcap,labelfont=fdcap${leftAligned ? ',justification=raggedright,singlelinecheck=false' : ''}}`,
      ].join('\n');
      ctx.captionPlain = true;
    }
  }
  let prev: Block | null = null;
  const docIndent = !st.parskip;

  // Where each page's content ends: a page that stops well short of the
  // bottom was ended on purpose (a slide, a cover, a chapter's last page).
  const pageEnd = new Map<number, number>();
  for (const b of layout.blocks) {
    try {
      const end = b.t === 'figure' ? b.region.y + b.region.h : b.t === 'rule' ? b.y : blockBaselines(b).last;
      pageEnd.set(b.page, Math.max(pageEnd.get(b.page) ?? 0, end));
    } catch {
      /* no measure: no forced break */
    }
  }
  const textH = Math.max(1, st.textBottom - st.textTop);
  // Formula pictures need graphicx wherever they appear.
  const hook = input.onMath;
  if (hook) {
    ctx.onMath = (...a) => {
      const pic = hook(...a);
      if (pic) pkgs.add('graphicx');
      return pic;
    };
  }
  for (const b of layout.blocks) {
    ctx.page = b.page;
    if (prev && b.page > prev.page && !st.twoColumn) {
      const end = pageEnd.get(prev.page) ?? st.textBottom;
      const nextIsChapter = b.t === 'heading' && b.level === 1;
      // In a LaTeX-made document a short page is usually a float that moved on, not a break the author made.
      const limit = latexMade(st) ? 0.4 : 0.7;
      if (end < st.textTop + textH * limit && !nextIsChapter) body.push('', '\\newpage');
    }
    // Whatever goes wrong with one block, the rest of the document is written.
    const mark = body.length;
    try {
    switch (b.t) {
      case 'heading': {
        report.headings++;
        if (b.level === 0) {
          // The title, set the way it looks.
          const t = inlineLatex(b.lines, ctx, { plainBold: true, plainSize: true, plainColor: true, plainItalic: true });
          const fmt = [sizeSwitch(b.style.size, cls), b.style.bold ? '\\bfseries' : '', b.style.italic ? '\\itshape' : '', familySwitch(b.style.font, st.bodyFont), b.style.color && !isBlackish(b.style.color) ? `\\color[HTML]{${b.style.color}}` : ''].filter(Boolean).join('');
          body.push('', `\\noindent{${fmt} ${t}\\par}`);
          break;
        }
        const lvl = Math.max(1, Math.min(4, b.level));
        const cmd = LEVEL_CMD[lvl];
        let text = inlineLatex(b.lines, ctx, { plainBold: true, plainSize: true, plainColor: true, plainItalic: b.style.italic });
        let star = '*';
        let pre = '';
        if (b.number && /^\d+(\.\d+)*$/.test(b.number)) {
          text = stripLeading(text, b.number);
          const parts = b.number.split('.').map(Number);
          if (lvl <= 3 && parts.length === lvl) {
            star = '';
            // Match LaTeX's counter to the document's own number.
            const expected = counters[lvl] + 1;
            const parentOk = parts.slice(0, -1).every((v, i) => v === counters[i + 1]);
            if (!parentOk || parts[parts.length - 1] !== expected) {
              for (let i = 1; i < lvl; i++) if (parts[i - 1] !== counters[i]) pre += `\\setcounter{${LEVEL_CMD[i]}}{${parts[i - 1]}}`;
              pre += `\\setcounter{${cmd}}{${parts[parts.length - 1] - 1}}`;
            }
            for (let i = 1; i < lvl; i++) counters[i] = parts[i - 1];
            counters[lvl] = parts[parts.length - 1];
            for (let i = lvl + 1; i < counters.length; i++) counters[i] = 0;
          }
        }
        body.push('', `${pre}\\${cmd}${star}{${text}}`);
        break;
      }
      case 'para': {
        report.paragraphs++;
        if (b.align === 'center' || b.align === 'right') {
          const env = b.align === 'center' ? 'center' : 'flushright';
          const rows = b.lines.map((l, i) => {
            const t = inlineLatex([l], ctx, { plainSize: true });
            const size = Math.abs(l.size - st.bodySize) / st.bodySize > 0.06 ? sizeSwitch(l.size, cls) : '';
            const wrapped = size ? `{${size} ${t}}` : t;
            // Extra space between lines, beyond the natural line distance.
            let sep = '';
            const n = b.lines[i + 1];
            if (n) {
              const natural = n.size * 1.2;
              const extra = n.y - l.y - natural;
              sep = extra > 2 ? `\\\\[${Math.round(extra)}pt]` : '\\\\';
            }
            return wrapped + sep;
          });
          body.push('', `\\begin{${env}}`, ...rows, `\\end{${env}}`);
          break;
        }
        // Lines with a part pushed to the right margin (dates, places) keep their line breaks.
        const flushed = b.lines.some((l) => rightPartStart(l, ctx) >= 0);
        const text = flushed ? b.lines.map((l) => inlineLatex([l], ctx)).join('\\\\\n') : inlineLatex(b.lines, ctx);
        const attached = prev && (prev.t === 'math' || prev.t === 'list') && !b.indent;
        const noindent = docIndent && !b.indent && !(prev && prev.t === 'heading') && !attached;
        if (attached) body.push(text);
        else body.push('', `${noindent ? '\\noindent ' : ''}${text}`);
        break;
      }
      case 'math': {
        report.equations++;
        const m = mathFromRuns(b.runs, b.rules, true);
        const pic = ctx.onMath?.(b.page, b.runs, b.rules, m.tex, true, m.confidence) ?? null;
        // On the formula's own baseline, so the number beside it sits where it did.
        const body1 = pic ? `\\raisebox{-${pt(pic.depth)}}{\\includegraphics[height=${pt(pic.h)}]{${pic.path}}}` : m.tex;
        const lines: string[] = [];
        if (pic) lines.push(mathComment(m.tex));
        if (b.tag) lines.push('\\begin{equation*}', body1, `\\tag{${escapeText(b.tag)}}`, '\\end{equation*}');
        else lines.push('\\[', body1, '\\]');
        // A display formula belongs to the paragraph around it.
        if (prev && prev.t === 'para' && prev.align === 'justify') body.push(...lines);
        else body.push('', '\\noindent', ...lines);
        pkgs.add('amsmath');
        break;
      }
      case 'list': {
        report.lists++;
        // "... are:" followed by a list: the list is part of that paragraph.
        const lead = prev && prev.t === 'para' && prev.align === 'justify' && /:\s*$/.test(lineText(prev.lines[prev.lines.length - 1]));
        // Documents not made by LaTeX keep their own spacing between items.
        let opts = '';
        // LaTeX-made documents get one measured list spacing for the whole document (\setlist).
        if (!latexMade(st) && b.itemGap > 0) {
          const sep = Math.max(0, b.itemGap - st.lineGap);
          opts = `[itemsep=${pt(sep)},parsep=0pt,topsep=${pt(Math.max(0, Math.min(sep, 6)))}${b.indent > 4 ? `,leftmargin=${pt(b.indent)}` : ''}]`;
          pkgs.add('enumitem');
        }
        body.push(...(lead ? [] : ['']), ...emitList(b.items, b.ordered, ctx, opts));
        // Before a new entry (not a heading) the page shows more space than the list's own end.
        const nx = layout.blocks[layout.blocks.indexOf(b) + 1];
        if (latexMade(st) && nx && nx.page === b.page && (nx.t === 'para' || nx.t === 'list')) body.push(LIST_AFTER);
        break;
      }
      case 'figure': {
        report.figures++;
        const path = figurePath.get(b.region);
        if (!path) break;
        pkgs.add('graphicx');
        pkgs.add('float');
        const textW = st.textRight - st.textLeft;
        const colW = st.twoColumn ? (textW - 10) / 2 : textW;
        const w = b.region.w >= colW * 0.985 ? '\\linewidth' : pt(b.region.w);
        const env = b.spanning ? 'figure*' : 'figure';
        const centred = Math.abs(b.region.x + b.region.w / 2 - (st.textLeft + st.textRight) / 2) < Math.max(8, textW * 0.04) || st.twoColumn;
        const lines = [`\\begin{${env}}[${b.spanning ? 't' : 'H'}]`];
        if (centred) lines.push('\\centering');
        const offset = b.region.x - st.textLeft;
        // Never taller than the text block (a figure that fills its page), whatever its width.
        const maxH = b.caption ? '0.88\\textheight' : '\\textheight';
        lines.push(`${!centred && offset > 2 ? `\\hspace*{${pt(offset)}}` : ''}\\includegraphics[width=${w},height=${maxH},keepaspectratio]{${path}}`);
        if (b.caption) lines.push(`\\caption{${captionText(b.caption, 'figure', ctx)}}`);
        lines.push(`\\end{${env}}`);
        body.push('', ...lines);
        break;
      }
      case 'table': {
        report.tables++;
        pkgs.add('float');
        const tl = emitTable(b.table, ctx, pkgs);
        const cap = b.caption ? `\\caption{${captionText(b.caption, 'table', ctx)}}` : '';
        body.push('', '\\begin{table}[H]', '\\centering', ...(cap && b.captionAbove ? [cap] : []), ...tl, ...(cap && !b.captionAbove ? [cap] : []), '\\end{table}');
        break;
      }
      case 'rule':
        if (ruled.skip.has(b)) break;
        body.push('', `\\noindent\\rule{${b.w >= st.textRight - st.textLeft - 2 ? '\\linewidth' : pt(b.w)}}{${pt(Math.max(0.2, b.th))}}`);
        break;
    }
    } catch {
      body.length = mark;
      const plain = plainText(b);
      if (plain) body.push('', plain);
      report.fallbacks = (report.fallbacks ?? 0) + 1;
    }
    prev = b;
  }
  report.inlineMath += ctx.counters.inlineMath;
  report.links += ctx.counters.links;
  if (report.fallbacks) report.notes.push(`${report.fallbacks} passage${report.fallbacks > 1 ? 's' : ''} could not be rebuilt with ${report.fallbacks > 1 ? 'their' : 'its'} formatting and ${report.fallbacks > 1 ? 'were' : 'was'} kept as plain text.`);

  listSpacing.top = 0;
  listSpacing.after = 0;
  const pre = preamble(st, cls, pkgs, ctx, layout, report, input.title, ruled);
  const after = listSpacing.after > 1 ? `\\vspace{${pt(listSpacing.after)}}` : null;
  const doc = body.flatMap((l) => (l === LIST_AFTER ? (after ? [after] : []) : [l]));
  return [...pre, ...(captionSetup ? [captionSetup] : []), '', '\\begin{document}', ...(st.ragged ? ['\\RaggedRight'] : []), ...doc, '', '\\end{document}', ''].join('\n');
}

/** \\sffamily / \\rmfamily when a heading's font differs in kind from the body's. */
function familySwitch(f: { serif: boolean; mono: boolean }, body: { serif: boolean; mono: boolean }): string {
  if (f.mono && !body.mono) return '\\ttfamily';
  if (!f.serif && !f.mono && body.serif) return '\\sffamily';
  if (f.serif && !body.serif) return '\\rmfamily';
  return '';
}

function stripLeading(text: string, number: string): string {
  const esc = number.replace(/\./g, '\\.');
  return text.replace(new RegExp(`^${esc}\\.?\\s*`), '').trim();
}

function captionText(lines: Line[], kind: 'figure' | 'table', ctx: InlineCtx & { captionPlain?: boolean }): string {
  const p = !!ctx.captionPlain;
  const t = inlineLatex(lines, ctx, { plainSize: true, plainBold: p, plainColor: p, plainItalic: p });
  // Remove "Figure 3:" - LaTeX numbers captions itself.
  const raw = lineText(lines[0]);
  const m = CAPTION_PREFIX[kind].exec(raw);
  if (!m) return t;
  const label = m[0].trim();
  const idx = t.indexOf(label.split(/\s+/)[0]);
  if (idx < 0) return t;
  // Drop the escaped prefix from the LaTeX, matching on its plain words.
  const numberEnd = t.indexOf(m[2], idx);
  if (numberEnd < 0) return t;
  let rest = t.slice(numberEnd + m[2].length);
  rest = rest.replace(/^\}*\s*[:.–—-]?\s*/, '');
  // Unbalanced braces from a styled prefix ("\textbf{Figure 1:}") are dropped with it.
  let depth = 0;
  for (const ch of rest) depth += ch === '{' ? 1 : ch === '}' ? -1 : 0;
  while (depth < 0 && rest.includes('}')) {
    rest = rest.replace('}', '');
    depth++;
  }
  return rest.trim();
}

/** A document typeset by LaTeX itself (Computer Modern / Latin Modern). */
function latexMade(st: DocStats): boolean {
  return st.bodyFont.family === 'cm' || st.bodyFont.family === 'lm';
}

function emitList(items: ListItem[], ordered: boolean, ctx: InlineCtx, opts = ''): string[] {
  const out: string[] = [];
  const stack: boolean[] = [];
  const open = (ord: boolean) => {
    out.push(`${'  '.repeat(stack.length)}\\begin{${ord ? 'enumerate' : 'itemize'}}${opts}`);
    stack.push(ord);
  };
  const close = () => {
    const ord = stack.pop();
    out.push(`${'  '.repeat(stack.length)}\\end{${ord ? 'enumerate' : 'itemize'}}`);
  };
  const plainNumbers = ordered && items.filter((i) => i.level === 0).every((it, k) => it.label.replace(/[.)]/g, '') === String(k + 1) && /^\d+\.$/.test(it.label));
  for (const it of items) {
    const ord = ordered && !/^[•\-–—*·]$/.test(it.label);
    while (stack.length > it.level + 1) close();
    while (stack.length < it.level + 1) open(ord);
    const text = inlineLatex(it.lines, ctx);
    const isDot = ['•', '', '●'].includes(it.label);
    const isDash = it.label === '–' || it.label === '-';
    // LaTeX's own bullets are \textbullet, then --, then *, then a centred dot.
    const plainBullet = !ord && ((isDot && it.level === 0) || (isDash && it.level === 1));
    const named = isDot
      ? '\\textbullet'
      : ['▪', '■', ''].includes(it.label)
        ? '\\raisebox{0.15ex}{\\tiny$\\blacksquare$}'
        : ['◦', '○'].includes(it.label)
          ? '$\\circ$'
          : escapeText(it.label);
    const label = (ord && plainNumbers && it.level === 0) || plainBullet ? '' : `[${named}]`;
    out.push(`${'  '.repeat(stack.length)}\\item${label} ${text}`);
  }
  while (stack.length) close();
  return out;
}

function emitTable(t: TableData, ctx: InlineCtx, pkgs: Set<string>): string[] {
  const fixed = (c: 'l' | 'c' | 'r', w: number) => {
    pkgs.add('array');
    const al = c === 'r' ? '\\raggedleft' : c === 'c' ? '\\centering' : '\\raggedright';
    return `>{${al}\\arraybackslash}p{${pt(Math.max(8, w - 12.8))}}`;
  };
  const colSpec = t.cols.map((c, i) => `${t.vrules[i] ? '|' : ''}${t.widths ? fixed(c, t.widths[i]) : c}`).join('') + (t.vrules[t.cols.length] ? '|' : '');
  const out = [`\\begin{tabular}{${colSpec}}`];
  const ruleCmd = (r: TableData['rules'][number]) => {
    if (!r) return '';
    if (r === 'hline') return '\\hline';
    pkgs.add('booktabs');
    return r === 'top' ? '\\toprule' : r === 'mid' ? '\\midrule' : '\\bottomrule';
  };
  t.rows.forEach((row, ri) => {
    const rc = ruleCmd(t.rules[ri]);
    if (rc) out.push(rc);
    const cells = row.map((cell) => {
      const line: Line = {
        runs: cell.runs,
        x: Math.min(...cell.runs.map((r) => r.x)),
        right: Math.max(...cell.runs.map((r) => r.x + r.w)),
        y: cell.runs[0]?.y ?? 0,
        top: 0,
        bottom: 0,
        size: Math.max(...cell.runs.map((r) => r.size), ctx.bodySize),
        dom: ctx.bodySize,
        page: 0,
      };
      let text = cell.runs.length ? inlineLatex([line], ctx) : '';
      if (cell.shade && !t.shade[ri] && !isBlackish(cell.shade)) {
        text = `\\cellcolor[HTML]{${cell.shade}}${text}`;
        pkgs.add('xcolor-table');
      }
      return cell.span > 1 ? `\\multicolumn{${cell.span}}{c}{${text}}` : text;
    });
    const shade = t.shade[ri];
    const prefix = shade && !isBlackish(shade) ? `\\rowcolor[HTML]{${shade}}` : '';
    if (prefix) pkgs.add('xcolor-table');
    out.push(`${prefix}${cells.join(' & ')} \\\\`);
  });
  const last = ruleCmd(t.rules[t.rows.length]);
  if (last) out.push(last);
  out.push('\\end{tabular}');
  return out;
}

/** A block as plain, safely escaped text: the fallback when it cannot be rebuilt. */
function plainText(b: Block): string {
  try {
    const ofLines = (ls: Line[]) => ls.map((l) => escapeText(lineText(l))).join(' ');
    switch (b.t) {
      case 'heading':
      case 'para':
        return ofLines(b.lines);
      case 'list':
        return b.items.map((it) => `${escapeText(it.label)} ${ofLines(it.lines)}`).join('\\\\\n');
      case 'math':
        return escapeText(b.runs.map((r) => r.str).join(' ').replace(/\s+/g, ' ').trim());
      case 'table':
        return b.table.rows.map((row) => row.map((c) => escapeText(c.runs.map((r) => r.str).join(' ').trim())).join(' \\quad ')).join('\\\\\n');
      default:
        return '';
    }
  } catch {
    return '';
  }
}

/* ============================================================== preamble */

/**
 * List spacing measured for a LaTeX-made document, shared by the preamble
 * (\\setlist, heading space) and the body (space after a list before a new
 * entry). Reset for every conversion.
 */
const listSpacing = { top: 0, after: 0 };
const LIST_AFTER = '%%FLOWTIKZ-LIST-AFTER%%';

/** The space between paragraphs beyond the line distance, measured on the page (0 or more). */
function parskipOf(layout: LayoutResult, st: DocStats): number {
  const gaps: number[] = [];
  layout.blocks.forEach((b, k) => {
    const pv = layout.blocks[k - 1];
    if (b.t === 'para' && pv && pv.t === 'para' && pv.page === b.page && b.align === 'justify' && pv.align === 'justify') gaps.push(blockBaselines(b).first - blockBaselines(pv).last);
  });
  if (!gaps.length) return 0;
  const g = [...gaps].sort((a, c) => a - c)[Math.floor(gaps.length / 2)] - st.lineGap;
  return Math.max(0, Math.min(g, st.bodySize * 3));
}

/**
 * A rule drawn right under every heading of a level is part of the heading's
 * look: it goes into \\titleformat and the separate rules are left out.
 */
function headingRules(layout: LayoutResult): { skip: Set<Block>; byLevel: Map<number, { th: number; gap: number; color?: string; after: number }> } {
  const skip = new Set<Block>();
  const byLevel = new Map<number, { th: number; gap: number; color?: string; after: number }>();
  const textW = layout.stats.textRight - layout.stats.textLeft;
  for (let lvl = 1; lvl <= 3; lvl++) {
    const hs: { h: Extract<Block, { t: 'heading' }>; r: Extract<Block, { t: 'rule' }>; next?: Block }[] = [];
    let total = 0;
    layout.blocks.forEach((b, k) => {
      if (b.t !== 'heading' || b.level !== lvl) return;
      total++;
      const r = layout.blocks[k + 1];
      if (r && r.t === 'rule' && r.page === b.page && r.w >= textW * 0.9 && r.y - blockBaselines(b).last < b.style.size * 1.6 && r.y > blockBaselines(b).last) hs.push({ h: b, r, next: layout.blocks[k + 2] });
    });
    if (!hs.length || hs.length < total * 0.6) continue;
    const med = (xs: number[]) => [...xs].sort((a, c) => a - c)[Math.floor(xs.length / 2)];
    const gap = med(hs.map((x) => x.r.y - (blockBaselines(x.h).last + x.h.style.size * 0.22)));
    const afters = hs.filter((x) => x.next && x.next.page === x.h.page && x.next.t !== 'heading').map((x) => blockBaselines(x.next!).first - (x.r.y + x.r.th));
    for (const x of hs) skip.add(x.r);
    byLevel.set(lvl, { th: med(hs.map((x) => x.r.th)), gap: Math.max(0, gap), color: hs[0].r.color, after: afters.length ? med(afters) : 8 });
  }
  return { skip, byLevel };
}

function preamble(st: DocStats, cls: 10 | 11 | 12, pkgs: Set<string>, ctx: InlineCtx, layout: LayoutResult, report: ConversionReport, title?: string, ruled?: ReturnType<typeof headingRules>): string[] {
  const opts = [`${cls}pt`];
  if (st.twoColumn) opts.push('twocolumn');
  const fam = st.bodyFont.family;
  // Classic Computer Modern (CMR10...) is the OT1 encoding LaTeX starts with;
  // everything else is set in T1 like modern documents.
  const ot1 = fam === 'cm' && /^CM/.test(st.bodyFont.name);
  const out = [
    `% Converted from PDF by FlowTikZ${title ? `: ${title.replace(/[\r\n%]/g, ' ')}` : ''}`,
    `\\documentclass[${opts.join(',')}]{article}`,
    ...(ot1 ? [] : ['\\usepackage[T1]{fontenc}']),
    '\\usepackage[utf8]{inputenc}',
  ];
  // Body font family.
  const fontNote = (what: string) => report.fonts.push(`${st.bodyFont.name} → ${what}`);
  if (ot1) {
    fontNote('Computer Modern (LaTeX default)');
  } else if (fam === 'cm' || fam === 'lm') {
    out.push('\\usepackage{lmodern}');
    fontNote('Latin Modern (Computer Modern)');
  } else if (fam === 'times' || fam === 'cambria' || fam === 'georgia' || fam === 'garamond') {
    out.push('\\usepackage{mathptmx}');
    fontNote(fam === 'times' ? 'Times (mathptmx)' : 'Times (mathptmx), the closest standard serif');
  } else if (fam === 'palatino') {
    out.push('\\usepackage{mathpazo}');
    fontNote('Palatino (mathpazo)');
  } else if (fam === 'helvetica' || fam === 'arial' || fam === 'calibri' || !st.bodyFont.serif && !st.bodyFont.mono) {
    out.push('\\usepackage[scaled=0.92]{helvet}', '\\renewcommand{\\familydefault}{\\sfdefault}');
    fontNote(fam === 'helvetica' || fam === 'arial' ? 'Helvetica' : 'Helvetica, the closest standard sans-serif');
  } else if (st.bodyFont.mono) {
    out.push('\\usepackage{courier}', '\\renewcommand{\\familydefault}{\\ttdefault}');
    fontNote('Courier');
  } else {
    out.push('\\usepackage{lmodern}');
    fontNote('Latin Modern');
  }
  // The page: paper size and the text block where the PDF has it.
  const firstBaselines: number[] = [];
  for (const p of new Set(layout.blocks.map((b) => b.page))) {
    const ys = layout.blocks.filter((b) => b.page === p).map((b) => b.y);
    if (ys.length) firstBaselines.push(Math.min(...ys));
  }
  let top = Math.max(18, Math.min(...firstBaselines, st.textTop));
  let left = Math.max(18, st.textLeft);
  let rightM = Math.max(18, st.pageW - st.textRight);
  let bottomM = Math.max(18, st.pageH - st.textBottom);
  // A page with little or no text (a scan, a page of charts) gives no real text block:
  // use margins the page can hold, so pictures always have room.
  const fit = (a: number, b: number, span: number) => a + b <= span - Math.min(144, span * 0.5) && Number.isFinite(a + b);
  if (!fit(left, rightM, st.pageW)) left = rightM = Math.min(36, st.pageW * 0.06);
  if (!fit(top, bottomM, st.pageH) || !Number.isFinite(Math.min(...firstBaselines, st.textTop))) top = bottomM = Math.min(36, st.pageH * 0.05);
  // PDF units are big points (1/72 in); TeX's pt is 1/72.27 in.
  const bp = (v: number) => `${Math.round(v * 100) / 100}bp`;
  out.push(`\\usepackage[paperwidth=${bp(st.pageW)},paperheight=${bp(st.pageH)},left=${bp(left)},right=${bp(rightM)},top=${bp(top)},bottom=${bp(bottomM)}${st.pageNumbers ? '' : ',nofoot'}]{geometry}`);
  out.push('\\usepackage{amsmath,amssymb}');
  out.push(pkgs.has('xcolor-table') ? '\\usepackage[table]{xcolor}' : '\\usepackage{xcolor}');
  out.push('\\usepackage{graphicx}');
  if (pkgs.has('float') || layout.blocks.some((b) => b.t === 'figure' || b.t === 'table')) out.push('\\usepackage{float}');
  if (pkgs.has('booktabs')) out.push('\\usepackage{booktabs}');
  if (pkgs.has('array')) out.push('\\usepackage{array}');
  if (pkgs.has('enumitem')) out.push('\\usepackage{enumitem}');
  // Line spacing of documents not made by LaTeX (Word's "single" is wider than LaTeX's).
  const natural = cls === 10 ? 12 : cls === 11 ? 13.6 : 14.5;
  const ratio = st.lineGap / natural;
  if (!latexMade(st) && Math.abs(ratio - 1) > 0.03 && ratio > 0.8 && ratio < 2.5) out.push(`\\linespread{${Math.round(ratio * 1000) / 1000}}`);
  if (st.ragged) out.push('\\usepackage{ragged2e}');
  // Lists in LaTeX-made documents: one spacing, measured, when it is not LaTeX's own.
  if (latexMade(st)) {
    const med = (xs: number[]) => [...xs].sort((a, c) => a - c)[Math.floor(xs.length / 2)];
    const lists = layout.blocks.map((b, k) => ({ b, pv: layout.blocks[k - 1] })).filter((x): x is { b: Extract<Block, { t: 'list' }>; pv: Block } => x.b.t === 'list');
    const seps = lists.filter((x) => x.b.itemGap > 0).map((x) => x.b.itemGap - st.lineGap);
    const tops = lists.filter((x) => x.pv && x.pv.page === x.b.page && (x.pv.t === 'para' || x.pv.t === 'heading')).map((x) => blockBaselines(x.b).first - blockBaselines(x.pv).last - st.lineGap);
    const ps = st.parskip ? parskipOf(layout, st) : 0;
    const nexts = layout.blocks.map((b, k) => ({ b, nx: layout.blocks[k + 1] })).filter((x) => x.b.t === 'list' && x.nx && x.nx.page === x.b.page && (x.nx.t === 'para' || x.nx.t === 'list')).map((x) => blockBaselines(x.nx!).first - blockBaselines(x.b).last - st.lineGap);
    if (seps.length || tops.length) {
      const sep = seps.length ? Math.max(0, med(seps)) : 0;
      const top = tops.length ? Math.max(0, med(tops) - ps) : 0;
      const indents = lists.map((x) => x.b.indent).filter((v) => v > 2);
      const lm = indents.length ? med(indents) : 0;
      if (Math.abs(sep - 6) > 1.5 || Math.abs(top - 8) > 2 || nexts.length) {
        // More space after a list than before it (a new entry follows): the difference goes after.
        const extra = nexts.length ? med(nexts) - ps - top : 0;
        // The extra space after a list goes in only before a new entry (see the body), never before a heading.
        out.push('\\usepackage{enumitem}', `\\setlist{itemsep=${pt(sep)},parsep=0pt,topsep=${pt(top)},partopsep=0pt${lm ? `,leftmargin=${pt(lm)}` : ''}}`);
        listSpacing.top = top;
        listSpacing.after = extra > 1 ? extra : 0;
        pkgs.delete('enumitem');
      }
    }
  }
  if (st.parskip) {
    out.push('\\usepackage{parskip}');
    // The space between paragraphs, measured baseline to baseline.
    out.push(`\\setlength{\\parskip}{${pt(parskipOf(layout, st))}}`);
  }
  else {
    const defaultIndent = cls === 10 ? 15 : cls === 11 ? 17 : 18;
    if (st.parIndent > 2 && Math.abs(st.parIndent - defaultIndent) > 2) out.push(`\\setlength{\\parindent}{${pt(st.parIndent)}}`);
    // The first paragraph after a heading is indented too (LaTeX's default leaves it flush).
    const afterHeading = layout.blocks.filter((b, k) => b.t === 'para' && b.align === 'justify' && layout.blocks[k - 1]?.t === 'heading') as Extract<Block, { t: 'para' }>[];
    if (afterHeading.length >= 2 && afterHeading.filter((b) => b.indent).length > afterHeading.length * 0.6) out.push('\\usepackage{indentfirst}');
  }
  // Headings in fonts other than LaTeX's own keep their size, weight and colour.
  const hs = layout.blocks.filter((b): b is Extract<Block, { t: 'heading' }> => b.t === 'heading');
  const texFont = st.bodyFont.family === 'cm' || st.bodyFont.family === 'lm';
  const defaultSize = (lvl: number) => (lvl === 1 ? (cls === 12 ? 17.28 : 14.4) : lvl === 2 ? (cls === 12 ? 14.4 : 12) : cls === 12 ? 12 : cls === 11 ? 10.95 : 10);
  const differs = (lvl: number) => {
    const h = hs.find((x) => x.level === lvl);
    if (!h) return false;
    return !texFont || Math.abs(h.style.size - defaultSize(lvl)) / defaultSize(lvl) > 0.06 || (!!h.style.color && !isBlackish(h.style.color)) || !h.style.bold || h.style.italic || !!ruled?.byLevel.has(lvl);
  };
  if (hs.length && [1, 2, 3].some(differs)) {
    out.push('\\usepackage{titlesec}');
    for (let lvl = 1; lvl <= 3; lvl++) {
      const h = hs.find((x) => x.level === lvl);
      if (!h || !differs(lvl)) continue;
      const fmt = [sizeSwitch(h.style.size, cls) || '\\normalsize', familySwitch(h.style.font, st.bodyFont), h.style.bold ? '\\bfseries' : '', h.style.italic ? '\\itshape' : '', h.style.color && !isBlackish(h.style.color) ? `\\color[HTML]{${h.style.color}}` : '']
        .filter(Boolean)
        .join('');
      const cmd = LEVEL_CMD[lvl];
      const rule = ruled?.byLevel.get(lvl);
      const ruleCode = rule ? `[{${rule.gap > 0.3 ? `\\vspace{${pt(rule.gap)}}` : ''}${(rule.color && !isBlackish(rule.color)) || (h.style.color && !isBlackish(h.style.color)) ? `{\\color[HTML]{${rule.color && /^[0-9A-F]{6}$/i.test(rule.color) ? rule.color.toUpperCase() : '000000'}}\\titlerule[${pt(rule.th)}]}` : `\\titlerule[${pt(rule.th)}]`}}]` : '';
      out.push(`\\titleformat{\\${cmd}}{${fmt}}{\\the${cmd}}{1em}{}${ruleCode}`);
      // Space above and below, as measured between baselines on the page.
      const before: number[] = [];
      const after: number[] = [];
      layout.blocks.forEach((b, k) => {
        if (b.t !== 'heading' || b.level !== lvl) return;
        const pv = layout.blocks[k - 1];
        const nx = layout.blocks[k + 1];
        const hb = blockBaselines(b);
        // A list ends with \\addvspace{topsep}, which merges with (does not add to) the heading's own space.
        if (pv && pv.page === b.page && (pv.t === 'para' || pv.t === 'list')) before.push(hb.first - blockBaselines(pv).last);
        if (nx && nx.page === b.page && (nx.t === 'para' || nx.t === 'list')) after.push(blockBaselines(nx).first - hb.last);
      });
      const med = (xs: number[]) => [...xs].sort((a, c) => a - c)[Math.floor(xs.length / 2)];
      if (before.length || after.length) {
        const ps = st.parskip ? parskipOf(layout, st) : 0;
        const b0 = before.length ? Math.max(0, med(before) - h.style.size * 1.2 - ps) : 12;
        // With a rule under the heading the space after is measured from the rule, to the next line's top.
        const a0 = rule ? Math.max(0, rule.after - st.bodySize * 0.72 - ps) : after.length ? Math.max(0, med(after) - st.lineGap - ps) : 6;
        out.push(`\\titlespacing*{\\${cmd}}{0pt}{${pt(b0)}}{${pt(a0)}}`);
      }
    }
  }
  if (ctx.counters.strike) out.push('\\newcommand{\\fdstrike}[1]{\\begingroup\\setbox0\\hbox{#1}\\rlap{\\rule[0.55ex]{\\wd0}{0.4pt}}\\box0\\endgroup}');
  if (!st.pageNumbers) out.push('\\pagestyle{empty}');
  if (ctx.counters.links) out.push('\\usepackage[hidelinks]{hyperref}');
  return out;
}

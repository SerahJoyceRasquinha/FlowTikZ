import type { XmlElement, XmlNode } from '../../import/xml/parser';
import { at, child, descendants, firstDesc, kids, ln } from './ooxml';
import { mergeRun, parsePPr, parseRPr, type ParaProps, type RunProps, type Styles, type Theme } from './styles';

/**
 * Documents made without Word's styles: everything set by hand, often by a
 * PDF-to-Word converter (a line break at the end of every line, hyphens
 * where the PDF broke words, an empty paragraph to start every page, headings
 * that are just bold text in a bigger font, bullets typed as "•").
 *
 * Their XML has the formatting but not the structure, so the structure is
 * worked out from the formatting before the document is converted: the text
 * is joined back into paragraphs, and headings, lists, captions and
 * equations are recognised by how they are set.
 */

export type FlatRole =
  | { kind: 'heading'; level: number; number: string | null }
  | { kind: 'list'; bullet: string; prefix: number; left: number; hanging: number }
  | { kind: 'caption'; type: 'figure' | 'table'; label: string; text: string; titleFrom?: XmlElement }
  | { kind: 'equation'; tag: string };

export interface FlatHeading {
  size: number;
  font?: string;
  bold: boolean;
  italic: boolean;
  /** Space above and below, points. */
  before: number;
  after: number;
  /** Numbers written "1." rather than "1". */
  dot: boolean;
}

export interface FlatPlan {
  roles: Map<XmlElement, FlatRole>;
  /** Paragraphs that are only spacing (empty), and title lines taken into a caption. */
  skip: Set<XmlElement>;
  body: { size: number; firstIndent: number; parskip: number; line: number; indRight: number; indLeft: number };
  headings: Map<number, FlatHeading>;
  captions: { tableNewline: boolean; labelFont?: string; labelBold: boolean; size?: number };
  list: { itemsep: number; topsep: number };
}

type Item = { t: 'p' | 'tbl'; el: XmlElement };

const BULLET_RE = /^\s*([•◦▪‣∙·●○■□–—*])[\s ]+/;
const NUMBER_RE = /^\s*(\d+(?:\.\d+)*)(\.?)\s+\S/;
const CAPTION_LABEL = /^\s*(Figure|Fig\.|Table|Algorithm|Listing)\s*(\d+[a-z]?)\s*([.:]?)/i;

function textNode(t: XmlElement): string {
  return t.children.map((c) => (c.type === 'text' ? c.value : '')).join('');
}

/** The runs of a paragraph that carry text, in order (inside hyperlinks, fields...). */
function runsOf(p: XmlElement): XmlElement[] {
  return descendants(p, 'r').filter((r) => !firstDesc(r, 'drawing') || !!child(r, 't'));
}

function paraText(p: XmlElement): string {
  return descendants(p, 't')
    .filter((t) => ln(t) === 't')
    .map(textNode)
    .join('');
}

function median(v: number[], fallback = 0): number {
  if (!v.length) return fallback;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function mode(v: number[], fallback = 0): number {
  if (!v.length) return fallback;
  const m = new Map<number, number>();
  for (const x of v) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
}

/** Is this one of those documents? Few styles, no lists, and layout set line by line. */
export function isFlat(items: Item[]): boolean {
  const ps = items.filter((i) => i.t === 'p').map((i) => i.el);
  const texty = ps.filter((p) => paraText(p).trim().length > 20);
  if (texty.length < 5) return false;
  const styled = ps.filter((p) => {
    const s = at(child(child(p, 'ppr'), 'pstyle'));
    return s && !/^(Normal|BodyText|Default)/i.test(s);
  }).length;
  const numbered = ps.filter((p) => child(child(p, 'ppr'), 'numpr')).length;
  if (styled > ps.length * 0.1 || numbered > 3) return false;
  const broken = texty.filter((p) => descendants(p, 'br').filter((b) => !at(b, 'type') || at(b, 'type') === 'textWrapping').length >= 2).length;
  const exact = texty.filter((p) => at(child(child(p, 'ppr'), 'spacing'), 'lineRule') === 'exact').length;
  return broken >= texty.length * 0.3 || exact >= texty.length * 0.6;
}

/** Marks an item that starts a new page in Word. */
export const PAGE_ATTR = 'flowtikz-page';
/** A line break that also ends the page (a paragraph Word continued on the next page). */
export const PAGE_BREAK_TYPE = 'flowtikzPage';
/** Space held open above an item by tall empty lines, points. */
export const GAP_ATTR = 'flowtikz-gap';

export function planFlat(items: Item[], styles: Styles, theme: Theme): { items: Item[]; plan: FlatPlan } {
  const defaults = styles.paragraph(undefined);
  const runProps = (r: XmlElement): RunProps => mergeRun(defaults.r, parseRPr(child(r, 'rpr'), theme));
  const paraProps = (p: XmlElement): ParaProps => ({ ...defaults.p, ...parsePPr(child(p, 'ppr')) });
  const isEmpty = (p: XmlElement) => !paraText(p).trim() && !firstDesc(p, 'drawing') && !firstDesc(p, 'pict') && !firstDesc(p, 'omath');
  const skip = new Set<XmlElement>();

  /* 1. Paragraphs cut by a page break are one paragraph. ------------------ */
  const out: Item[] = [];
  let afterBreak = false;
  let gap = 0;
  for (const it of items) {
    if (it.t === 'tbl' && gap > 0) {
      it.el.attrs = { ...it.el.attrs, [GAP_ATTR]: String(gap) };
      gap = 0;
    }
    if (it.t === 'tbl') {
      // The page breaks stay where Word had them, so every page holds what it held in Word.
      if (afterBreak) it.el.attrs = { ...it.el.attrs, [PAGE_ATTR]: '1' };
      out.push(it);
      afterBreak = false;
      continue;
    }
    const p = it.el;
    const pp = paraProps(p);
    if (isEmpty(p)) {
      if (pp.pageBreakBefore) afterBreak = true;
      // A tall empty line holds space open (the top of a title page): it is kept as space.
      if (pp.lineRule === 'exact' && pp.line && pp.line > 20) gap += pp.line + (pp.before ?? 0);
      skip.add(p);
      continue;
    }
    if (gap > 0) {
      p.attrs = { ...p.attrs, [GAP_ATTR]: String(gap) };
      gap = 0;
    }
    const prevIt = [...out].reverse().find((x) => !skip.has(x.el));
    const prev = prevIt && prevIt.t === 'p' ? prevIt.el : null;
    const first = (pp.indFirst ?? 0) - (pp.indHanging ?? 0);
    const text = paraText(p);
    if ((afterBreak || pp.pageBreakBefore) && prev && first <= 0.5 && !BULLET_RE.test(text) && !CAPTION_LABEL.test(text) && !firstDesc(p, 'drawing') && !firstDesc(prev, 'drawing')) {
      const prevText = paraText(prev).trimEnd();
      const prevPp = paraProps(prev);
      const sameMargin = Math.abs((prevPp.indLeft ?? 0) - (pp.indLeft ?? 0)) < 2 || (BULLET_RE.test(paraText(prev)) && Math.abs((prevPp.indLeft ?? 0) - (pp.indLeft ?? 0)) < 2);
      const unfinished = !/[.!?:;)\]]$/.test(prevText) || /^[a-z]/.test(text.trimStart()) || /-$/.test(prevText);
      const prevBody = runsOf(prev).every((r) => !runProps(r).b) || BULLET_RE.test(paraText(prev));
      if (sameMargin && unfinished && prevBody) {
        // Join: a line break between them, which step 2 turns into a space (or joins a hyphenated word).
        prev.children.push({ type: 'element', name: 'w:r', attrs: {}, children: [{ type: 'element', name: 'w:br', attrs: {}, children: [] }, { type: 'element', name: 'w:br', attrs: { 'w:type': PAGE_BREAK_TYPE }, children: [] }] });
        for (const c of kids(p)) if (ln(c) !== 'ppr') prev.children.push(c);
        afterBreak = false;
        continue;
      }
    }
    if (afterBreak || pp.pageBreakBefore) p.attrs = { ...p.attrs, [PAGE_ATTR]: '1' };
    afterBreak = false;
    out.push(it);
  }

  /* 2. Line breaks at the end of every line go; hyphens the PDF added go too. */
  const withHyphen = new Set<string>();
  const without = new Set<string>();
  const seen = new Map<string, number>();
  for (const it of out) {
    for (const t of descendants(it.el, 't')) {
      for (const w of textNode(t).toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) ?? []) {
        if (w.includes('-')) withHyphen.add(w);
        else without.add(w);
        seen.set(w, (seen.get(w) ?? 0) + 1);
      }
    }
  }
  // Words met more than once are words (the start of a word cut at a line end is met once).
  const common = new Set([...seen].filter(([, n]) => n >= 2).map(([w]) => w));
  const lineBroken = (p: XmlElement) => {
    const brs = descendants(p, 'br').filter((b) => !at(b, 'type') || at(b, 'type') === 'textWrapping');
    if (brs.length < 1) return false;
    // A layout break: the lines are long (an address or a poem has short lines).
    const lines = paraText(p).length / (brs.length + 1);
    return lines > 35;
  };
  for (const it of out) {
    const paras = it.t === 'p' ? [it.el] : descendants(it.el, 'p');
    for (const p of paras) if (lineBroken(p)) joinLines(p, withHyphen, without, common);
  }

  /* 3. What each paragraph is. -------------------------------------------- */
  const roles = new Map<XmlElement, FlatRole>();
  const ps = out.filter((i) => i.t === 'p').map((i) => i.el);
  // The body: the paragraphs with most text.
  const bodyParas = ps.filter((p) => paraText(p).length > 120 && !BULLET_RE.test(paraText(p)));
  const sizeOf = (p: XmlElement) => {
    const w = new Map<number, number>();
    for (const r of runsOf(p)) {
      const t = descendants(r, 't').map(textNode).join('');
      const s = runProps(r).size ?? 10;
      w.set(s, (w.get(s) ?? 0) + t.trim().length);
    }
    return [...w.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? defaults.r.size ?? 10;
  };
  const bodySize = mode(bodyParas.map(sizeOf), defaults.r.size ?? 10);
  const bodyFirst = mode(bodyParas.map((p) => paraProps(p).indFirst ?? 0).filter((v) => v > 0), 0);
  const bodyLine = mode(bodyParas.map((p) => paraProps(p)).filter((pp) => pp.lineRule === 'exact' && pp.line).map((pp) => pp.line!), 0);
  const bodyIndRight = mode(ps.map((p) => paraProps(p).indRight ?? 0), 0);
  const bodyIndLeft = mode(bodyParas.map((p) => paraProps(p).indLeft ?? 0), 0);

  // Headings: one line, all bold (or a distinct font), bigger than the text or in another family.
  const headingCands: { p: XmlElement; size: number; font?: string; bold: boolean; italic: boolean; number: string | null; dot: boolean }[] = [];
  for (const p of ps) {
    const text = paraText(p).trim();
    if (!text || text.length > 150 || descendants(p, 'br').length || firstDesc(p, 'drawing')) continue;
    if (CAPTION_LABEL.test(text)) continue;
    const rs = runsOf(p).filter((r) => descendants(r, 't').map(textNode).join('').trim());
    if (!rs.length) continue;
    const props = rs.map(runProps);
    const bold = props.every((r) => r.b);
    const size = Math.max(...props.map((r) => r.size ?? bodySize));
    const font = props[0].font;
    const otherFont = !!font && font !== defaults.r.font && /sans|arial|helvet|calibri|segoe|verdana/i.test(font);
    if (!(bold && (size > bodySize + 0.4 || otherFont))) continue;
    if (/[.:]$/.test(text) && !NUMBER_RE.test(text) && text.split(/\s+/).length > 6) continue;
    const m = NUMBER_RE.exec(text);
    headingCands.push({ p, size, font, bold, italic: props.every((r) => r.i), number: m ? m[1] : null, dot: !!m && m[2] === '.' });
  }
  // Levels: by numbering depth where there is one, and by size for the rest.
  const sizeLevel = new Map<number, number>();
  for (const h of headingCands) if (h.number) {
    const lvl = h.number.split('.').length;
    if (!sizeLevel.has(h.size) || sizeLevel.get(h.size)! > lvl) sizeLevel.set(h.size, lvl);
  }
  const sizes = [...new Set(headingCands.map((h) => h.size))].sort((a, b) => b - a);
  for (const s of sizes) if (!sizeLevel.has(s)) sizeLevel.set(s, Math.min(3, sizes.indexOf(s) + 1));
  const headings = new Map<number, FlatHeading>();
  const hBefore = new Map<number, number[]>();
  const hAfter = new Map<number, number[]>();
  for (const h of headingCands) {
    const level = h.number ? Math.min(5, h.number.split('.').length) : sizeLevel.get(h.size) ?? 1;
    roles.set(h.p, { kind: 'heading', level, number: h.number });
    if (!headings.has(level) || (h.number && !headings.get(level)!.dot && h.dot)) headings.set(level, { size: h.size, font: h.font, bold: h.bold, italic: h.italic, before: 0, after: 0, dot: h.dot });
    const before = paraProps(h.p).before ?? 0;
    // Space above that is not the top of a page.
    if (before > 0) hBefore.set(level, [...(hBefore.get(level) ?? []), before]);
    const k = out.findIndex((x) => x.el === h.p);
    const next = out.slice(k + 1).find((x) => !skip.has(x.el));
    const nb = next && next.t === 'p' ? paraProps(next.el).before ?? 0 : 0;
    if (nb > 0) hAfter.set(level, [...(hAfter.get(level) ?? []), nb]);
  }
  for (const [lvl, h] of headings) {
    h.before = median(hBefore.get(lvl) ?? [], 12);
    h.after = median(hAfter.get(lvl) ?? [], 6);
  }

  // Lists: a typed bullet with the text hanging after it.
  const itemBefore: number[] = [];
  const listTop: number[] = [];
  let prevList = false;
  let lastItem: Extract<FlatRole, { kind: 'list' }> | null = null;
  let lastLabel = 0;
  for (const p of ps) {
    if (roles.has(p)) {
      prevList = false;
      continue;
    }
    const text = paraText(p);
    const m = BULLET_RE.exec(text);
    const pp = paraProps(p);
    if (m && ((pp.indHanging ?? 0) > 2 || (pp.indLeft ?? 0) > 2)) {
      const left = pp.indLeft ?? 0;
      const hanging = pp.indHanging ?? Math.max(0, left - 6);
      let role: Extract<FlatRole, { kind: 'list' }> = { kind: 'list', bullet: m[1], prefix: m[0].length, left: left > 2 ? left : hanging + 6, hanging };
      // An item whose bullet stands where the last item's stood is the same list, even set with
      // other indents (the last item of a page, cut by a page break, often is).
      const label = left - (pp.indHanging ?? 0) + (pp.indFirst ?? 0);
      if (prevList && lastItem && lastItem.bullet === role.bullet && Math.abs(lastLabel - label) < 2) role = { ...role, left: lastItem.left, hanging: lastItem.hanging };
      roles.set(p, role);
      lastItem = role;
      lastLabel = label;
      (prevList ? itemBefore : listTop).push(pp.before ?? 0);
      prevList = true;
    } else prevList = false;
  }

  // Captions: "Figure 3." / "Table 2" in bold, at the start of a short paragraph.
  let tableNewline = false;
  let capFont: string | undefined;
  let capBold = false;
  let capSize: number | undefined;
  for (let k = 0; k < out.length; k++) {
    const it = out[k];
    if (it.t !== 'p' || roles.has(it.el) || skip.has(it.el)) continue;
    const text = paraText(it.el).trim();
    const m = CAPTION_LABEL.exec(text);
    if (!m) continue;
    const rs = runsOf(it.el).filter((r) => descendants(r, 't').map(textNode).join('').trim());
    const firstProps = rs[0] ? runProps(rs[0]) : {};
    if (!firstProps.b) continue;
    const type = /^tab/i.test(m[1]) ? 'table' : 'figure';
    let rest = text.slice(m[0].length).trim();
    let titleFrom: XmlElement | undefined;
    if (!rest) {
      // "Table 1" on its own line, the title on the next.
      // The title can take more than one line (one paragraph per line in these documents).
      const parts: string[] = [];
      for (let j = k + 1; j < out.length && parts.length < 4; j++) {
        const next = out[j];
        if (skip.has(next.el)) {
          if (parts.length) break;
          continue;
        }
        const t = next.t === 'p' ? paraText(next.el).trim() : '';
        if (!t || t.length > 300 || CAPTION_LABEL.test(t) || roles.has(next.el)) break;
        // A following line belongs to the title only while it reads on from it.
        if (parts.length && (/[.:]$/.test(parts[parts.length - 1]) || (type === 'figure'))) break;
        parts.push(t);
        titleFrom = titleFrom ?? next.el;
        skip.add(next.el);
      }
      if (parts.length) {
        rest = parts.join(' ');
        if (type === 'table') tableNewline = true;
      }
    }
    roles.set(it.el, { kind: 'caption', type, label: m[0].trim(), text: rest, titleFrom });
    capFont = capFont ?? firstProps.font;
    capBold = capBold || !!firstProps.b;
    capSize = capSize ?? firstProps.size;
  }

  // Equations: a picture (or maths) and nothing but its number.
  for (const p of ps) {
    if (roles.has(p)) continue;
    const text = paraText(p).trim();
    const m = /^\((\d+[a-z]?(?:\.\d+)?)\)$/.exec(text);
    if (m && (firstDesc(p, 'drawing') || firstDesc(p, 'pict') || firstDesc(p, 'omath'))) roles.set(p, { kind: 'equation', tag: m[1] });
  }

  // The space between two paragraphs of running text.
  const gaps: number[] = [];
  const live = out.filter((x) => !skip.has(x.el));
  for (let k = 1; k < live.length; k++) {
    const a = live[k - 1];
    const b = live[k];
    if (a.t !== 'p' || b.t !== 'p' || roles.has(a.el) || roles.has(b.el) || firstDesc(a.el, 'drawing') || firstDesc(b.el, 'drawing')) continue;
    if (paraText(a.el).length < 60 || paraText(b.el).length < 60) continue;
    const before = paraProps(b.el).before ?? 0;
    if (before > 0 && before < bodySize * 1.5) gaps.push(before);
  }
  // Paragraph spacing in these documents is set paragraph by paragraph (and varies): none by default,
  // each paragraph keeps its own space above.
  void mode(gaps, 0);
  const bodyParskip = 0;

  return {
    items: out,
    plan: {
      roles,
      skip,
      body: { size: bodySize, firstIndent: bodyFirst, parskip: bodyParskip, line: bodyLine, indRight: bodyIndRight, indLeft: bodyIndLeft },
      headings,
      captions: { tableNewline, labelFont: capFont, labelBold: capBold, size: capSize },
      list: { itemsep: median(itemBefore, 0), topsep: median(listTop, 0) },
    },
  };
}

/**
 * Join the lines of a paragraph broken at every line end. A hyphen at a line
 * end goes when the PDF put it there to break the word (the word is written
 * without it elsewhere, or never with it).
 */
export function joinLines(p: XmlElement, withHyphen: Set<string>, without: Set<string>, common: Set<string> = new Set()): void {
  // The text nodes and line breaks, in reading order.
  const seq: { kind: 't' | 'br'; el: XmlElement; run: XmlElement }[] = [];
  const walk = (el: XmlElement, run: XmlElement | null) => {
    for (const c of kids(el)) {
      const n = ln(c);
      if (n === 'r') walk(c, c);
      else if (n === 't' && run) seq.push({ kind: 't', el: c, run });
      else if (n === 'br' && run && (!at(c, 'type') || at(c, 'type') === 'textWrapping')) seq.push({ kind: 'br', el: c, run });
      else if (n !== 'rpr' && n !== 'ppr' && n !== 'drawing' && n !== 'pict') walk(c, run);
    }
  };
  walk(p, null);
  const setText = (t: XmlElement, s: string) => {
    t.children = [{ type: 'text', value: s } as XmlNode];
    t.attrs = { ...t.attrs, 'xml:space': 'preserve' };
  };
  for (let k = 0; k < seq.length; k++) {
    const b = seq[k];
    if (b.kind !== 'br') continue;
    const prev = seq.slice(0, k).reverse().find((s) => s.kind === 't' && textNode(s.el).length);
    const next = seq.slice(k + 1).find((s) => s.kind === 't' && textNode(s.el).length);
    // The line break becomes nothing (joined word) or a space.
    b.run.children = b.run.children.filter((c) => c !== b.el);
    if (!prev || !next) continue;
    const before = textNode(prev.el);
    const after = textNode(next.el);
    const m = /([A-Za-z]+(?:-[A-Za-z]+)*)-$/.exec(before);
    const n = /^([a-z][A-Za-z]*)/.exec(after);
    if (m && n) {
      const left = m[1].toLowerCase();
      const right = n[1].toLowerCase();
      const joined = `${left}${right}`;
      const hyph = `${left}-${right}`;
      // A hyphen the typesetter added goes (appear-ance); a real one stays (identity-level): the
      // word after a real hyphen is a word of its own elsewhere in the document.
      const keep = !without.has(joined) && (withHyphen.has(hyph) || (right.length >= 3 && common.has(right)));
      if (!keep) {
        setText(prev.el, before.slice(0, -1));
        continue;
      }
      continue;
    }
    if (/\s$/.test(before) || /^\s/.test(after)) continue;
    setText(prev.el, `${before} `);
  }
}

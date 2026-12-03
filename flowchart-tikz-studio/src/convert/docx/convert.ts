import type { XmlElement } from '../../import/xml/parser';
import { DocxError, at, child, childrenNamed, descendants, firstDesc, kids, ln, openDocx, twips, type DocxPackage, type Rel } from './ooxml';
import { Numbering, Styles, mergePara, mergeRun, parsePPr, parseRPr, readTheme, type NumLevel, type ParaProps, type RunProps, type Theme } from './styles';
import { ommlToLatex } from './omml';
import { readDrawing, type DrawingInfo, solidFill } from './drawing';
import { emptyReport, type ConversionReport, type ConversionResult, type ConvertedFile, type ProgressFn, yieldToUi } from '../project';
import { classSize, escapeText, isBlackish, mathChar, pt, safeMath, sizeSwitch, slug, textColor, withUnicodeDeclarations } from '../tex';
import type { Diagram } from '../../model/types';
import { DEF_BEGIN, DEF_END, PKG_LINE, PKG_ORDER, documentStyle, encodeDiagram, figureBlock, figureCode } from '../../project/figure';
import { imageInfo } from './image';
import { GAP_ATTR, isFlat, planFlat, PAGE_ATTR, PAGE_BREAK_TYPE, type FlatPlan } from './flat';

/**
 * Word (.docx) -> LaTeX project.
 *
 * The document's own structure is read, not guessed: headings come from the
 * heading styles, lists from the numbering definitions, equations from Office
 * Math, tables from the table grid. Text keeps its formatting relative to
 * the style it is in. Pictures are copied out at their original resolution
 * into figures/; charts and drawn shapes become editable FlowTikZ figures
 * (exact TikZ / PGFPlots), or high-resolution images if asked.
 */

export interface DocxConvertOptions {
  name: string;
  /** Charts and shapes as editable TikZ (default) or as images. */
  vectorFigures?: boolean;
  /** Render a diagram to PNG (browser only); used when vectorFigures is false. */
  rasterizeDiagram?: (d: Diagram, wPt: number, hPt: number) => Promise<Uint8Array | null>;
  /** Re-encode an image pdfLaTeX cannot read (GIF, BMP, TIFF, WebP, SVG) as PNG. */
  convertImage?: (bytes: Uint8Array, ext: string) => Promise<Uint8Array | null>;
  onProgress?: ProgressFn;
}

type Item = { t: 'p'; el: XmlElement } | { t: 'tbl'; el: XmlElement };

interface FieldState {
  instr: string;
  phase: 'instr' | 'result';
  action: 'keep' | 'skip' | 'link';
  url?: string;
}

interface Seg {
  text: string;
  /** Raw LaTeX (maths, commands) instead of text. */
  raw?: boolean;
  r: RunProps;
  link?: string;
}

const LEVEL_CMD = ['', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'subparagraph', 'subparagraph', 'subparagraph', 'subparagraph'];
const ENUM_COUNTERS = ['enumi', 'enumii', 'enumiii', 'enumiv'];
const SYMBOL_FONT: Record<string, string> = {
  F0B7: '•', F0A7: '▪', F0D8: '➢', F0FC: '✓', F076: '❖', F0A8: '◆', F0E0: '→', F0E8: '⇒', F0F0: '⇒', F06C: '●', F06E: '■', F071: '❑', F0A1: '○', F0D2: '®', F0D3: '©', F0D4: '™',
};

function textOfPara(p: XmlElement): string {
  return descendants(p, 't')
    .filter((t) => ln(t) === 't')
    .map((t) => t.children.map((c) => (c.type === 'text' ? c.value : '')).join(''))
    .join('');
}

const CAPTION_RE = /^\s*(Figure|Fig\.|Table|Chart|Graph|Diagram|Image|Equation|Listing)\s*([0-9]+[a-z]?(?:[.-][0-9]+)*)\s*[:.–—-]?\s*/i;

class Converter {
  report: ConversionReport = emptyReport('docx');
  files: ConvertedFile[] = [];
  usedNames = new Set<string>();
  pkgs = new Set<string>(['amsmath', 'amssymb', 'graphicx', 'xcolor']);
  defs: string[] = [];
  libs = new Set<string>();
  figId = 0;
  imgN = 0;
  fields: FieldState[] = [];
  footnotes = new Map<string, XmlElement>();
  endnotes = new Map<string, XmlElement>();
  listStack: { abs: string; ilvl: number; ordered: boolean; indLeft: number }[] = [];
  counters = new Map<string, number>();
  headingCounters = [0, 0, 0, 0, 0, 0];
  headingStyles = new Map<number, { p: ParaProps; r: RunProps; numbered: boolean }>();
  bodyFamily: 'serif' | 'sans' | 'mono' = 'serif';
  bodySize = 11;
  cls: 10 | 11 | 12 = 11;
  normal!: { p: ParaProps; r: RunProps };
  ragged = true;
  strike = false;
  links = 0;
  captionStyle: RunProps | null = null;
  captionJc: string | undefined;
  docStyle = documentStyle(['']);
  out: string[] = [];
  /** Structure worked out from direct formatting (documents made without styles). */
  flat: FlatPlan | null = null;
  pendingTableCaption: { text: string; label: string } | null = null;
  flatCounters = [0, 0, 0, 0, 0, 0];
  flatHeadingLevels = new Set<number>();
  lastFigureAt = -1;
  captionsUsed = 0;

  constructor(
    readonly pkg: DocxPackage,
    readonly styles: Styles,
    readonly numbering: Numbering,
    readonly theme: Theme,
    readonly rels: Map<string, Rel>,
    readonly opts: DocxConvertOptions,
  ) {}

  /* ------------------------------------------------------------ fonts */

  familyOf(font: string | undefined): 'serif' | 'sans' | 'mono' {
    const f = font ?? '';
    if (/Courier|Consolas|Mono\b|Menlo|Lucida Console|Inconsolata|Source Code|Typewriter|\bTT\b/i.test(f)) return 'mono';
    if (/Calibri|Arial|Helvetica|Verdana|Tahoma|Segoe|Aptos|Roboto|Open Sans|Lato|Gill|Futura|Century Gothic|Trebuchet|Franklin|Carlito|Liberation Sans|Noto Sans|Montserrat|Poppins|Inter|Corbel|Candara|\bSans\b|\bSS\b/i.test(f) && !/Serif/i.test(f)) return 'sans';
    return 'serif';
  }

  /** Fonts used for maths (Office's own, or a document set in TeX's fonts). */
  isMathFont(font: string | undefined): boolean {
    return !!font && /\bMath\b/i.test(font);
  }

  /* ------------------------------------------------------ inline runs */

  /** Text segments of a paragraph (or any run container). */
  segments(el: XmlElement, base: RunProps, link?: string, into: Seg[] = []): Seg[] {
    for (const c of kids(el)) {
      const n = ln(c);
      switch (n) {
        case 'r':
          this.run(c, base, link, into);
          break;
        case 'hyperlink': {
          const id = at(c, 'id');
          const url = id ? this.rels.get(id)?.target : undefined;
          this.segments(c, base, url && /^(https?:|mailto:|ftp:)/i.test(url) ? url : link, into);
          break;
        }
        case 'fldsimple': {
          const instr = (at(c, 'instr') ?? '').trim();
          if (/^PAGE\b/i.test(instr)) into.push({ text: '\\thepage{}', raw: true, r: base });
          else if (/^NUMPAGES\b/i.test(instr)) into.push({ text: '', raw: true, r: base });
          else {
            const m = /^HYPERLINK\s+"([^"]+)"/i.exec(instr);
            this.segments(c, base, m ? m[1] : link, into);
          }
          break;
        }
        case 'ins':
        case 'smarttag':
        case 'customxml':
        case 'moveto':
        case 'dir':
        case 'bdo':
          this.segments(c, base, link, into);
          break;
        case 'sdt':
          this.segments(child(c, 'sdtcontent') ?? c, base, link, into);
          break;
        case 'omath':
          if (!this.skipping()) {
            into.push({ text: `$${ommlToLatex(c)}$`, raw: true, r: base });
            this.report.inlineMath++;
          }
          break;
        case 'omathpara':
          if (!this.skipping()) {
            into.push({ text: `\n\\[\n${ommlToLatex(c)}\n\\]\n`, raw: true, r: base });
            this.report.equations++;
          }
          break;
        default:
          break;
      }
    }
    return into;
  }

  skipping(): boolean {
    return this.fields.some((f) => f.action === 'skip' && f.phase === 'result') || this.fields.some((f) => f.phase === 'instr');
  }

  fieldLink(): string | undefined {
    for (let k = this.fields.length - 1; k >= 0; k--) if (this.fields[k].action === 'link' && this.fields[k].phase === 'result') return this.fields[k].url;
    return undefined;
  }

  run(r: XmlElement, base: RunProps, link: string | undefined, into: Seg[]): void {
    const direct = parseRPr(child(r, 'rpr'), this.theme);
    const eff = mergeRun(base, direct.rStyle ? this.styles.character(direct.rStyle) : undefined, direct);
    if (eff.hidden) return;
    for (const c of kids(r)) {
      const n = ln(c);
      if (n === 'fldchar') {
        const type = at(c, 'fldCharType');
        if (type === 'begin') this.fields.push({ instr: '', phase: 'instr', action: 'keep' });
        else if (type === 'separate') {
          const f = this.fields[this.fields.length - 1];
          if (f) this.decideField(f, into, eff);
        } else if (type === 'end') {
          const f = this.fields.pop();
          if (f && f.phase === 'instr') this.decideField(f, into, eff, true);
        }
        continue;
      }
      if (n === 'instrtext') {
        const f = this.fields[this.fields.length - 1];
        if (f) f.instr += c.children.map((x) => (x.type === 'text' ? x.value : '')).join('');
        continue;
      }
      if (this.skipping()) continue;
      const lk = this.fieldLink() ?? link;
      switch (n) {
        case 't':
          into.push({ text: c.children.map((x) => (x.type === 'text' ? x.value : '')).join(''), r: eff, link: lk });
          break;
        case 'tab':
          into.push({ text: '\\quad{}', raw: true, r: eff });
          break;
        case 'br': {
          const type = at(c, 'type');
          if (type === 'page') into.push({ text: '\n\\newpage\n', raw: true, r: eff });
          else if (type === 'column') into.push({ text: '\n\\columnbreak\n', raw: true, r: eff });
          // Word's page ended inside this paragraph: the page ends after this line here too (even inside a word).
          else if (type === PAGE_BREAK_TYPE) into.push({ text: '\\vadjust{\\penalty-10000}', raw: true, r: eff });
          else into.push({ text: '\\newline{}', raw: true, r: eff });
          break;
        }
        case 'cr':
          into.push({ text: '\\newline{}', raw: true, r: eff });
          break;
        case 'nobreakhyphen':
          into.push({ text: '-', r: eff, link: lk });
          break;
        case 'sym': {
          const code = (at(c, 'char') ?? '').toUpperCase();
          const font = at(c, 'font') ?? '';
          const ch = SYMBOL_FONT[code] ?? (/^F0/.test(code) && /Symbol/i.test(font) ? String.fromCharCode(parseInt(code, 16) - 0xf000) : String.fromCharCode(parseInt(code || '20', 16)));
          into.push({ text: ch, r: eff, link: lk });
          break;
        }
        case 'drawing':
        case 'pict':
        case 'object':
          into.push({ text: '', raw: true, r: eff, drawing: c } as Seg & { drawing: XmlElement });
          break;
        case 'alternatecontent': {
          // Word 2010+ shapes come with an older copy for old readers: the newer one is used.
          const choice = child(c, 'choice');
          const pick = (el: XmlElement | null) => (el ? kids(el).find((x) => ['drawing', 'pict', 'object'].includes(ln(x))) : undefined);
          const d = pick(choice) ?? pick(child(c, 'fallback'));
          if (d) into.push({ text: '', raw: true, r: eff, drawing: d } as Seg & { drawing: XmlElement });
          break;
        }
        case 'footnotereference':
        case 'endnotereference': {
          const id = at(c, 'id') ?? '';
          const note = (n === 'footnotereference' ? this.footnotes : this.endnotes).get(id);
          if (note) {
            const body = childrenNamed(note, 'p')
              .map((p) => this.inlineLatex(this.segments(p, mergeRun(this.normal.r, this.styles.paragraph(parsePPr(child(p, 'ppr')).pStyle).r)), this.normal.r))
              .filter(Boolean)
              .join('\\par ');
            into.push({ text: `\\footnote{${body.trim()}}`, raw: true, r: eff });
          }
          break;
        }
        default:
          break;
      }
    }
  }

  decideField(f: FieldState, into: Seg[], r: RunProps, ended = false): void {
    const instr = f.instr.trim();
    f.phase = 'result';
    if (/^TOC\b/i.test(instr)) {
      f.action = 'skip';
      into.push({ text: '\n\\tableofcontents\n', raw: true, r });
    } else if (/^(PAGE)\b/i.test(instr)) {
      f.action = 'skip';
      into.push({ text: '\\thepage{}', raw: true, r });
    } else if (/^(NUMPAGES|SECTIONPAGES)\b/i.test(instr)) {
      f.action = 'skip';
      into.push({ text: '\\pageref{LastPage}', raw: true, r });
      this.pkgs.add('lastpage');
    } else if (/^HYPERLINK\b/i.test(instr)) {
      const m = /^HYPERLINK\s+"([^"]+)"/i.exec(instr);
      if (m && /^(https?:|mailto:|ftp:)/i.test(m[1])) {
        f.action = 'link';
        f.url = m[1];
      }
    }
    void ended;
  }

  /** Segments -> LaTeX, wrapping only what differs from the paragraph's own style. */
  inlineLatex(segs0: Seg[], base: RunProps, skipChars = 0): string {
    const segs = this.mathRuns(segs0, skipChars);
    if (segs !== segs0) skipChars = 0;
    let out = '';
    let pending: { key: string; text: string; r: RunProps; link?: string } | null = null;
    const flush = () => {
      if (!pending) return;
      out += this.wrap(pending.text, pending.r, base, pending.link);
      pending = null;
    };
    let toSkip = skipChars;
    for (const s of segs) {
      if ((s as Seg & { drawing?: XmlElement }).drawing) continue;
      if (s.raw) {
        flush();
        out += s.text;
        continue;
      }
      let text = s.text;
      if (toSkip > 0) {
        const cut = Math.min(toSkip, text.length);
        text = text.slice(cut);
        toSkip -= cut;
        if (!text) continue;
      }
      if (s.r.caps) text = text.toUpperCase();
      const key = this.styleKey(s.r, base, s.link);
      const cur = pending as { key: string; text: string; r: RunProps; link?: string } | null;
      if (cur && cur.key === key) cur.text += text;
      else {
        flush();
        pending = { key, text, r: s.r, link: s.link };
      }
    }
    flush();
    return out.replace(/[ \t]{2,}/g, ' ');
  }

  /**
   * Text set in a maths font, or in Unicode's maths letters (𝑥, 𝛼): the
   * formulas of a document typed without Office Math. Each stretch becomes
   * one $...$, with the small raised or lowered runs after it as its scripts.
   */
  mathRuns(segs: Seg[], skipChars: number): Seg[] {
    const MATH_LETTER = /[\u{1D400}-\u{1D7FF}\u2102\u210A-\u2113\u2115\u2119-\u211D\u2124\u2128\u212C-\u2131\u2133\u2134]/u;
    const mathy = (sg: Seg) => !sg.raw && !!sg.text.trim() && (this.isMathFont(sg.r.font) || MATH_LETTER.test(sg.text)) && !/^[\s.,;:]+$/.test(sg.text);
    if (!segs.some(mathy)) return segs;
    // Characters already cut away (a typed bullet) are taken off first.
    let rest = skipChars;
    const src: Seg[] = [];
    for (const sg of segs) {
      if (rest > 0 && !sg.raw) {
        const cut = Math.min(rest, sg.text.length);
        rest -= cut;
        if (cut === sg.text.length) continue;
        src.push({ ...sg, text: sg.text.slice(cut) });
      } else src.push(sg);
    }
    const script = (sg: Seg) => !sg.raw && !!sg.text.trim() && !!sg.r.position && Math.abs(sg.r.position) >= 0.9 && (sg.r.size ?? 99) < this.bodySize * 0.9;
    const join = (a: string, b: string) => (/\\[A-Za-z]+$/.test(a) && /^[A-Za-z0-9]/.test(b) ? `${a} ${b}` : a + b);
    const toMath = (t: string) => Array.from(t).filter((ch) => ch.trim()).map(mathChar).reduce(join, '');
    const out: Seg[] = [];
    for (let k = 0; k < src.length; k++) {
      if (!mathy(src[k])) {
        out.push(src[k]);
        continue;
      }
      let tex = '';
      let lastScript = '';
      let j = k;
      const lead = /^\s/.test(src[k].text) ? ' ' : '';
      let trail = '';
      while (j < src.length) {
        const sg = src[j];
        if (mathy(sg)) {
          tex = join(tex, toMath(sg.text));
          trail = /\s$/.test(sg.text) ? ' ' : '';
          lastScript = '';
        } else if (script(sg) && tex) {
          const body = toMath(sg.text);
          const kind = sg.r.position! > 0 ? '^' : '_';
          // Two runs of one script (s_i, then j) are one script.
          if (lastScript === kind) tex = `${tex.slice(0, -1)}${body}}`;
          else tex += `${kind}{${body}}`;
          lastScript = kind;
          // A line end joined after the script left its space there.
          trail = /\s$/.test(sg.text) ? ' ' : '';
        } else if (!sg.raw && !sg.text.trim() && j + 1 < src.length && mathy(src[j + 1])) {
          // a space inside the formula
        } else break;
        j++;
      }
      out.push({ text: `${lead}$${safeMath(tex)}$${trail}`, raw: true, r: src[k].r });
      this.report.inlineMath++;
      k = j - 1;
    }
    return out;
  }

  styleKey(r: RunProps, base: RunProps, link?: string): string {
    const d = this.diff(r, base);
    return JSON.stringify(d) + (link ?? '');
  }

  diff(r: RunProps, base: RunProps) {
    const fam = this.familyOf(r.font);
    const baseFam = this.familyOf(base.font);
    return {
      b: !!r.b && !base.b,
      nb: !r.b && !!base.b,
      i: !!r.i && !base.i,
      ni: !r.i && !!base.i,
      u: !!r.u && !base.u,
      s: !!r.strike,
      sc: !!r.smallCaps && !base.smallCaps,
      sl: !!r.sl && !base.sl,
      color: r.color && r.color !== 'AUTO' && r.color !== base.color && !(isBlackish(r.color) && (!base.color || base.color === 'AUTO' || isBlackish(base.color))) ? r.color : '',
      size: r.size && base.size && Math.abs(r.size - base.size) > 0.26 && !r.vert && !(r.position && Math.abs(r.position) >= 0.9) ? r.size : 0,
      hl: r.highlight ?? r.shade ?? '',
      vert: r.vert === 'superscript' || r.vert === 'subscript' ? r.vert : r.position && Math.abs(r.position) >= 0.9 && (r.size ?? 99) < (base.size ?? this.bodySize) * 0.9 ? (r.position > 0 ? 'superscript' : 'subscript') : '',
      fam: fam !== baseFam ? fam : '',
    };
  }

  wrap(raw: string, r: RunProps, base: RunProps, link?: string): string {
    if (!raw) return '';
    const lead = /^\s/.test(raw) ? ' ' : '';
    const trail = /\s$/.test(raw) && raw.trim() ? ' ' : '';
    const body = raw.trim();
    if (!body) return raw.replace(/\s+/g, ' ');
    const d = this.diff(r, base);
    let s = escapeText(body);
    if (d.fam === 'mono') s = `\\texttt{${s}}`;
    else if (d.fam === 'sans') s = `\\textsf{${s}}`;
    else if (d.fam === 'serif') s = `\\textrm{${s}}`;
    if (d.sc) s = `\\textsc{${s}}`;
    if (d.sl) s = `\\textsl{${s}}`;
    if (d.i) s = `\\textit{${s}}`;
    if (d.ni) s = `\\textup{${s}}`;
    if (d.b) s = `\\textbf{${s}}`;
    if (d.nb) s = `\\textmd{${s}}`;
    if (d.u) s = `\\underline{${s}}`;
    if (d.s) {
      s = `\\fdstrike{${s}}`;
      this.strike = true;
    }
    if (d.vert === 'superscript') s = `\\textsuperscript{${s}}`;
    if (d.vert === 'subscript') s = `\\textsubscript{${s}}`;
    if (d.size) s = `{${sizeSwitch(d.size, this.cls)} ${s}}`;
    if (d.color) s = textColor(d.color, s);
    if (d.hl) s = `\\colorbox[HTML]{${d.hl}}{${s}}`;
    if (link) {
      s = `\\href{${link.replace(/([%#\\{}~^&_$])/g, '\\$1')}}{${s}}`;
      this.links++;
    }
    return lead + s + trail;
  }

  /* ---------------------------------------------------------- drawings */

  async picture(info: Extract<DrawingInfo, { kind: 'picture' }>): Promise<string | null> {
    const bytes = await this.pkg.read(info.target);
    if (!bytes) return null;
    let ext = (info.target.split('.').pop() ?? 'png').toLowerCase();
    let data = bytes;
    if (ext === 'jpeg') ext = 'jpg';
    if (!['png', 'jpg', 'pdf'].includes(ext)) {
      const conv = this.opts.convertImage ? await this.opts.convertImage(bytes, ext) : null;
      if (!conv) {
        this.report.notes.push(`A ${ext.toUpperCase()} picture cannot be used by pdfLaTeX and could not be converted here; it is marked in the document.`);
        return null;
      }
      data = conv;
      ext = 'png';
    }
    const stem = slug((info.target.split('/').pop() ?? 'image').replace(/\.[^.]+$/, ''), 'image');
    let path = `figures/${stem}.${ext}`;
    for (let k = 2; this.usedNames.has(path); k++) path = `figures/${stem}-${k}.${ext}`;
    this.usedNames.add(path);
    this.files.push({ path, data });
    this.report.images++;
    return path;
  }

  /** A width in points, or \\linewidth when it fills (or overflows) the text. */
  widthOf(wPt: number): string {
    return wPt <= 0 || wPt >= this.textWidth * 0.985 ? '\\linewidth' : pt(wPt);
  }

  includeOpts(info: Extract<DrawingInfo, { kind: 'picture' }>, path: string): string {
    const opts = [`width=${this.widthOf(info.wPt)}`];
    if (info.crop) {
      const file = this.files.find((f) => f.path === path);
      const meta = file && typeof file.data !== 'string' ? imageInfo(file.data) : null;
      if (meta) {
        const wbp = (meta.w / meta.dpiX) * 72;
        const hbp = (meta.h / meta.dpiY) * 72;
        const c = info.crop;
        opts.push(`trim=${(c.l * wbp).toFixed(2)} ${(c.b * hbp).toFixed(2)} ${(c.r * wbp).toFixed(2)} ${(c.t * hbp).toFixed(2)}`, 'clip');
      }
    }
    return opts.join(',');
  }

  async diagramFigure(diagram: Diagram, wPt: number, hPt: number, caption: string, kind: 'chart' | 'drawing'): Promise<string[]> {
    if (this.opts.vectorFigures === false && this.opts.rasterizeDiagram) {
      const png = await this.opts.rasterizeDiagram(diagram, wPt, hPt);
      if (png) {
        let path = `figures/${kind}-${++this.imgN}.png`;
        for (let k = 2; this.usedNames.has(path); k++) path = `figures/${kind}-${this.imgN}-${k}.png`;
        this.usedNames.add(path);
        this.files.push({ path, data: png });
        const inc = `\\includegraphics[width=${this.widthOf(wPt)}]{${path}}`;
        this.pkgs.add('float');
        return caption ? ['\\begin{figure}[H]', '\\centering', inc, `\\caption{${escapeText(caption)}}`, '\\end{figure}'] : ['\\begin{center}', inc, '\\end{center}'];
      }
    }
    // Editable: the same figure block FlowTikZ writes when you draw in a document.
    const code = figureCode(diagram);
    const data = await encodeDiagram(diagram);
    for (const p of code.packages) this.pkgs.add(p);
    for (const l of code.libraries) this.libs.add(l);
    for (const d of code.definitions) if (!this.defs.includes(d)) this.defs.push(d);
    if (code.hasCharts && !this.defs.some((d) => d.includes('compat='))) this.defs.unshift('\\pgfplotsset{compat=1.17}');
    const id = `fig${++this.figId}`;
    const placement = caption ? 'float' : 'here';
    if (caption) this.pkgs.add('float');
    const block = figureBlock(code, data, { id, caption, placement, placementSpecOverride: 'H' }, this.docStyle, '\n', '');
    return block.split('\n');
  }

  async drawingLatex(el: XmlElement, caption: string, block: boolean): Promise<string[]> {
    // VML pictures (w:pict / w:object) carry an image via v:imagedata.
    if (ln(el) !== 'drawing') {
      const img = firstDesc(el, 'imagedata');
      const id = img ? at(img, 'id') : undefined;
      const rel = id ? this.rels.get(id) : undefined;
      if (!rel || rel.external) {
        const tb = firstDesc(el, 'txbxcontent');
        if (tb) return this.textBox(kids(tb), 0, undefined, undefined);
        return [];
      }
      const style = at(firstDesc(el, 'shape'), 'style') ?? '';
      const w = /width:([\d.]+)pt/.exec(style)?.[1];
      const h = /height:([\d.]+)pt/.exec(style)?.[1];
      const info: Extract<DrawingInfo, { kind: 'picture' }> = { kind: 'picture', target: rel.target, wPt: Number(w) || 0, hPt: Number(h) || 0, crop: null, descr: '', floating: false };
      return this.pictureLines(info, caption, block);
    }
    const info = await readDrawing(el, this.pkg, this.rels, this.theme);
    if (!info) return [];
    switch (info.kind) {
      case 'picture':
        return this.pictureLines(info, caption, block);
      case 'chart':
        this.report.figures++;
        return this.diagramFigure(info.diagram, info.wPt, info.hPt, caption, 'chart');
      case 'shapes':
        this.report.figures++;
        return this.diagramFigure(info.diagram, info.wPt, info.hPt, caption, 'drawing');
      case 'textbox':
        return this.textBox(info.content, info.wPt, info.border, info.fill);
      case 'unsupported':
        this.report.notes.push(`The document contains ${info.what}, which could not be converted; a box marks its place.`);
        return [`\\noindent\\fbox{\\parbox[c][${pt(Math.max(20, info.hPt))}][c]{\\dimexpr${this.widthOf(info.wPt)}-2\\fboxsep}{\\centering\\small (${escapeText(info.what)})}}`];
    }
  }

  async pictureLines(info: Extract<DrawingInfo, { kind: 'picture' }>, caption: string, block: boolean): Promise<string[]> {
    const path = await this.picture(info);
    if (!path) return [`\\fbox{\\parbox{${pt(Math.max(40, Math.min(info.wPt || 120, 420)))}}{\\centering\\small (picture that could not be converted)}}`];
    const inc = `\\includegraphics[${this.includeOpts(info, path)}]{${path}}`;
    if (!block) return [`\\raisebox{-0.2\\height}{${inc}}`];
    this.report.figures++;
    if (caption) {
      this.pkgs.add('float');
      return ['\\begin{figure}[H]', '\\centering', inc, `\\caption{${escapeText(caption)}}`, '\\end{figure}'];
    }
    return [inc];
  }

  /**
   * Floating text boxes, lines and pictures, each put where it was relative to the paragraph
   * that anchors them (or the page), in a zero-size picture at that paragraph. The text in
   * each box stays text, in its own fonts, sizes and colours.
   */
  async positioned(drawings: XmlElement[]): Promise<boolean> {
    const num = (el: XmlElement | null) => Number((el?.children ?? []).map((x) => (x.type === 'text' ? x.value : '')).join('')) / 12700;
    const items: string[] = [];
    let bottom = 0;
    let placed = 0;
    for (const d of drawings) {
      const anchor = firstDesc(d, 'anchor');
      if (!anchor) continue;
      const ph = child(anchor, 'positionh');
      const pv = child(anchor, 'positionv');
      let x = num(child(ph, 'posoffset'));
      let y = num(child(pv, 'posoffset'));
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const fromH = at(ph, 'relativeFrom');
      const fromV = at(pv, 'relativeFrom');
      if (fromH === 'page') x -= this.marginLeft;
      if (fromV === 'page') y -= this.marginTop;
      // The picture's origin is the baseline of an empty line, about \\topskip below the paragraph's top.
      y -= this.bodySize;
      const ext = child(anchor, 'extent');
      const w = Number(at(ext, 'cx')) / 12700 || 0;
      const h = Number(at(ext, 'cy')) / 12700 || 0;
      const wsp = firstDesc(anchor, 'wsp');
      const txbx = wsp ? firstDesc(wsp, 'txbxcontent') : null;
      const r2 = (v: number) => Math.round(v * 100) / 100;
      if (txbx) {
        const body = firstDesc(wsp, 'bodypr');
        const ins = (k: string, dflt: number) => (at(body, k) !== undefined ? Number(at(body, k)) / 12700 : dflt);
        const lIns = ins('lIns', 7.2);
        const tIns = ins('tIns', 3.6);
        const rIns = ins('rIns', 7.2);
        const lines: string[] = [];
        let first = 0;
        let breaks = 0;
        for (const p of kids(txbx)) {
          if (ln(p) !== 'p') continue;
          const pp = mergePara(this.styles.paragraph(parsePPr(child(p, 'ppr')).pStyle).p, parsePPr(child(p, 'ppr')));
          const base = this.styles.paragraph(pp.pStyle).r;
          const segs = this.segments(p, base);
          for (const sg of segs) if (!sg.raw && sg.text.trim() && !first) first = sg.r.size ?? this.bodySize;
          breaks += segs.filter((sg) => sg.raw && /\\newline/.test(sg.text)).length;
          const t = this.inlineLatex(segs, this.normal.r).trim();
          lines.push(pp.jc === 'center' ? `{\\centering ${t}\\par}` : pp.jc === 'right' ? `{\\raggedleft ${t}\\par}` : t);
        }
        const text = lines.filter(Boolean);
        if (!text.length) continue;
        const size = first || this.bodySize;
        const baseline = y + tIns + size * 0.8;
        const one = text.length === 1 && !breaks;
        const inner = one ? `\\makebox[0pt][l]{${text[0]}}` : `\\parbox[t]{${pt(Math.max(10, w - lIns - rIns))}}{\\raggedright ${text.join('\\par ')}}`;
        items.push(`\\put(${r2(x + lIns)},${r2(-baseline)}){${inner}}`);
      } else if (wsp) {
        // A line or a plain rectangle.
        const geom = at(firstDesc(wsp, 'prstgeom'), 'prst') ?? 'rect';
        const sp = child(wsp, 'sppr');
        const ln0 = child(sp, 'ln');
        const color = solidFill(child(ln0, 'solidfill'), this.theme) ?? '000000';
        const lw = Math.max(0.4, (Number(at(ln0, 'w')) || 9525) / 12700);
        const fill = solidFill(child(sp, 'solidfill'), this.theme);
        const col = isBlackish(color) ? '' : `\\color[HTML]{${color}}`;
        if (geom === 'line' || h < 1.5 || w < 1.5) {
          const horiz = w >= h;
          items.push(horiz ? `\\put(${r2(x)},${r2(-y - lw / 2)}){${col}\\rule{${pt(Math.max(w, lw))}}{${pt(lw)}}}` : `\\put(${r2(x - lw / 2)},${r2(-y - h)}){${col}\\rule{${pt(lw)}}{${pt(Math.max(h, lw))}}}`);
        } else if (fill) {
          items.push(`\\put(${r2(x)},${r2(-y - h)}){\\color[HTML]{${fill}}\\rule{${pt(w)}}{${pt(h)}}}`);
        } else if (!child(ln0, 'nofill')) {
          items.push(`\\put(${r2(x)},${r2(-y - h)}){${col}\\framebox(${r2(w)},${r2(h)}){}}`);
        } else continue;
        this.pkgs.add('xcolor');
      } else {
        const info = await readDrawing(d, this.pkg, this.rels, this.theme);
        if (info?.kind !== 'picture') continue;
        const path = await this.picture(info);
        if (!path) continue;
        items.push(`\\put(${r2(x)},${r2(-y - h)}){\\includegraphics[width=${pt(w)},height=${pt(h)}]{${path}}}`);
      }
      bottom = Math.max(bottom, y + h);
      placed++;
    }
    if (placed < 3) return false;
    this.closeLists();
    this.pkgs.add('graphicx');
    this.positionedPages++;
    // The boxes take the room they took on the page.
    // The boxes take the room they took: the whole page when they fill it.
    const room = bottom + this.bodySize;
    const after = room > this.textHeight * 0.6 ? '\\par\\newpage' : `\\par\\vspace*{${pt(Math.max(0, room - this.bodySize))}}`;
    this.out.push('', '\\noindent\\begin{picture}(0,0)', ...items.map((l) => `  ${l}`), '\\end{picture}', after);
    return true;
  }

  async textBox(content: XmlElement[], wPt: number, border?: string, fill?: string): Promise<string[]> {
    const inner: string[] = [];
    for (const p of content) {
      if (ln(p) !== 'p') continue;
      const pp = mergePara(this.styles.paragraph(parsePPr(child(p, 'ppr')).pStyle).p, parsePPr(child(p, 'ppr')));
      const base = this.styles.paragraph(pp.pStyle).r;
      const t = this.inlineLatex(this.segments(p, base), this.normal.r).trim();
      if (t) inner.push(pp.jc === 'center' ? `{\\centering ${t}\\par}` : t);
    }
    const width = `\\dimexpr${this.widthOf(wPt)}-2\\fboxsep-0.8pt`;
    const box = `\\parbox{${width}}{${inner.join('\\par ')}}`;
    if (border && fill) return [`\\noindent\\fcolorbox[HTML]{${border}}{${fill}}{${box}}`];
    if (fill) return [`\\noindent\\colorbox[HTML]{${fill}}{${box}}`];
    if (border) return [`\\noindent{\\color[HTML]{${border}}\\fbox{\\color{black}${box}}}`];
    return [`\\noindent${box}`];
  }

  /* -------------------------------------------------------------- lists */

  listLabel(level: NumLevel, ilvl: number, depth = ilvl): { ordered: boolean; opts: string } {
    const fmt = level.fmt;
    if (fmt === 'bullet' || fmt === 'none') {
      let ch = level.text;
      const code = ch.charCodeAt(0);
      if (code >= 0xf000 && code <= 0xf0ff) ch = SYMBOL_FONT[code.toString(16).toUpperCase()] ?? '•';
      if (ch === 'o' && /Courier/i.test(level.bulletFont ?? '')) ch = '◦';
      if (/Symbol/i.test(level.bulletFont ?? '') && ch === '·') ch = '•';
      const lab = ch === '•' ? '\\textbullet' : ch === '◦' || ch === '○' ? '$\\circ$' : ch === '▪' || ch === '■' ? '\\raisebox{0.15ex}{\\tiny$\\blacksquare$}' : ch === '–' || ch === '-' ? '--' : ch === '➢' ? '$\\triangleright$' : ch === '✓' ? '$\\checkmark$' : fmt === 'none' ? '' : escapeText(ch || '•');
      const defaults = ['\\textbullet', '--', '*', '$\\cdot$'];
      return { ordered: false, opts: lab === defaults[Math.min(3, depth)] ? '' : `label={${lab}}` };
    }
    const cmd = (f: string) => (f === 'lowerLetter' ? 'alph' : f === 'upperLetter' ? 'Alph' : f === 'lowerRoman' ? 'roman' : f === 'upperRoman' ? 'Roman' : 'arabic');
    const label = level.text
      .split(/(%\d)/)
      .map((part) => {
        const m = /^%(\d)$/.exec(part);
        if (!m) return escapeText(part);
        const k = Number(m[1]) - 1;
        if (k === ilvl) return `\\${cmd(fmt)}*`;
        return `\\arabic{${ENUM_COUNTERS[Math.min(3, k)]}}`;
      })
      .join('');
    const opts = [`label={${label}}`];
    if (level.start !== 1) opts.push(`start=${level.start}`);
    return { ordered: true, opts: opts.join(',') };
  }

  closeLists(to = 0): void {
    while (this.listStack.length > to) {
      const l = this.listStack.pop()!;
      this.out.push(`${'  '.repeat(this.listStack.length)}\\end{${l.ordered ? 'enumerate' : 'itemize'}}`);
    }
  }

  /* --------------------------------------------------------- paragraphs */

  async paragraph(p: XmlElement, items: Item[], idx: number, used: Set<number>): Promise<void> {
    if (this.flat?.skip.has(p)) return;
    // Word started a new page here (documents laid out page by page).
    if (p.attrs[PAGE_ATTR]) {
      this.closeLists();
      // A page that runs a line or two longer than Word's (other line breaks) stays one page.
      this.out.push('', '\\newpage\\enlargethispage{2\\baselineskip}');
    }
    if (p.attrs[GAP_ATTR]) this.out.push('', `\\vspace*{${pt(Number(p.attrs[GAP_ATTR]))}}`);
    const role = this.flat?.roles.get(p);
    if (role) {
      const done = await this.flatParagraph(p, role, items, idx, used);
      if (done) return;
    }
    const direct = parsePPr(child(p, 'ppr'));
    const style = this.styles.paragraph(direct.pStyle);
    const pp = mergePara(style.p, direct);
    const styleName = style.name.toLowerCase();
    const base = mergeRun(style.r, parseRPr(child(child(p, 'ppr'), 'rpr'), this.theme).hidden ? { hidden: true } : {});
    const wasSkipping = this.skipping();
    const segs = this.segments(p, base);
    if (wasSkipping && this.skipping()) return;
    if (wasSkipping && !segs.length) return;

    const drawings = segs.map((s) => (s as Seg & { drawing?: XmlElement }).drawing).filter(Boolean) as XmlElement[];
    const plain = segs.filter((s) => !s.raw).map((s) => s.text).join('');
    // A page made of text boxes and shapes placed by position (PDF-to-Word converters, posters,
    // forms): every box goes where it was on the page.
    if (drawings.filter((d) => firstDesc(d, 'anchor')).length >= 3 && plain.trim().length < 20) {
      if (pp.pageBreakBefore && !p.attrs[PAGE_ATTR]) this.out.push('', '\\newpage');
      if (await this.positioned(drawings)) return;
    }
    const hasDisplay = segs.some((s) => s.raw && s.text.startsWith('\n\\['));
    const onlyDrawing = drawings.length > 0 && !plain.trim() && !segs.some((s) => s.raw && s.text.trim() && !(s as Seg & { drawing?: XmlElement }).drawing);
    const heading = this.styles.headingLevel(direct.pStyle, direct);
    const isTitle = styleName === 'title';
    const isSubtitle = styleName === 'subtitle';
    const isCaption = styleName === 'caption' || (CAPTION_RE.test(plain) && plain.length < 300 && !!firstDesc(p, 'instrtext'));

    if (pp.pageBreakBefore && !p.attrs[PAGE_ATTR]) this.out.push('', '\\newpage');

    // Captions are taken by the figure or table next to them.
    if (isCaption) {
      const prev = items[idx - 1];
      const next = items[idx + 1];
      const nextIsFig = next && next.t === 'p' && !used.has(idx + 1) && this.isFigurePara(next.el);
      const prevTaken = prev && used.has(idx - 1);
      if (nextIsFig || (next && next.t === 'tbl' && !used.has(idx + 1)) || prevTaken) {
        // Handled by the neighbour.
        if (!prevTaken) return;
      }
      if (!this.captionStyle) {
        this.captionStyle = style.r;
        this.captionJc = pp.jc;
      }
    }

    /* list items */
    const numId = pp.numId;
    const level = numId && numId !== '0' ? this.numbering.level(numId, pp.ilvl ?? 0) : null;
    if (level && !heading) {
      const abs = this.numbering.abstractOf(numId!);
      const ilvlRaw = pp.ilvl ?? 0;
      // Nesting follows the indentation Word shows: a list indented further than
      // the open one goes inside it, even when it is a different list.
      const myIndent = direct.indLeft ?? level.indLeft ?? 36 * (ilvlRaw + 1);
      let depth = 0;
      while (depth < this.listStack.length && this.listStack[depth].indLeft < myIndent - 4) depth++;
      depth = Math.min(depth, 3);
      const { ordered, opts } = this.listLabel(level, Math.min(3, ilvlRaw), Math.min(depth, this.listStack.length));
      const key = `${abs}:${ilvlRaw}`;
      // Deeper levels restart; the same level continues.
      for (const k of [...this.counters.keys()]) if (k.startsWith(`${abs}:`) && Number(k.split(':')[1]) > ilvlRaw) this.counters.delete(k);
      const count = (this.counters.get(key) ?? level.start - 1) + 1;
      this.counters.set(key, count);
      if (this.listStack.length > depth + 1) this.closeLists(depth + 1);
      const top = this.listStack[depth];
      if (top && (top.abs !== abs || top.ordered !== ordered || top.ilvl !== ilvlRaw)) this.closeLists(depth);
      if (this.listStack.length < depth + 1) {
        if (this.listStack.length < depth) depth = this.listStack.length;
        const indent = myIndent - (this.listStack[depth - 1]?.indLeft ?? 0);
        const extra = [opts, ordered && count !== 1 && !opts.includes('start=') ? `start=${count}` : '', indent > 4 ? `leftmargin=${pt(indent)}` : '', 'itemsep=0pt', `topsep=${pt(depth ? 0 : pp.before ?? 0)}`, 'parsep=0pt']
          .filter(Boolean)
          .join(',');
        this.out.push(`${'  '.repeat(this.listStack.length)}\\begin{${ordered ? 'enumerate' : 'itemize'}}[${extra}]`);
        this.listStack.push({ abs, ilvl: ilvlRaw, ordered, indLeft: myIndent });
        this.pkgs.add('enumitem');
        this.report.lists++;
      }
      const text = this.inlineLatex(segs, base).trim();
      this.out.push(`${'  '.repeat(this.listStack.length)}\\item ${text}`);
      await this.trailingDrawings(drawings, false);
      return;
    }
    // A paragraph indented under a list item continues it.
    if (this.listStack.length) {
      const top = this.listStack[this.listStack.length - 1];
      if ((pp.indLeft ?? 0) >= top.indLeft - 2 && plain.trim()) {
        this.out.push(`${'  '.repeat(this.listStack.length)}\\par ${this.inlineLatex(segs, base).trim()}`);
        return;
      }
      this.closeLists();
    }

    /* headings */
    if (isTitle) {
      const text = this.inlineLatex(segs, style.r).trim();
      if (!text) return;
      const fmt = this.runFormat(style.r, true);
      this.out.push('', `\\noindent{${fmt} ${text}\\par}`);
      this.border(pp);
      this.report.headings++;
      return;
    }
    if (heading > 0) {
      const text = this.inlineLatex(segs, style.r).trim();
      if (!text) return;
      const lvl = Math.min(5, heading);
      const numbered = !!(pp.numId && pp.numId !== '0');
      if (!this.headingStyles.has(lvl)) this.headingStyles.set(lvl, { p: style.p, r: style.r, numbered });
      const cmd = LEVEL_CMD[lvl];
      this.out.push('', `\\${cmd}${numbered ? '' : '*'}{${text}}`);
      this.report.headings++;
      return;
    }

    /* figures (a paragraph holding only drawings) */
    if (onlyDrawing) {
      let caption = '';
      const next = items[idx + 1];
      const prev = items[idx - 1];
      const capOf = (el: XmlElement) => {
        const ps = this.styles.paragraph(parsePPr(child(el, 'ppr')).pStyle).name.toLowerCase();
        const t = textOfPara(el);
        return ps === 'caption' || (CAPTION_RE.test(t) && t.length < 300) ? t : null;
      };
      if (next && next.t === 'p' && capOf(next.el) !== null && /^(fig|chart|graph|diagram|image)/i.test(textOfPara(next.el).trim() || 'fig')) {
        caption = capOf(next.el)!.replace(CAPTION_RE, '');
        used.add(idx + 1);
        this.noteCaptionStyle(next.el);
      } else if (prev && prev.t === 'p' && !used.has(idx - 1) && capOf(prev.el) !== null && /^(fig|chart|graph|diagram|image)/i.test(textOfPara(prev.el).trim())) {
        // Caption above: it was already written as text; leave it.
      }
      const lines: string[] = [];
      for (const d of drawings) lines.push(...(await this.drawingLatex(d, caption, true)));
      const centred = pp.jc === 'center';
      const right = pp.jc === 'right';
      const isFloat = lines.some((l) => /\\begin\{(figure|center)\}/.test(l));
      if (!isFloat && lines.length) {
        if (centred) this.out.push('', '\\begin{center}', ...lines, '\\end{center}');
        else if (right) this.out.push('', '\\begin{flushright}', ...lines, '\\end{flushright}');
        else this.out.push('', `\\noindent ${lines.join('\n')}`);
      } else this.out.push('', ...lines);
      if (caption) used.add(idx + 1);
      return;
    }

    /* ordinary paragraphs */
    if (this.flat) await this.inlineDrawings(segs);
    this.tabStops(p, segs, pp);
    // A line break with nothing before it on its line (blank lines typed with Shift+Enter) needs a box to end.
    const text = this.inlineLatex(segs, base).trim().replace(/^((?:\\newline(?:\{\})?\s*)+)/, '\\mbox{}$1').replace(/(\\newline(?:\{\})?\s*)(?=\\newline)/g, '$1\\mbox{}');
    if (!text && !hasDisplay) {
      if (!drawings.length) this.out.push('', '\\vspace{\\baselineskip}');
      await this.trailingDrawings(drawings, true);
      return;
    }
    this.report.paragraphs++;
    // The paragraph's style, where it differs from Normal (Quote, Subtitle...).
    const styleWrap = this.runFormat(this.paraDiff(style.r));
    let body = styleWrap ? `{${styleWrap} ${text}\\par}` : text;
    if (isSubtitle && !styleWrap) body = text;
    const first = (pp.indFirst ?? 0) - (pp.indHanging ?? 0) - (this.normal.p.indFirst ?? 0);
    if (first > 1) body = `\\hspace*{${pt(first)}}${body}`;
    else if (first < -1 && (this.normal.p.indFirst ?? 0) > 1 && (pp.indFirst ?? 0) - (pp.indHanging ?? 0) <= 0.5) body = `\\noindent ${body}`;
    // A line height set exactly, unlike the text's (small print, an address block): kept.
    if (this.flat && pp.lineRule === 'exact' && pp.line && Math.abs(pp.line - this.flat.body.line) > 1.5) {
      const w = new Map<number, number>();
      for (const sg of segs) if (!sg.raw && sg.text.trim()) w.set(sg.r.size ?? this.bodySize, (w.get(sg.r.size ?? this.bodySize) ?? 0) + sg.text.length);
      const size = [...w.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? this.bodySize;
      if (pp.line >= size * 0.95) body = `{\\fontsize{${+size.toFixed(2)}}{${+pp.line.toFixed(2)}}\\selectfont ${body}\\par}`;
    }
    if (pp.shade) body = `\\colorbox[HTML]{${pp.shade}}{\\parbox{\\dimexpr\\linewidth-2\\fboxsep}{${body}}}`;
    const indL = (pp.indLeft ?? 0) - (this.normal.p.indLeft ?? 0);
    const indR = (pp.indRight ?? 0) - (this.normal.p.indRight ?? 0);
    const lines: string[] = [];
    // As paragraphs of their own (not center/flushright, which add space around them that Word does not).
    if (pp.jc === 'center' && this.normal.p.jc !== 'center') lines.push(`{\\centering ${body}\\par}`);
    else if (pp.jc === 'right') lines.push(`{\\raggedleft ${body}\\par}`);
    else if (pp.jc === 'both' && this.ragged) lines.push(`{\\justifying ${body}\\par}`);
    else if (pp.jc === 'left' && !this.ragged) lines.push(`{\\RaggedRight ${body}\\par}`);
    else lines.push(body);
    if (indL > 2 || indR > 2) {
      this.pkgs.add('changepage');
      lines.unshift(`\\begin{adjustwidth}{${pt(Math.max(0, indL))}}{${pt(Math.max(0, indR))}}`);
      lines.push('\\end{adjustwidth}');
    }
    // Extra space above, set by hand (documents without styles).
    if (this.flat) {
      const extra = (pp.before ?? 0) - this.flat.body.parskip;
      const prevLine = this.out[this.out.length - 1] ?? '';
      if (extra > 1 && !/^\\(sub)*section|^\\end\{(itemize|figure|table|center|equation\*?)\}/.test(prevLine)) lines.unshift(`\\vspace{${pt(extra)}}`);
      // The first paragraph after a heading keeps its indent, as in Word.
      if (/^\\(sub)*section/.test(prevLine) && (pp.indFirst ?? 0) > 1) this.pkgs.add('indentfirst');
    }
    else {
      // Word's own spacing where a paragraph sets it (an address block with no space after its
      // lines): the difference from the space every paragraph gets here.
      const nAfter = this.normal.p.after ?? 0;
      const nBefore = this.normal.p.before ?? 0;
      const prevAfter = this.lastPara === this.out.length ? this.lastAfter : nAfter;
      const delta = prevAfter - nAfter + (pp.before ?? nBefore) - nBefore;
      if (Math.abs(delta) > 1 && this.lastPara === this.out.length) lines.unshift(`\\vspace{${pt(delta)}}`);
    }
    this.out.push('', ...lines);
    this.lastAfter = pp.after ?? this.normal.p.after ?? 0;
    this.lastPara = this.out.length;
    this.border(pp);
    // Pictures already placed in the line are not repeated after it.
    await this.trailingDrawings(this.flat ? drawings.filter((d) => segs.some((s) => (s as Seg & { drawing?: XmlElement }).drawing === d)) : drawings, true);
  }

  /** A paragraph whose part (heading, list item, caption, equation) was worked out from its formatting. */
  async flatParagraph(p: XmlElement, role: NonNullable<ReturnType<FlatPlan['roles']['get']>>, items: Item[], idx: number, used: Set<number>): Promise<boolean> {
    const direct = parsePPr(child(p, 'ppr'));
    const style = this.styles.paragraph(direct.pStyle);
    const base = style.r;
    const pp = mergePara(style.p, direct);
    switch (role.kind) {
      case 'heading': {
        this.closeLists();
        const segs = this.segments(p, base);
        const plainText = segs.filter((s) => !s.raw).map((s) => s.text).join('');
        const m = /^\s*(\d+(?:\.\d+)*)\.?\s+/.exec(plainText);
        const fmt = this.flat!.headings.get(role.level);
        const text = this.inlineLatex(segs, { ...base, b: true, size: fmt?.size ?? base.size, font: fmt?.font ?? base.font, i: fmt?.italic }, role.number && m ? m[0].length : 0).trim();
        if (!text) return true;
        const lvl = Math.min(5, role.level);
        const cmd = LEVEL_CMD[lvl];
        if (role.number) {
          // Keep the document's own numbers.
          const nums = role.number.split('.').map(Number);
          const want = nums[nums.length - 1];
          const cur = this.flatCounters[lvl] ?? 0;
          for (let k = lvl + 1; k < this.flatCounters.length; k++) this.flatCounters[k] = 0;
          const lines = [''];
          if (want !== cur + 1) lines.push(`\\setcounter{${cmd}}{${want - 1}}`);
          lines.push(`\\${cmd}{${text}}`);
          this.flatCounters[lvl] = want;
          this.out.push(...lines);
        } else this.out.push('', `\\${cmd}*{${text}}`);
        this.flatHeadingLevels.add(lvl);
        this.report.headings++;
        return true;
      }
      case 'list': {
        const segs = this.segments(p, base);
        const left = role.left;
        const top = this.listStack[this.listStack.length - 1];
        if (!top || top.abs !== 'flat' || Math.abs(top.indLeft - left) > 2) {
          this.closeLists();
          const lab = role.bullet === '•' || role.bullet === '●' || role.bullet === '∙' || role.bullet === '·' ? '\\textbullet' : role.bullet === '◦' || role.bullet === '○' ? '$\\circ$' : role.bullet === '–' || role.bullet === '—' ? '--' : escapeText(role.bullet);
          const labelIndent = Math.max(0, left - role.hanging);
          const l = this.flat!.list;
          const parskip = this.flat!.body.parskip;
          const opts = [`label={${lab}}`, `leftmargin=${pt(left)}`, `labelindent=${pt(labelIndent)}`, 'labelwidth=!', 'labelsep=*', 'align=left', `itemsep=${pt(Math.max(0, l.itemsep - parskip))}`, `topsep=${pt(Math.max(0, l.topsep - parskip))}`, 'parsep=0pt', 'partopsep=0pt'];
          this.out.push(`\\begin{itemize}[${opts.join(',')}]`);
          this.listStack.push({ abs: 'flat', ilvl: 0, ordered: false, indLeft: left });
          this.pkgs.add('enumitem');
          this.report.lists++;
        }
        const drawings = segs.map((s) => (s as Seg & { drawing?: XmlElement }).drawing).filter(Boolean) as XmlElement[];
        await this.inlineDrawings(segs);
        this.out.push(`  \\item ${this.inlineLatex(segs, base, role.prefix).trim()}`);
        void drawings;
        return true;
      }
      case 'caption': {
        if (role.type === 'table') {
          const next = items.slice(idx + 1).find((x) => !this.flat!.skip.has(x.el));
          if (next && next.t === 'tbl') {
            this.pendingTableCaption = { text: role.text, label: role.label };
            return true;
          }
        } else {
          // A figure caption is taken by the picture before it; one left over is written as text.
          const prev = items.slice(0, idx).reverse().find((x) => !this.flat!.skip.has(x.el));
          if (prev && used.has(items.indexOf(prev) + 0) === false && this.lastFigureAt === this.out.length) {
            const capLine = `\\caption{${escapeText(role.text)}}`;
            // Put the caption inside the figure just written.
            const end = this.out.lastIndexOf('\\end{figure}');
            if (end >= 0) {
              this.out.splice(end, 0, capLine);
              this.lastFigureAt = this.out.length;
              this.captionsUsed++;
              return true;
            }
          }
        }
        return false;
      }
      case 'equation': {
        this.closeLists();
        const segs = this.segments(p, base);
        const parts: string[] = [];
        // A formula set as a picture floating over its line (as PDF-to-Word converters do): put back
        // where it was across the line, centred on the line, taking only the line's own height.
        const line = pp.lineRule === 'exact' && pp.line ? pp.line : this.bodySize * 1.2;
        let placed: string | null = null;
        for (const s of segs) {
          const d = (s as Seg & { drawing?: XmlElement }).drawing;
          if (d) {
            const info = await readDrawing(d, this.pkg, this.rels, this.theme);
            if (info?.kind === 'picture') {
              const path = await this.picture(info);
              if (!path) continue;
              const x = this.anchorX(d);
              const depth = info.hPt / 2 - line * 0.25;
              const pic = `\\raisebox{${pt(-depth)}}[${pt(line * 0.75)}][${pt(line * 0.25)}]{\\includegraphics[height=${pt(info.hPt)}]{${path}}}`;
              if (x !== null && !placed) placed = `\\makebox[0pt][l]{\\hspace*{${pt(Math.max(0, x))}}${pic}}`;
              else parts.push(`\\includegraphics[width=${pt(info.wPt)}]{${path}}`);
            }
          } else if (s.raw && s.text.includes('$')) parts.push(s.text.replace(/^\n?\\\[\n?|\n?\\\]\n?$/g, '').replace(/^\$|\$$/g, ''));
        }
        if (placed && !parts.length) {
          const extra = (pp.before ?? 0) - (this.flat?.body.parskip ?? 0);
          this.out.push('');
          if (extra > 1) this.out.push(`\\vspace{${pt(extra)}}`);
          this.out.push(`\\noindent${placed}\\hfill(${escapeText(role.tag)})\\par`);
          this.report.equations++;
          return true;
        }
        if (!parts.length) return false;
        this.out.push('', '\\begin{equation*}', parts.join('\\quad '), `\\tag{${role.tag}}`, '\\end{equation*}');
        this.report.equations++;
        return true;
      }
    }
  }

  /** Where a floating picture starts across the text block, points (null: not anchored by position). */
  anchorX(d: XmlElement): number | null {
    const anchor = firstDesc(d, 'anchor');
    const ph = child(anchor, 'positionh');
    const off = child(ph, 'posoffset');
    if (!anchor || !ph || !off) return null;
    const v = Number(off.children.map((x) => (x.type === 'text' ? x.value : '')).join('')) / 12700;
    if (!Number.isFinite(v)) return null;
    const from = at(ph, 'relativeFrom');
    return from === 'page' ? v - this.marginLeft : from === 'margin' || from === 'column' ? v : null;
  }

  /**
   * Tabs to the paragraph's own tab stops: a right (or centre) stop pushes what follows to the
   * right margin (dates on a CV line), a left stop goes to its position (tabto).
   */
  tabStops(p: XmlElement, segs: Seg[], pp: ParaProps): void {
    const own = childrenNamed(child(child(p, 'ppr'), 'tabs'), 'tab');
    const style = this.styles.paragraph(pp.pStyle);
    void style;
    const stops = own
      .filter((t) => at(t) !== 'clear' && at(t) !== 'bar')
      .map((t) => ({ val: at(t) ?? 'left', pos: twips(at(t, 'pos')) ?? 0 }))
      .sort((a, b) => a.pos - b.pos);
    if (!stops.length) return;
    let n = 0;
    for (let k = 0; k < segs.length; k++) {
      if (!(segs[k].raw && segs[k].text === '\\quad{}')) continue;
      const stop = stops[Math.min(n, stops.length - 1)];
      n++;
      if (stop.val === 'right' || stop.val === 'end' || stop.val === 'center') segs[k] = { ...segs[k], text: '\\hfill{}' };
      else if (stop.pos - (pp.indLeft ?? 0) > 2) {
        this.pkgs.add('tabto');
        segs[k] = { ...segs[k], text: `\\tabto{${pt(stop.pos - (pp.indLeft ?? 0))}}` };
      }
    }
  }

  /** Small pictures sitting in a line of text (formulas set as pictures): in place, on the line. */
  async inlineDrawings(segs: Seg[]): Promise<void> {
    for (let k = 0; k < segs.length; k++) {
      const d = (segs[k] as Seg & { drawing?: XmlElement }).drawing;
      if (!d) continue;
      const info = ln(d) === 'drawing' ? await readDrawing(d, this.pkg, this.rels, this.theme) : null;
      if (!info || info.kind !== 'picture' || info.hPt > this.bodySize * 2.6 || info.hPt <= 0) continue;
      const path = await this.picture(info);
      if (!path) continue;
      segs[k] = { text: `$\\vcenter{\\hbox{\\includegraphics[height=${pt(info.hPt)}]{${path}}}}$`, raw: true, r: segs[k].r };
      // A tab kept the picture's room in the line: it goes.
      const next = segs[k + 1];
      if (next && next.raw && next.text === '\\quad{}') segs.splice(k + 1, 1);
    }
  }

  noteCaptionStyle(el: XmlElement): void {
    if (this.captionStyle) return;
    const pp = parsePPr(child(el, 'ppr'));
    const st = this.styles.paragraph(pp.pStyle);
    this.captionStyle = st.r;
    this.captionJc = pp.jc ?? st.p.jc;
  }

  /** Drawings sitting inside a text paragraph, written after it. */
  async trailingDrawings(drawings: XmlElement[], block: boolean): Promise<void> {
    for (const d of drawings) {
      const lines = await this.drawingLatex(d, '', block);
      if (lines.length) this.out.push('', ...lines);
    }
  }

  isFigurePara(p: XmlElement): boolean {
    return (!!firstDesc(p, 'drawing') || !!firstDesc(p, 'pict')) && !textOfPara(p).trim();
  }

  border(pp: ParaProps): void {
    if (pp.borderBottom) {
      const b = pp.borderBottom;
      // Under the paragraph, on a line of its own, close under the text.
      this.out.push('', `\\nointerlineskip\\vspace{1pt}\\noindent{\\color[HTML]{${b.color}}\\rule{\\linewidth}{${pt(Math.max(0.4, b.width))}}}`, '');
    }
  }

  /** Font commands for a set of run properties (for titles, headings, styles). */
  runFormat(r: RunProps, full = false): string {
    const parts: string[] = [];
    if (r.size && (full || Math.abs(r.size - this.bodySize) > 0.26)) parts.push(sizeSwitch(r.size, this.cls) || '\\normalsize');
    const fam = this.familyOf(r.font);
    if (fam !== this.bodyFamily) parts.push(fam === 'sans' ? '\\sffamily' : fam === 'mono' ? '\\ttfamily' : '\\rmfamily');
    if (r.b) parts.push('\\bfseries');
    if (r.i) parts.push('\\itshape');
    if (r.smallCaps) parts.push('\\scshape');
    if (r.sl) parts.push('\\slshape');
    if (r.color && r.color !== 'AUTO' && !isBlackish(r.color)) parts.push(`\\color[HTML]{${r.color}}`);
    return parts.join('');
  }

  paraDiff(r: RunProps): RunProps {
    const n = this.normal.r;
    return {
      size: r.size !== n.size ? r.size : undefined,
      font: r.font !== n.font ? r.font : n.font,
      b: r.b && !n.b,
      i: r.i && !n.i,
      smallCaps: r.smallCaps && !n.smallCaps,
      color: r.color !== n.color ? r.color : undefined,
    };
  }

  /* ------------------------------------------------------------- tables */

  async table(tbl: XmlElement, items: Item[], idx: number, used: Set<number>): Promise<void> {
    this.closeLists();
    if (tbl.attrs[PAGE_ATTR]) this.out.push('', '\\newpage\\enlargethispage{2\\baselineskip}');
    if (tbl.attrs[GAP_ATTR]) this.out.push('', `\\vspace*{${pt(Number(tbl.attrs[GAP_ATTR]))}}`);
    const tblPr = child(tbl, 'tblpr');
    const styleId = at(child(tblPr, 'tblstyle'));
    const tstyle = this.styles.table(styleId);
    const look = child(tblPr, 'tbllook');
    const firstRowOn = look ? at(look, 'firstRow') !== '0' && !(at(look, 'val') && (parseInt(at(look, 'val')!, 16) & 0x20) === 0 && at(look, 'firstRow') === undefined) : true;
    const directBorders = child(tblPr, 'tblborders');
    const grid = childrenNamed(child(tbl, 'tblgrid'), 'gridcol').map((g) => twips(at(g, 'w')) ?? 0);
    const rows = childrenNamed(tbl, 'tr');
    const ncol = Math.max(grid.length, ...rows.map((r) => childrenNamed(r, 'tc').reduce((n, c) => n + (Number(at(child(child(c, 'tcpr'), 'gridspan'))) || 1), 0)));
    while (grid.length < ncol) grid.push(0);
    const known = grid.filter((w) => w > 0);
    const avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 80;
    const widths = grid.map((w) => (w > 0 ? w : avg));
    const total = widths.reduce((a, b) => a + b, 0);
    const textW = this.textWidth;
    const scale = total > textW ? textW / total : 1;
    const colW = widths.map((w) => w * scale);

    // Cells with their grid position, spans and vertical merges.
    type Sides = { top?: boolean; bottom?: boolean; left?: boolean; right?: boolean };
    interface Cell { col: number; span: number; tex: string; shade?: string; jc?: string; vmerge?: 'restart' | 'continue'; rows: number; bold?: boolean; b: Sides }
    const side = (el: XmlElement | null): boolean | undefined => (el ? !!at(el) && at(el) !== 'nil' && at(el) !== 'none' : undefined);
    const tb = child(tblPr, 'tblborders');
    const tblSides = { top: side(child(tb, 'top')), bottom: side(child(tb, 'bottom')), left: side(child(tb, 'left') ?? child(tb, 'start')), right: side(child(tb, 'right') ?? child(tb, 'end')), insideH: side(child(tb, 'insideh')), insideV: side(child(tb, 'insidev')) };
    const styleAll = !directBorders && !!tstyle?.borders;
    const table: Cell[][] = [];
    for (let ri = 0; ri < rows.length; ri++) {
      const r = rows[ri];
      let col = Number(at(child(child(r, 'trpr'), 'gridbefore'))) || 0;
      const cells: Cell[] = [];
      for (const tc of childrenNamed(r, 'tc')) {
        const tcPr = child(tc, 'tcpr');
        const span = Number(at(child(tcPr, 'gridspan'))) || 1;
        const vm = child(tcPr, 'vmerge');
        const vmerge = vm ? (at(vm) === 'restart' ? 'restart' : 'continue') : undefined;
        const shd = at(child(tcPr, 'shd'), 'fill');
        let shade = shd && shd !== 'auto' && shd.toUpperCase() !== 'FFFFFF' ? shd.toUpperCase() : undefined;
        const head = ri === 0 && firstRowOn && tstyle?.firstRow;
        if (!shade && head) shade = tstyle!.firstRow!.shade;
        if (!shade && tstyle?.band1?.shade && ri % 2 === (firstRowOn && tstyle.firstRow ? 1 : 0)) shade = tstyle.band1.shade;
        const parts: string[] = [];
        // Indents and exact line heights of the cell's paragraphs (nested lines of an algorithm).
        const inds: number[] = [];
        const exact: number[] = [];
        const sizes: number[] = [];
        const rights: number[] = [];
        let jc: string | undefined;
        for (const p of kids(tc)) {
          if (ln(p) === 'p') {
            const pp = mergePara(this.styles.paragraph(parsePPr(child(p, 'ppr')).pStyle).p, parsePPr(child(p, 'ppr')));
            if (pp.lineRule === 'exact' && pp.line) exact.push(pp.line);
            if (pp.indRight !== undefined) rights.push(pp.indRight);
            for (const r of descendants(p, 'r')) {
              const sz = parseRPr(child(r, 'rpr'), this.theme).size;
              if (sz && descendants(r, 't').length) sizes.push(sz);
            }
            jc = jc ?? pp.jc;
            const pbase = this.styles.paragraph(pp.pStyle).r;
            const rbase = head ? mergeRun(pbase, tstyle!.firstRow!.r) : pbase;
            const segs = this.segments(p, rbase);
            let t = this.inlineLatex(segs, this.normal.r).trim().replace(/^((?:\\newline(?:\{\})?\s*)+)/, '\\mbox{}$1').replace(/(\\newline(?:\{\})?\s*)(?=\\newline)/g, '$1\\mbox{}');
            const draws = segs.map((s) => (s as Seg & { drawing?: XmlElement }).drawing).filter(Boolean) as XmlElement[];
            for (const d of draws) {
              const info = await readDrawing(d, this.pkg, this.rels, this.theme);
              if (info?.kind === 'picture') {
                const path = await this.picture(info);
                if (path) t += `\\includegraphics[width=\\linewidth,height=${pt(Math.max(8, info.hPt))},keepaspectratio]{${path}}`;
              }
            }
            if (pp.numId && pp.numId !== '0') {
              const lv = this.numbering.level(pp.numId, pp.ilvl ?? 0);
              if (lv?.fmt === 'bullet') t = `\\textbullet~${t}`;
            }
            if (t) {
              parts.push(t);
              inds.push((pp.indLeft ?? 0) + (pp.indFirst ?? 0) - (pp.indHanging ?? 0));
            }
          } else if (ln(p) === 'tbl') {
            parts.push(escapeText(descendants(p, 't').map((x) => x.children.map((c) => (c.type === 'text' ? c.value : '')).join('')).join(' ')));
            this.report.notes.push('A table nested inside a table cell was flattened to text.');
          }
        }
        const tcb = child(tcPr, 'tcborders');
        const b: Sides = { top: side(child(tcb, 'top')), bottom: side(child(tcb, 'bottom')), left: side(child(tcb, 'left') ?? child(tcb, 'start')), right: side(child(tcb, 'right') ?? child(tcb, 'end')) };
        let lead = '';
        if (inds.length === parts.length && parts.length) {
          const lo = Math.min(...inds);
          parts.forEach((t, k) => {
            if (inds[k] - lo > 1.5) parts[k] = `\\hspace*{${pt(inds[k] - lo)}}${t}`;
          });
          // The cell's own inner indent (documents converted from PDF use it instead of cell margins),
          // and text running past the cell's right edge, as Word lets it.
          if (lo > 1.5) lead += `\\leftskip=${pt(lo)}`;
          if (jc === 'both' && rights.length === parts.length && Math.max(...rights) < -1.5) lead += `\\rightskip=${pt(Math.max(...rights))}`;
        }
        let tex = (lead ? `${lead} ` : '') + parts.join('\\newline ');
        // Lines set at an exact height in Word keep it (the lines of one cell are one paragraph here).
        if (parts.length >= 1 && exact.length >= parts.length * 0.8 && sizes.length) {
          const line = exact.sort((x, y) => x - y)[Math.floor(exact.length / 2)];
          const size = sizes.sort((x, y) => x - y)[Math.floor(sizes.length / 2)];
          tex = `\\fontsize{${pt(size).replace('pt', '')}}{${pt(line).replace('pt', '')}}\\selectfont ${tex}`;
        }
        // A row of exact height in Word (a title page laid out as a table): the same height here,
        // with the space above the cell's first paragraph.
        const trH = child(child(r, 'trpr'), 'trheight');
        const rowH = trH && at(trH, 'hRule') === 'exact' ? twips(at(trH)) : undefined;
        if (rowH && rowH > 4 && tex) {
          const fp = childrenNamed(tc, 'p')[0];
          const before = fp ? (parsePPr(child(fp, 'ppr')).before ?? 0) : 0;
          // At least that height: taller text (other line breaks) makes the row taller instead of overlapping.
          tex = `\\minrow{${pt(rowH - 1)}}{${before > 1 ? `\\vspace*{${pt(before)}}` : ''}${tex}}`;
          this.pkgs.add('minrow');
        }
        cells.push({ col, span, tex, shade, jc, vmerge, rows: 1, b });
        col += span;
      }
      table.push(cells);
    }
    // Row counts of vertical merges.
    for (let ri = 0; ri < table.length; ri++) {
      for (const c of table[ri]) {
        if (c.vmerge !== 'restart') continue;
        let n = 1;
        while (ri + n < table.length && table[ri + n].some((d) => d.col === c.col && d.vmerge === 'continue')) n++;
        c.rows = n;
      }
    }
    // Column alignment: the most common paragraph alignment in each column.
    const colJc = colW.map((_, ci) => {
      const votes = new Map<string, number>();
      for (const row of table.slice(1).length ? table.slice(1) : table) for (const c of row) if (c.col === ci && c.span === 1) votes.set(c.jc ?? 'left', (votes.get(c.jc ?? 'left') ?? 0) + 1);
      return [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'left';
    });
    this.pkgs.add('array');
    const alignCmd = (jc: string | undefined) => (jc === 'center' ? '\\centering' : jc === 'right' ? '\\raggedleft' : jc === 'both' || jc === 'distribute' ? '' : '\\raggedright');
    // The cells' inner margins (Word's default is 0.075 in each side; documents converted from PDF set 0).
    const mar = child(tblPr, 'tblcellmar');
    const marOf = (el: XmlElement | null) => (el ? twips(at(el, 'w')) : undefined);
    const marL = marOf(child(mar, 'left') ?? child(mar, 'start')) ?? 5.4;
    const marR = marOf(child(mar, 'right') ?? child(mar, 'end')) ?? 5.4;
    const sep = Math.max(1.5, (marL + marR) / 2);
    const colSpec = (ci: number, span = 1, jc?: string) => {
      const w = colW.slice(ci, ci + span).reduce((a, b) => a + b, 0) + (span - 1) * 0;
      return `>{${alignCmd(jc ?? colJc[ci])}\\arraybackslash}p{${pt(Math.max(10, w - 2 * sep))}}`;
    };
    // Which lines are drawn: each cell's own borders, else the table's.
    const nrow = table.length;
    const ncols = colW.length;
    const cellAt = (ri: number, ci: number) => table[ri]?.find((c) => ci >= c.col && ci < c.col + c.span);
    const hLine = (ri: number, ci: number): boolean => {
      // The line above row ri (ri = nrow: under the last row).
      const above = ri > 0 ? cellAt(ri - 1, ci) : undefined;
      const below = ri < nrow ? cellAt(ri, ci) : undefined;
      if (below?.vmerge === 'continue') return false;
      const own = below?.b.top ?? above?.b.bottom;
      if (own !== undefined) return own;
      if (styleAll) return true;
      return (ri === 0 ? tblSides.top : ri === nrow ? tblSides.bottom : tblSides.insideH) ?? false;
    };
    const vLine = (bi: number): boolean => {
      // Boundary bi between columns bi-1 and bi: drawn when most rows draw it.
      let yes = 0;
      let n = 0;
      for (let ri = 0; ri < nrow; ri++) {
        const l = bi > 0 ? cellAt(ri, bi - 1) : undefined;
        const r = bi < ncols ? cellAt(ri, bi) : undefined;
        if (l && r && l === r) continue;
        n++;
        const own = r?.b.left ?? l?.b.right;
        const v = own !== undefined ? own : styleAll ? true : ((bi === 0 ? tblSides.left : bi === ncols ? tblSides.right : tblSides.insideV) ?? false);
        if (v) yes++;
      }
      return n > 0 && yes > n / 2;
    };
    const vbars = Array.from({ length: ncols + 1 }, (_, bi) => (vLine(bi) ? '|' : ''));
    const bar = vbars[0];
    const spec = colW.map((_, ci) => vbars[ci] + colSpec(ci)).join('') + vbars[ncols];
    const ruleAt = (ri: number): string => {
      const on = Array.from({ length: ncols }, (_, ci) => hLine(ri, ci));
      if (on.every(Boolean)) return '\\hline';
      const segs: string[] = [];
      let start = -1;
      for (let k = 0; k <= ncols; k++) {
        if (k < ncols && on[k] && start < 0) start = k;
        if ((k === ncols || !on[k]) && start >= 0) {
          segs.push(`\\cline{${start + 1}-${k}}`);
          start = -1;
        }
      }
      return segs.join('');
    };
    const long = rows.length > 30;
    const env = long ? 'longtable' : 'tabular';
    if (long) this.pkgs.add('longtable');
    const lines: string[] = [];
    // Caption: a caption paragraph just before or after the table.
    let caption = '';
    let captionAbove = false;
    const capText = (it: Item | undefined) => {
      if (!it || it.t !== 'p') return null;
      const ps = this.styles.paragraph(parsePPr(child(it.el, 'ppr')).pStyle).name.toLowerCase();
      const t = textOfPara(it.el);
      return (ps === 'caption' || CAPTION_RE.test(t)) && /^\s*tab/i.test(t) ? t : null;
    };
    const before = capText(items[idx - 1]);
    const after = capText(items[idx + 1]);
    if (this.pendingTableCaption) {
      // The caption (label and title) worked out from the formatting, just above.
      caption = this.pendingTableCaption.text;
      captionAbove = true;
      this.pendingTableCaption = null;
    } else if (after !== null && !used.has(idx + 1)) {
      caption = after.replace(CAPTION_RE, '');
      used.add(idx + 1);
      this.noteCaptionStyle((items[idx + 1] as { el: XmlElement }).el);
    } else if (before !== null && this.out.length) {
      // The caption above was already written as a paragraph: take it back.
      caption = before.replace(CAPTION_RE, '');
      captionAbove = true;
      this.noteCaptionStyle((items[idx - 1] as { el: XmlElement }).el);
      for (let k = this.out.length - 1; k >= 0; k--) {
        if (this.out[k].includes(escapeText(before.replace(CAPTION_RE, '').trim()).slice(0, 20))) {
          this.out.splice(k, 1);
          break;
        }
      }
    }
    const jcTbl = at(child(tblPr, 'jc'));
    if (!long) {
      if (caption) {
        this.pkgs.add('float');
        lines.push('\\begin{table}[H]', jcTbl === 'center' ? '\\centering' : '\\raggedright');
        if (captionAbove) lines.push(`\\caption{${escapeText(caption)}}`);
      } else lines.push(jcTbl === 'center' ? '\\begin{center}' : '\\noindent');
    }
    // A table set out from (or into) the margin by its indent.
    const tblInd = twips(at(child(tblPr, 'tblind'), 'w'));
    if (!long && !caption && jcTbl !== 'center' && tblInd && Math.abs(tblInd) > 1.5) lines.push(`\\hspace*{${pt(tblInd)}}%`);
    const ownSep = Math.abs(sep - 6) > 0.3;
    if (ownSep) lines.push(`{\\setlength{\\tabcolsep}{${pt(sep)}}%`);
    lines.push(`\\begin{${env}}{${spec}}`);
    if (long && caption && captionAbove) lines.push(`\\caption{${escapeText(caption)}}\\\\`);
    const top = ruleAt(0);
    if (top) lines.push(top);
    table.forEach((row, ri) => {
      const cellsOut: string[] = [];
      let col = 0;
      const sorted = [...row].sort((a, b) => a.col - b.col);
      for (const c of sorted) {
        while (col < c.col) {
          cellsOut.push('');
          col++;
        }
        let tex = c.vmerge === 'continue' ? '' : c.tex;
        if (c.vmerge === 'restart' && c.rows > 1) {
          this.pkgs.add('multirow');
          tex = `\\multirow{${c.rows}}{=}{${tex}}`;
        }
        if (c.shade && !isBlackish(c.shade)) {
          tex = `\\cellcolor[HTML]{${c.shade}}${tex}`;
          this.pkgs.add('xcolor-table');
        }
        if (c.span > 1 || (c.jc && c.jc !== colJc[c.col])) tex = `\\multicolumn{${c.span}}{${c.col === 0 ? bar : ''}${colSpec(c.col, c.span, c.jc)}${vbars[c.col + c.span]}}{${tex}}`;
        cellsOut.push(tex);
        col += c.span;
      }
      while (col < colW.length) {
        cellsOut.push('');
        col++;
      }
      const rule = ruleAt(ri + 1);
      lines.push(`${cellsOut.join(' & ')} \\\\${rule ? ` ${rule}` : ''}`);
    });
    if (long && caption && !captionAbove) lines.push(`\\caption{${escapeText(caption)}}`);
    lines.push(`\\end{${env}}${ownSep ? '}' : ''}`);
    if (!long) {
      if (caption) {
        if (!captionAbove) lines.push(`\\caption{${escapeText(caption)}}`);
        lines.push('\\end{table}');
      } else if (jcTbl === 'center') lines.push('\\end{center}');
    }
    this.report.tables++;
    this.out.push('', ...lines);
  }

  textWidth = 451;
  /** Left edge of the text block from the page's left edge, points. */
  marginLeft = 72;
  /** Top margin, points. */
  marginTop = 72;
  /** Height of the text block, points. */
  textHeight = 650;
  /** Pages laid out with positioned boxes. */
  positionedPages = 0;
  /** Where the last ordinary paragraph ended in the output, and the space Word put after it. */
  lastPara = -1;
  lastAfter = 0;
}

/** The words of an element (paragraph or table), paragraph by paragraph, escaped for LaTeX. */
function plainOf(el: XmlElement): string {
  const paras = ln(el) === 'p' ? [el] : descendants(el, 'p');
  return paras
    .map((p) =>
      descendants(p, 't')
        .map((t) => t.children.map((x) => (x.type === 'text' ? x.value : '')).join(''))
        .join(''),
    )
    .map((t) => escapeText(t.trim()))
    .filter(Boolean)
    .join('\n\n');
}

export async function convertDocx(file: Blob, opts: DocxConvertOptions): Promise<ConversionResult> {
  try {
    return await convertDocxFull(file, opts);
  } catch (err) {
    // Not a Word file at all: say so. Otherwise keep the words, whatever happened.
    if (err instanceof DocxError) throw err;
    let pkg: DocxPackage;
    try {
      pkg = await openDocx(file, opts.name);
    } catch {
      throw err;
    }
    const docPath = pkg.entries.has('word/document.xml') ? 'word/document.xml' : [...pkg.entries.keys()].find((p) => /(^|\/)document\.xml$/.test(p));
    const xml = docPath ? await pkg.readXml(docPath).catch(() => null) : null;
    const body = xml ? child(xml, 'body') : null;
    if (!body) throw err;
    const report = emptyReport('docx');
    const text = plainOf(body);
    report.paragraphs = text ? text.split('\n\n').length : 0;
    report.notes.push('The formatting of this document could not be converted, so its text was kept as plain paragraphs. Pictures and equations are not included.');
    const tex = withUnicodeDeclarations(
      [`% Converted from Word by FlowTikZ: ${opts.name.replace(/[\r\n%]/g, ' ')}`, '\\documentclass[11pt]{article}', '\\usepackage[T1]{fontenc}', '\\usepackage[utf8]{inputenc}', '\\usepackage{lmodern}', '\\usepackage[margin=1in]{geometry}', '', '\\begin{document}', '', text, '', '\\end{document}', ''].join('\n'),
      report.notes,
    );
    return { name: slug(opts.name.replace(/\.(docx|docm|dotx)$/i, ''), 'document'), files: [{ path: 'main.tex', data: tex }], mainPath: 'main.tex', report };
  }
}

async function convertDocxFull(file: Blob, opts: DocxConvertOptions): Promise<ConversionResult> {
  opts.onProgress?.({ stage: 'Opening the Word document', done: 0, total: 1 });
  const pkg = await openDocx(file, opts.name);
  const docPath = pkg.entries.has('word/document.xml') ? 'word/document.xml' : [...pkg.entries.keys()].find((p) => /(^|\/)document\.xml$/.test(p))!;
  const xml = await pkg.readXml(docPath);
  if (!xml) throw new Error('The document body could not be read.');
  const theme = await readTheme(pkg);
  const styles = await Styles.read(pkg, theme);
  const numbering = await Numbering.read(pkg);
  const rels = await pkg.rels(docPath);
  const c = new Converter(pkg, styles, numbering, theme, rels, opts);
  c.normal = styles.paragraph(styles.normalId);
  if (!c.normal.r.font) c.normal.r.font = theme.minor;
  {
    // The font most of the text is actually set in (documents that set every run's font by hand,
    // or keep their text in boxes, leave Normal's font unused).
    const use = new Map<string, number>();
    let all = 0;
    for (const r of descendants(xml, 'r')) {
      const n = descendants(r, 't').reduce((a, t) => a + t.children.map((x) => (x.type === 'text' ? x.value : '')).join('').trim().length, 0);
      if (!n) continue;
      all += n;
      const f = at(firstDesc(r, 'rfonts'), 'ascii') ?? at(firstDesc(r, 'rfonts'), 'hAnsi');
      if (f) use.set(f, (use.get(f) ?? 0) + n);
    }
    // Faces of one family count together ("LM Roman 10", "LM Roman Caps 10", "LMRoman12-Bold").
    const fam = (f: string) => f.replace(/[-,]?\s*(Bold|Italic|Regular|Caps|Slanted|Oblique|Demi|Light|\d+)\b/gi, '').replace(/\s+/g, ' ').trim();
    const byFam = new Map<string, { n: number; face: string }>();
    for (const [f, n] of use) {
      const k = fam(f);
      const cur = byFam.get(k);
      if (!cur || n > (use.get(cur.face) ?? 0)) byFam.set(k, { n: (cur?.n ?? 0) + n, face: f });
      else cur.n += n;
    }
    const top = [...byFam.values()].sort((a, b) => b.n - a.n)[0];
    if (top && all > 200 && top.n > all * 0.6 && fam(top.face) !== fam(c.normal.r.font ?? '')) c.normal.r.font = top.face;
  }
  c.bodySize = c.normal.r.size ?? 11;
  c.cls = classSize(c.bodySize);
  c.bodyFamily = c.familyOf(c.normal.r.font);
  c.ragged = (c.normal.p.jc ?? 'left') !== 'both';

  // Notes.
  for (const [part, map] of [
    ['word/footnotes.xml', c.footnotes],
    ['word/endnotes.xml', c.endnotes],
  ] as const) {
    const nx = await pkg.readXml(part);
    for (const n of kids(nx)) if (!at(n, 'type') || at(n, 'type') === 'normal') map.set(at(n, 'id') ?? '', n);
  }

  const body = child(xml, 'body');
  if (!body) throw new Error('The document has no body.');
  let items: Item[] = [];
  const collect = (el: XmlElement) => {
    for (const k of kids(el)) {
      const n = ln(k);
      if (n === 'p') items.push({ t: 'p', el: k });
      else if (n === 'tbl') items.push({ t: 'tbl', el: k });
      else if (n === 'sdt') collect(child(k, 'sdtcontent') ?? k);
      else if (n === 'customxml' || n === 'ins') collect(k);
    }
  };
  collect(body);
  // A document set entirely by hand (often made from a PDF): work out its structure first.
  try {
    if (isFlat(items)) {
      const r = planFlat(items, styles, theme);
      items = r.items;
      c.flat = r.plan;
      const b = r.plan.body;
      c.bodySize = b.size;
      c.cls = classSize(b.size);
      c.normal = { ...c.normal, p: { ...c.normal.p, indFirst: b.firstIndent, indRight: b.indRight, indLeft: b.indLeft, after: b.parskip, before: 0, ...(b.line ? { line: b.line, lineRule: 'exact' as const } : {}) }, r: { ...c.normal.r, size: b.size } };
      c.ragged = false;
    }
  } catch {
    c.flat = null;
  }

  // Page geometry from the last section.
  const sect = child(body, 'sectpr') ?? descendants(body, 'sectpr').pop() ?? null;
  const pgSz = child(sect, 'pgsz');
  const pgMar = child(sect, 'pgmar');
  const W = twips(at(pgSz, 'w')) ?? 612;
  const H = twips(at(pgSz, 'h')) ?? 792;
  const mar = {
    top: twips(at(pgMar, 'top')) ?? 72,
    right: twips(at(pgMar, 'right')) ?? 72,
    bottom: twips(at(pgMar, 'bottom')) ?? 72,
    left: twips(at(pgMar, 'left')) ?? 72,
  };
  if (c.flat) {
    // Text set wider (or narrower) than the margins on every line: that is the real text block.
    mar.right += c.flat.body.indRight;
    mar.left += c.flat.body.indLeft;
  }
  c.textWidth = W - mar.left - mar.right;
  c.marginLeft = mar.left;
  c.marginTop = mar.top;
  c.textHeight = H - mar.top - mar.bottom;
  const cols = Number(at(child(sect, 'cols'), 'num')) || 1;
  const colSpace = twips(at(child(sect, 'cols'), 'space')) ?? 36;
  if (cols > 1) c.textWidth = (c.textWidth - colSpace * (cols - 1)) / cols;
  // Running headers and footers, read from their parts.
  const hf = await readHeadersFooters(c, sect, rels, pkg);
  const pageNumbers = hf.pageNumbers;

  /* body */
  const used = new Set<number>();
  for (let i = 0; i < items.length; i++) {
    if (i % 25 === 0) {
      opts.onProgress?.({ stage: 'Converting text, lists, tables and equations', done: i, total: items.length });
      await yieldToUi();
    }
    if (used.has(i)) continue;
    const it = items[i];
    // One paragraph or table that cannot be converted keeps its words, as plain text.
    const mark = c.out.length;
    try {
      if (it.t === 'tbl') await c.table(it.el, items, i, used);
      else await c.paragraph(it.el, items, i, used);
    } catch {
      c.out.length = mark;
      try {
        c.closeLists();
      } catch {
        /* the list stack is reset below */
      }
      const plain = plainOf(it.el);
      if (plain) c.out.push('', plain);
      c.report.fallbacks = (c.report.fallbacks ?? 0) + 1;
    }
  }
  if (c.report.fallbacks) c.report.notes.push(`${c.report.fallbacks} passage${c.report.fallbacks > 1 ? 's' : ''} could not be converted with ${c.report.fallbacks > 1 ? 'their' : 'its'} formatting and ${c.report.fallbacks > 1 ? 'were' : 'was'} kept as plain text.`);
  c.closeLists();

  /* preamble */
  opts.onProgress?.({ stage: 'Writing LaTeX', done: 0, total: 1 });
  const pre: string[] = [`% Converted from Word by FlowTikZ: ${opts.name.replace(/[\r\n%]/g, ' ')}`];
  const clsOpts = [`${c.cls}pt`];
  if (cols > 1) clsOpts.push('twocolumn');
  if (hf.evenOdd) clsOpts.push('twoside');
  pre.push(`\\documentclass[${clsOpts.join(',')}]{article}`, '\\usepackage[T1]{fontenc}', '\\usepackage[utf8]{inputenc}');
  const font = c.normal.r.font ?? theme.minor;
  if (c.bodyFamily === 'sans') {
    pre.push('\\usepackage[scaled=0.92]{helvet}', '\\renewcommand{\\familydefault}{\\sfdefault}');
    c.report.fonts.push(`${font} → Helvetica${/Arial|Helvetica/i.test(font) ? '' : ', the closest standard sans-serif'}`);
  } else if (c.bodyFamily === 'mono') {
    pre.push('\\usepackage{courier}', '\\renewcommand{\\familydefault}{\\ttfamily}');
    c.report.fonts.push(`${font} → Courier`);
  } else if (/Palatino|Book Antiqua/i.test(font)) {
    pre.push('\\usepackage{mathpazo}');
    c.report.fonts.push(`${font} → Palatino`);
  } else if (/Computer Modern|CMU|Latin Modern|^LM ?(Roman|Sans|Mono)|^CM(R|SS|TT)\d/i.test(font)) {
    pre.push('\\usepackage{lmodern}');
    c.report.fonts.push(`${font} → Latin Modern`);
  } else {
    pre.push('\\usepackage{mathptmx}');
    c.report.fonts.push(`${font} → Times${/Times/i.test(font) ? '' : ', the closest standard serif'}`);
  }
  const headDist = twips(at(pgMar, 'header')) ?? 36;
  const footDist = twips(at(pgMar, 'footer')) ?? 36;
  const headGeo = hf.styles.length ? `,headheight=12pt,headsep=${pt(Math.max(6, mar.top - headDist - 9))},footskip=${pt(Math.max(14, mar.bottom - footDist + 12))}${hf.evenOdd ? ',asymmetric' : ''}` : '';
  pre.push(`\\usepackage[paperwidth=${pt(W)},paperheight=${pt(H)},left=${pt(mar.left)},right=${pt(mar.right)},top=${pt(mar.top)},bottom=${pt(mar.bottom)}${cols > 1 ? `,columnsep=${pt(colSpace)}` : ''}${headGeo}]{geometry}`);
  // Packages FlowTikZ figures and the text need, in a known-good order.
  const extra = ['array', 'multirow', 'longtable', 'enumitem', 'changepage', 'lastpage', 'indentfirst', 'tabto'];
  for (const p of PKG_ORDER) {
    if (!c.pkgs.has(p)) continue;
    if (p === 'xcolor') pre.push(c.pkgs.has('xcolor-table') ? '\\usepackage[table]{xcolor}' : '\\usepackage{xcolor}');
    else if (p === 'amsmath') pre.push('\\usepackage{amsmath,amssymb}');
    else if (p !== 'amssymb') pre.push(PKG_LINE[p]);
  }
  for (const p of extra) if (c.pkgs.has(p)) pre.push(`\\usepackage{${p}}`);
  if (c.positionedPages) {
    pre.push('\\setlength{\\unitlength}{1pt}');
    c.report.notes.push(`${c.positionedPages} part${c.positionedPages > 1 ? 's' : ''} of the document ${c.positionedPages > 1 ? 'are' : 'is'} made of text boxes placed by position (as PDF-to-Word converters and posters do); each box is kept where it was, as editable text in a picture environment.`);
  }
  if (c.pkgs.has('minrow')) {
    // A table cell at least #1 tall (Word's rows of fixed height), growing when its text needs more.
    pre.push('\\newsavebox{\\minrowbox}', '\\newcommand{\\minrow}[2]{\\sbox{\\minrowbox}{\\parbox[t]{\\linewidth}{#2}}\\ifdim\\dimexpr\\ht\\minrowbox+\\dp\\minrowbox\\relax<#1\\relax\\parbox[t][#1][t]{\\linewidth}{#2}\\else\\usebox{\\minrowbox}\\fi}');
  }
  if (c.ragged || [...c.out].some((l) => l.includes('\\justifying') || l.includes('\\RaggedRight'))) pre.push('\\usepackage{ragged2e}');
  // Paragraph spacing and line spacing as in Word.
  const after = c.normal.p.after ?? 0;
  const firstInd = c.normal.p.indFirst ?? 0;
  pre.push(`\\setlength{\\parindent}{${pt(firstInd)}}`, `\\setlength{\\parskip}{${pt(after)}}`);
  const line = c.normal.p.lineRule === 'auto' || !c.normal.p.lineRule ? c.normal.p.line ?? 1 : 0;
  const latexBase = c.cls === 10 ? 12 : c.cls === 11 ? 13.6 : 14.5;
  const wordSingle = (c.bodyFamily === 'sans' ? 1.22 : 1.15) * c.bodySize;
  if (line) {
    const ratio = (line * wordSingle) / latexBase;
    if (Math.abs(ratio - 1) > 0.02) pre.push(`\\linespread{${Math.round(ratio * 1000) / 1000}}`);
  } else if (c.normal.p.line) pre.push(`\\linespread{${Math.round((c.normal.p.line / latexBase) * 1000) / 1000}}`);
  // Headings worked out from their formatting.
  if (c.flat && c.flat.headings.size) {
    pre.push('\\usepackage{titlesec}');
    for (const [lvl, h] of [...c.flat.headings.entries()].sort((a, b) => a[0] - b[0])) {
      if (lvl > 5) continue;
      const cmd = LEVEL_CMD[lvl];
      const fam = c.familyOf(h.font);
      const fmt = `${fam === 'sans' ? '\\sffamily' : fam === 'mono' ? '\\ttfamily' : '\\rmfamily'}${h.bold ? '\\bfseries' : ''}${h.italic ? '\\itshape' : ''}\\fontsize{${Math.round(h.size * 100) / 100}}{${Math.round(h.size * 120) / 100}}\\selectfont`;
      pre.push(`\\titleformat{\\${cmd}}${lvl >= 4 ? '[hang]' : ''}{${fmt}}{\\the${cmd}${h.dot ? '.' : ''}}{0.5em}{}`);
      pre.push(`\\titlespacing*{\\${cmd}}{0pt}{${pt(Math.max(0, h.before - after))}}{${pt(Math.max(0, h.after - after))}}`);
    }
    pre.push('\\setcounter{secnumdepth}{5}');
  }
  // Headings in Word's styles.
  if (c.headingStyles.size) {
    pre.push('\\usepackage{titlesec}');
    for (const [lvl, h] of [...c.headingStyles.entries()].sort((a, b) => a[0] - b[0])) {
      const cmd = LEVEL_CMD[lvl];
      const fmt = c.runFormat(h.r, true) || '\\normalsize';
      const caps = h.r.caps ? '\\MakeUppercase' : '';
      if (lvl >= 4) pre.push(`\\titleformat{\\${cmd}}[hang]{${fmt}}{\\the${cmd}}{1em}{${caps}}`);
      else pre.push(`\\titleformat{\\${cmd}}{${fmt}}{\\the${cmd}}{1em}{${caps}}`);
      // titlesec adds \parskip above and below on its own.
      pre.push(`\\titlespacing*{\\${cmd}}{0pt}{${pt(Math.max(0, (h.p.before ?? 12) - after))}}{${pt(Math.max(0, (h.p.after ?? 6) - after))}}`);
    }
    if ([...c.headingStyles.values()].some((h) => h.numbered)) pre.push('\\setcounter{secnumdepth}{5}');
  }
  if (c.flat && (c.report.figures || c.report.tables)) {
    const cs = c.flat.captions;
    const fam = c.familyOf(cs.labelFont);
    const label = `${fam === 'sans' ? '\\sffamily' : ''}${cs.labelBold ? '\\bfseries' : ''}`;
    const size = cs.size ? `\\fontsize{${cs.size}}{${Math.round(cs.size * 122) / 100}}\\selectfont` : '\\small';
    pre.push('\\usepackage{caption}', `\\DeclareCaptionFont{fdsize}{${size}}`, `\\DeclareCaptionFont{fdlabel}{${label || '\\relax'}}`, '\\captionsetup{font=fdsize,labelfont=fdlabel,labelsep=period,justification=justified,singlelinecheck=false}');
    if (cs.tableNewline) pre.push('\\captionsetup[table]{labelsep=newline,justification=centering}');
  } else if (c.captionStyle) {
    const fmt = c.runFormat(c.captionStyle, true);
    pre.push('\\usepackage{caption}', `\\DeclareCaptionFont{fdcap}{${fmt}}`, `\\captionsetup{font=fdcap,labelfont=fdcap${c.captionJc === 'center' ? '' : ',justification=raggedright,singlelinecheck=false'}}`);
  }
  if (c.strike) pre.push('\\newcommand{\\fdstrike}[1]{\\begingroup\\setbox0\\hbox{#1}\\rlap{\\rule[0.55ex]{\\wd0}{0.4pt}}\\box0\\endgroup}');
  if (hf.styles.length) {
    pre.push('\\usepackage{fancyhdr}', ...hf.styles);
  } else pre.push(pageNumbers ? '\\pagestyle{plain}' : '\\pagestyle{empty}');
  if (c.links) pre.push('\\usepackage[hidelinks]{hyperref}');
  // Styles and colours of FlowTikZ figures, where FlowTikZ looks for them.
  if (c.libs.size || c.defs.length) {
    pre.push(DEF_BEGIN);
    if (c.libs.size) pre.push(`\\usetikzlibrary{${[...c.libs].sort().join(',')}}`);
    pre.push(...c.defs.filter((d) => d.startsWith('\\pgfplotsset')), ...c.defs.filter((d) => d.startsWith('\\definecolor')).sort(), ...c.defs.filter((d) => !d.startsWith('\\pgfplotsset') && !d.startsWith('\\definecolor')));
    pre.push(DEF_END);
  }
  c.report.links = c.links;
  const bodyText = c.out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const tex = withUnicodeDeclarations([...pre, '', '\\begin{document}', ...(hf.firstStyle ? [`\\thispagestyle{${hf.firstStyle}}`] : []), ...(c.ragged ? ['\\RaggedRight'] : []), '', bodyText, '', '\\end{document}', ''].join('\n'), c.report.notes);
  c.files.unshift({ path: 'main.tex', data: tex });
  return { name: slug(opts.name.replace(/\.docx?$/i, ''), 'document'), files: c.files, mainPath: 'main.tex', report: c.report };
}

/**
 * Running headers and footers (fancyhdr): one page style for the document,
 * one for the first page when it differs, left and right pages when they
 * differ. Each header is its paragraph's text, split at its tabs into the
 * left, centre and right parts; a rule under it is kept.
 */
async function readHeadersFooters(c: Converter, sect: XmlElement | null, rels: Map<string, Rel>, pkg: DocxPackage): Promise<{ styles: string[]; firstStyle: string | null; evenOdd: boolean; pageNumbers: boolean }> {
  const res = { styles: [] as string[], firstStyle: null as string | null, evenOdd: false, pageNumbers: false };
  if (!sect) return res;
  const settings = await pkg.readXml('word/settings.xml').catch(() => null);
  res.evenOdd = !!(settings && child(settings, 'evenandoddheaders'));
  const titlePg = !!child(sect, 'titlepg');
  type Part = { left: string; center: string; right: string; rule: number };
  const read = async (kind: 'header' | 'footer', type: string): Promise<Part | null> => {
    const ref = childrenNamed(sect, `${kind}reference`).find((r) => (at(r, 'type') ?? 'default') === type);
    const rel = ref ? rels.get(at(ref, 'id') ?? '') : undefined;
    if (!rel) return null;
    const xml = await pkg.readXml(rel.target).catch(() => null);
    if (!xml) return null;
    const part: Part = { left: '', center: '', right: '', rule: 0 };
    const subRels = await pkg.rels(rel.target).catch(() => new Map<string, Rel>());
    void subRels;
    for (const p of childrenNamed(xml, 'p')) {
      const pp = mergePara(c.styles.paragraph(parsePPr(child(p, 'ppr')).pStyle).p, parsePPr(child(p, 'ppr')));
      const base = c.styles.paragraph(pp.pStyle).r;
      const segs = c.segments(p, base);
      if (segs.some((sg) => sg.raw && sg.text === '\\thepage{}')) res.pageNumbers = true;
      const parts: Seg[][] = [[]];
      for (const sg of segs) {
        if (sg.raw && sg.text === '\\quad{}') parts.push([]);
        else if (!(sg as Seg & { drawing?: XmlElement }).drawing) parts[parts.length - 1].push(sg);
      }
      const tex = parts.map((ps) => c.inlineLatex(ps, c.normal.r).trim());
      if (tex.length === 1) {
        if (pp.jc === 'right') part.right ||= tex[0];
        else if (pp.jc === 'center') part.center ||= tex[0];
        else part.left ||= tex[0];
      } else if (tex.length === 2) {
        part.left ||= tex[0];
        part.right ||= tex[1];
      } else if (tex.length >= 3) {
        part.left ||= tex[0];
        part.center ||= tex[1];
        part.right ||= tex.slice(2).join(' ');
      }
      if (pp.borderBottom) part.rule = Math.max(part.rule, pp.borderBottom.width);
    }
    return part.left || part.center || part.right || part.rule ? part : { left: '', center: '', right: '', rule: 0 };
  };
  const hDef = await read('header', 'default');
  const hEven = res.evenOdd ? await read('header', 'even') : null;
  const fDef = await read('footer', 'default');
  const fEven = res.evenOdd ? await read('footer', 'even') : null;
  const hFirst = titlePg ? await read('header', 'first') : null;
  const fFirst = titlePg ? await read('footer', 'first') : null;
  if (!hDef && !fDef && !hEven && !fEven && !hFirst && !fFirst) return res;
  const lines = (h: Part | null, f: Part | null, side: 'O' | 'E' | '') => {
    const out: string[] = [];
    const put = (cmd: string, p: Part | null) => {
      if (!p) return;
      if (p.left) out.push(`\\${cmd}[L${side}]{${p.left}}`);
      if (p.center) out.push(`\\${cmd}[C${side}]{${p.center}}`);
      if (p.right) out.push(`\\${cmd}[R${side}]{${p.right}}`);
    };
    put('fancyhead', h);
    put('fancyfoot', f);
    return out;
  };
  const main = [
    '\\fancypagestyle{fdmain}{',
    '  \\fancyhf{}',
    ...lines(hDef, fDef, res.evenOdd ? 'O' : '').map((l) => `  ${l}`),
    ...(res.evenOdd ? lines(hEven ?? hDef, fEven ?? fDef, 'E').map((l) => `  ${l}`) : []),
    `  \\renewcommand{\\headrulewidth}{${pt(Math.max(hDef?.rule ?? 0, hEven?.rule ?? 0))}}`,
    '  \\renewcommand{\\footrulewidth}{0pt}',
    '}',
    '\\pagestyle{fdmain}',
  ];
  res.styles.push(...main);
  if (titlePg) {
    res.styles.push('\\fancypagestyle{fdfirst}{', '  \\fancyhf{}', ...lines(hFirst, fFirst, '').map((l) => `  ${l}`), `  \\renewcommand{\\headrulewidth}{${pt(hFirst?.rule ?? 0)}}`, '  \\renewcommand{\\footrulewidth}{0pt}', '}');
    res.firstStyle = 'fdfirst';
  }
  return res;
}

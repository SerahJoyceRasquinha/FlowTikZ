import type { XmlElement } from '../../import/xml/parser';
import { at, child, childrenNamed, kids, ln, onOff, twips, type DocxPackage } from './ooxml';

/**
 * Word's formatting model: document defaults, a chain of styles (each based
 * on another), direct formatting on top, the theme's fonts and colours, and
 * numbering definitions for lists.
 */

export interface RunProps {
  b?: boolean;
  i?: boolean;
  u?: boolean;
  strike?: boolean;
  /** Hex RRGGBB, or 'auto'. */
  color?: string;
  /** Points. */
  size?: number;
  highlight?: string;
  shade?: string;
  vert?: 'superscript' | 'subscript' | 'baseline';
  smallCaps?: boolean;
  caps?: boolean;
  /** Slanted (a font named "... Slanted"/"Oblique"). */
  sl?: boolean;
  /** Raised (+) or lowered (-) from the baseline, points. */
  position?: number;
  font?: string;
  hidden?: boolean;
  rStyle?: string;
}

export interface ParaProps {
  pStyle?: string;
  jc?: 'left' | 'center' | 'right' | 'both';
  numId?: string;
  ilvl?: number;
  before?: number;
  after?: number;
  /** Line spacing: multiple of single (auto) or exact/at-least points. */
  line?: number;
  lineRule?: 'auto' | 'exact' | 'atLeast';
  indLeft?: number;
  indRight?: number;
  indFirst?: number;
  indHanging?: number;
  outline?: number;
  pageBreakBefore?: boolean;
  borderBottom?: { color: string; width: number };
  borderTop?: { color: string; width: number };
  shade?: string;
  keepNext?: boolean;
}

export interface StyleDef {
  id: string;
  name: string;
  type: string;
  basedOn?: string;
  p: ParaProps;
  r: RunProps;
  /** Table style: whole-table and conditional (first row, banding) formatting. */
  tbl?: { borders: boolean; firstRow?: { r: RunProps; shade?: string }; band1?: { shade?: string } };
}

export interface Theme {
  major: string;
  minor: string;
  colors: Record<string, string>;
}

const HIGHLIGHT: Record<string, string> = {
  yellow: 'FFFF00', green: '00FF00', cyan: '00FFFF', magenta: 'FF00FF', blue: '0000FF', red: 'FF0000', darkBlue: '000080',
  darkCyan: '008080', darkGreen: '008000', darkMagenta: '800080', darkRed: '800000', darkYellow: '808000', darkGray: '808080',
  lightGray: 'C0C0C0', black: '000000', white: 'FFFFFF',
};

export async function readTheme(pkg: DocxPackage): Promise<Theme> {
  const theme: Theme = { major: 'Calibri Light', minor: 'Calibri', colors: {} };
  const path = [...pkg.entries.keys()].find((p) => /^word\/theme\/theme\d*\.xml$/.test(p));
  const xml = path ? await pkg.readXml(path) : null;
  if (!xml) return theme;
  const walk = (el: XmlElement) => {
    for (const c of kids(el)) {
      const n = ln(c);
      if (n === 'majorfont' || n === 'minorfont') {
        const latin = child(c, 'latin');
        if (latin && at(latin, 'typeface')) theme[n === 'majorfont' ? 'major' : 'minor'] = at(latin, 'typeface')!;
      } else if (n === 'clrscheme') {
        for (const k of kids(c)) {
          const v = child(k, 'srgbclr') ? at(child(k, 'srgbclr'), 'val') : child(k, 'sysclr') ? at(child(k, 'sysclr'), 'lastClr') : undefined;
          if (v) theme.colors[ln(k)] = v.toUpperCase();
        }
      } else walk(c);
    }
  };
  walk(xml);
  return theme;
}

/** Theme colour names used by runs (w:themeColor) -> the theme part's names. */
const THEME_ALIAS: Record<string, string> = {
  text1: 'dk1', text2: 'dk2', background1: 'lt1', background2: 'lt2', dark1: 'dk1', dark2: 'dk2', light1: 'lt1', light2: 'lt2',
  accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4', accent5: 'accent5', accent6: 'accent6',
  hyperlink: 'hlink', followedHyperlink: 'folhlink',
};

export function themeColor(theme: Theme, name: string | undefined): string | undefined {
  if (!name) return undefined;
  const key = (THEME_ALIAS[name] ?? name).toLowerCase();
  return theme.colors[key];
}

/** Apply a colour transform (tint/shade/lumMod/lumOff) to a hex colour. */
export function adjustColor(hex: string, mods: { tint?: number; shade?: number; lumMod?: number; lumOff?: number }): string {
  let r = parseInt(hex.slice(0, 2), 16);
  let g = parseInt(hex.slice(2, 4), 16);
  let b = parseInt(hex.slice(4, 6), 16);
  if (mods.lumMod !== undefined || mods.lumOff !== undefined) {
    // HSL luminance modulation, as DrawingML defines it.
    const [h, s, l] = rgbToHsl(r, g, b);
    const nl = Math.max(0, Math.min(1, l * (mods.lumMod ?? 1) + (mods.lumOff ?? 0)));
    [r, g, b] = hslToRgb(h, s, nl);
  }
  if (mods.tint !== undefined) {
    r = r + (255 - r) * (1 - mods.tint);
    g = g + (255 - g) * (1 - mods.tint);
    b = b + (255 - b) * (1 - mods.tint);
  }
  if (mods.shade !== undefined) {
    r *= mods.shade;
    g *= mods.shade;
    b *= mods.shade;
  }
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h /= 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const hue = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue(p, q, h + 1 / 3) * 255, hue(p, q, h) * 255, hue(p, q, h - 1 / 3) * 255];
}

export function parseRPr(el: XmlElement | null, theme: Theme): RunProps {
  const r: RunProps = {};
  if (!el) return r;
  for (const c of kids(el)) {
    switch (ln(c)) {
      case 'b':
        r.b = onOff(c);
        break;
      case 'i':
        r.i = onOff(c);
        break;
      case 'u':
        r.u = at(c) !== 'none' && at(c) !== undefined ? true : at(c) === 'none' ? false : true;
        break;
      case 'strike':
      case 'dstrike':
        r.strike = onOff(c);
        break;
      case 'color': {
        const tc = themeColor(theme, at(c, 'themeColor'));
        let v = tc ?? at(c);
        if (v && v !== 'auto' && tc) {
          const tint = at(c, 'themeTint');
          const shade = at(c, 'themeShade');
          if (tint) v = adjustColor(v, { tint: parseInt(tint, 16) / 255 });
          if (shade) v = adjustColor(v, { shade: parseInt(shade, 16) / 255 });
        }
        if (v) r.color = v.toUpperCase();
        break;
      }
      case 'sz':
        if (at(c)) r.size = Number(at(c)) / 2;
        break;
      case 'highlight':
        if (at(c) && at(c) !== 'none') r.highlight = HIGHLIGHT[at(c)!] ?? undefined;
        break;
      case 'shd': {
        const f = at(c, 'fill');
        if (f && f !== 'auto' && f.toUpperCase() !== 'FFFFFF') r.shade = f.toUpperCase();
        break;
      }
      case 'vertalign': {
        const v = at(c);
        if (v === 'superscript' || v === 'subscript' || v === 'baseline') r.vert = v;
        break;
      }
      case 'smallcaps':
        r.smallCaps = onOff(c);
        break;
      case 'caps':
        r.caps = onOff(c);
        break;
      case 'vanish':
        r.hidden = onOff(c);
        break;
      case 'rstyle':
        r.rStyle = at(c);
        break;
      case 'rfonts': {
        const f = at(c, 'ascii') ?? at(c, 'hAnsi');
        const th = at(c, 'asciiTheme') ?? at(c, 'hAnsiTheme');
        if (f) r.font = f;
        else if (th) r.font = th.startsWith('major') ? theme.major : theme.minor;
        // A face of a family named as its own font ("LM Roman Caps 10", "LM Roman Slanted 9").
        if (r.font && /\b(Caps|SC|Small ?Caps)\b/.test(r.font) && r.smallCaps === undefined) r.smallCaps = true;
        if (r.font && /\b(Slanted|Oblique)\b/i.test(r.font) && !/Italic/i.test(r.font)) r.sl = true;
        if (r.font && /\b(Italic)\b/.test(r.font) && r.i === undefined) r.i = true;
        if (r.font && /\b(Bold|Bd|Demi)\b/.test(r.font) && r.b === undefined) r.b = true;
        break;
      }
      case 'position':
        if (at(c)) r.position = Number(at(c)) / 2;
        break;
      default:
        break;
    }
  }
  return r;
}

function border(el: XmlElement | null): { color: string; width: number } | undefined {
  if (!el || at(el) === 'nil' || at(el) === 'none') return undefined;
  const c = at(el, 'color');
  return { color: c && c !== 'auto' ? c.toUpperCase() : '000000', width: (Number(at(el, 'sz')) || 4) / 8 };
}

export function parsePPr(el: XmlElement | null): ParaProps {
  const p: ParaProps = {};
  if (!el) return p;
  for (const c of kids(el)) {
    switch (ln(c)) {
      case 'pstyle':
        p.pStyle = at(c);
        break;
      case 'jc': {
        const v = at(c);
        p.jc = v === 'center' ? 'center' : v === 'right' || v === 'end' ? 'right' : v === 'both' || v === 'distribute' ? 'both' : 'left';
        break;
      }
      case 'numpr': {
        const id = at(child(c, 'numid'));
        const lvl = at(child(c, 'ilvl'));
        if (id !== undefined) p.numId = id;
        if (lvl !== undefined) p.ilvl = Number(lvl);
        break;
      }
      case 'spacing': {
        const b = twips(at(c, 'before'));
        const a = twips(at(c, 'after'));
        if (b !== undefined) p.before = b;
        if (a !== undefined) p.after = a;
        const line = at(c, 'line');
        const rule = at(c, 'lineRule') as ParaProps['lineRule'];
        if (line) {
          p.lineRule = rule ?? 'auto';
          p.line = p.lineRule === 'auto' ? Number(line) / 240 : Number(line) / 20;
        }
        break;
      }
      case 'ind': {
        const l = twips(at(c, 'left') ?? at(c, 'start'));
        const r = twips(at(c, 'right') ?? at(c, 'end'));
        const f = twips(at(c, 'firstLine'));
        const h = twips(at(c, 'hanging'));
        if (l !== undefined) p.indLeft = l;
        if (r !== undefined) p.indRight = r;
        if (f !== undefined) p.indFirst = f;
        if (h !== undefined) p.indHanging = h;
        break;
      }
      case 'outlinelvl':
        p.outline = Number(at(c));
        break;
      case 'pagebreakbefore':
        p.pageBreakBefore = onOff(c);
        break;
      case 'keepnext':
        p.keepNext = onOff(c);
        break;
      case 'pbdr':
        p.borderBottom = border(child(c, 'bottom'));
        p.borderTop = border(child(c, 'top'));
        break;
      case 'shd': {
        const f = at(c, 'fill');
        if (f && f !== 'auto' && f.toUpperCase() !== 'FFFFFF') p.shade = f.toUpperCase();
        break;
      }
      default:
        break;
    }
  }
  return p;
}

const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export class Styles {
  byId = new Map<string, StyleDef>();
  defaults: { r: RunProps; p: ParaProps } = { r: {}, p: {} };
  normalId = 'Normal';
  constructor(readonly theme: Theme) {}

  static async read(pkg: DocxPackage, theme: Theme): Promise<Styles> {
    const s = new Styles(theme);
    const xml = await pkg.readXml('word/styles.xml');
    if (!xml) return s;
    const dd = child(xml, 'docdefaults');
    s.defaults.r = parseRPr(child(child(dd, 'rprdefault'), 'rpr'), theme);
    s.defaults.p = parsePPr(child(child(dd, 'pprdefault'), 'ppr'));
    for (const st of childrenNamed(xml, 'style')) {
      const id = at(st, 'styleId') ?? '';
      const def: StyleDef = {
        id,
        name: at(child(st, 'name')) ?? id,
        type: at(st, 'type') ?? 'paragraph',
        basedOn: at(child(st, 'basedon')),
        p: parsePPr(child(st, 'ppr')),
        r: parseRPr(child(st, 'rpr'), theme),
      };
      if (def.type === 'table') {
        const tblPr = child(st, 'tblpr');
        const bd = child(tblPr, 'tblborders');
        const borders = !!bd && kids(bd).some((b) => at(b) && at(b) !== 'nil' && at(b) !== 'none');
        def.tbl = { borders };
        for (const cond of childrenNamed(st, 'tblstylepr')) {
          const type = at(cond, 'type');
          const shade = at(child(child(cond, 'tcpr'), 'shd'), 'fill');
          const sh = shade && shade !== 'auto' ? shade.toUpperCase() : undefined;
          if (type === 'firstRow') def.tbl.firstRow = { r: parseRPr(child(cond, 'rpr'), theme), shade: sh };
          if (type === 'band1Horz') def.tbl.band1 = { shade: sh };
        }
      }
      if (at(st, 'default') === '1' && def.type === 'paragraph') s.normalId = id;
      s.byId.set(id, def);
    }
    return s;
  }

  /** The style chain from the root down to `id`. */
  chain(id: string | undefined): StyleDef[] {
    const out: StyleDef[] = [];
    const seen = new Set<string>();
    let cur = id ? this.byId.get(id) : undefined;
    while (cur && !seen.has(cur.id)) {
      out.unshift(cur);
      seen.add(cur.id);
      cur = cur.basedOn ? this.byId.get(cur.basedOn) : undefined;
    }
    return out;
  }

  /** Effective paragraph and run properties of a paragraph style. */
  paragraph(id: string | undefined): { p: ParaProps; r: RunProps; name: string } {
    const chain = this.chain(id ?? this.normalId);
    const fallback = chain.length ? chain : this.chain(this.normalId);
    let p: ParaProps = { ...this.defaults.p };
    let r: RunProps = { ...this.defaults.r };
    for (const s of fallback) {
      p = { ...p, ...clean(s.p) };
      r = { ...r, ...clean(s.r) };
    }
    return { p, r, name: fallback[fallback.length - 1]?.name ?? 'Normal' };
  }

  character(id: string | undefined): RunProps {
    let r: RunProps = {};
    for (const s of this.chain(id)) r = { ...r, ...clean(s.r) };
    return r;
  }

  table(id: string | undefined): StyleDef['tbl'] | undefined {
    for (const s of this.chain(id).reverse()) if (s.tbl) return s.tbl;
    return undefined;
  }

  /** Heading level 1-9 of a paragraph style (0 = not a heading). */
  headingLevel(id: string | undefined, direct?: ParaProps): number {
    if (direct?.outline !== undefined && direct.outline < 9) return direct.outline + 1;
    const chain = this.chain(id);
    const last = chain[chain.length - 1];
    if (!last) return 0;
    const m = /^heading\s*(\d)$/i.exec(last.name) ?? /^Heading(\d)$/.exec(last.id);
    if (m) return Number(m[1]);
    for (const s of chain.reverse()) if (s.p.outline !== undefined && s.p.outline < 9) return s.p.outline + 1;
    return 0;
  }

  nameOf(id: string | undefined): string {
    const c = this.chain(id);
    return c[c.length - 1]?.name ?? '';
  }
}

export const mergeRun = (...rs: (RunProps | undefined)[]): RunProps => rs.reduce<RunProps>((acc, r) => ({ ...acc, ...(r ? clean(r) : {}) }), {});
export const mergePara = (...ps: (ParaProps | undefined)[]): ParaProps => ps.reduce<ParaProps>((acc, p) => ({ ...acc, ...(p ? clean(p) : {}) }), {});

/* ============================================================ numbering */

export interface NumLevel {
  fmt: string;
  text: string;
  start: number;
  bulletFont?: string;
  indLeft?: number;
  hanging?: number;
}

export class Numbering {
  private abstract = new Map<string, Map<number, NumLevel>>();
  private nums = new Map<string, { abs: string; overrides: Map<number, number> }>();

  static async read(pkg: DocxPackage): Promise<Numbering> {
    const n = new Numbering();
    const xml = await pkg.readXml('word/numbering.xml');
    if (!xml) return n;
    for (const a of childrenNamed(xml, 'abstractnum')) {
      const levels = new Map<number, NumLevel>();
      for (const l of childrenNamed(a, 'lvl')) {
        const ilvl = Number(at(l, 'ilvl') ?? 0);
        const ppr = parsePPr(child(l, 'ppr'));
        levels.set(ilvl, {
          fmt: at(child(l, 'numfmt')) ?? 'decimal',
          text: at(child(l, 'lvltext')) ?? '',
          start: Number(at(child(l, 'start')) ?? 1),
          bulletFont: at(child(child(l, 'rpr'), 'rfonts'), 'ascii'),
          indLeft: ppr.indLeft,
          hanging: ppr.indHanging,
        });
      }
      n.abstract.set(at(a, 'abstractNumId') ?? '', levels);
    }
    for (const num of childrenNamed(xml, 'num')) {
      const overrides = new Map<number, number>();
      for (const o of childrenNamed(num, 'lvloverride')) {
        const so = at(child(o, 'startoverride'));
        if (so !== undefined) overrides.set(Number(at(o, 'ilvl') ?? 0), Number(so));
      }
      n.nums.set(at(num, 'numId') ?? '', { abs: at(child(num, 'abstractnumid')) ?? '', overrides });
    }
    return n;
  }

  level(numId: string, ilvl: number): NumLevel | null {
    const num = this.nums.get(numId);
    if (!num) return null;
    const l = this.abstract.get(num.abs)?.get(ilvl);
    if (!l) return null;
    const so = num.overrides.get(ilvl);
    return so !== undefined ? { ...l, start: so } : l;
  }

  /** Lists that share one abstract definition continue each other's numbering. */
  abstractOf(numId: string): string {
    return this.nums.get(numId)?.abs ?? numId;
  }
}

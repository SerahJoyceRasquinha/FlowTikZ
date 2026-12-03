/**
 * What the PDF converter reads off a page.
 *
 * Coordinates are PDF points with the origin at the top-left of the page and
 * y growing downwards (the page's own viewport at scale 1). A text run's `y`
 * is its baseline.
 */

export type FontFamily = 'cm' | 'lm' | 'times' | 'helvetica' | 'courier' | 'calibri' | 'cambria' | 'arial' | 'georgia' | 'garamond' | 'palatino' | 'other';

export interface FontInfo {
  /** Name as stored in the file, without the subset prefix ("CMBX10", "Calibri-Bold"). */
  name: string;
  bold: boolean;
  italic: boolean;
  mono: boolean;
  serif: boolean;
  /** Maths fonts: italic letters (CMMI), symbols (CMSY), big operators and delimiters (CMEX), or a Unicode maths font. */
  math: 'none' | 'letters' | 'symbols' | 'ext' | 'unicode';
  family: FontFamily;
  /** Small caps (CMCSC, "SC" fonts). */
  smallCaps: boolean;
}

export interface TextRun {
  str: string;
  x: number;
  /** Baseline. */
  y: number;
  w: number;
  /** Font size in points. */
  size: number;
  font: FontInfo;
  /** Hex RRGGBB when not black. */
  color?: string;
  /** Character codes when the font gives no Unicode (CMEX). */
  codes?: number[];
  /** A glyph with no Unicode text at all (a bullet drawn from a Type 3 font). */
  glyph?: boolean;
  /** Advance of each character as a fraction of `w` (from the font's widths). */
  adv?: number[];
  /** URL of a link that covers this run. */
  link?: string;
  /** Underlined / struck through (a rule drawn with the run). */
  underline?: boolean;
  strike?: boolean;
  /** Background colour behind the run (highlighter). */
  highlight?: string;
  /** Text that is not horizontal (rotated labels); kept out of the text flow. */
  rotated?: boolean;
  /** Index on the page, for stable ordering. */
  i: number;
}

export interface Graphic {
  kind: 'stroke' | 'fill' | 'image';
  x: number;
  y: number;
  w: number;
  h: number;
  lineWidth: number;
  /** Hex RRGGBB. */
  color: string;
  /** For paths: the path is a single straight segment. */
  straight?: boolean;
  /** Image pixel size (images only). */
  pxW?: number;
  pxH?: number;
}

export interface PageLink {
  x: number;
  y: number;
  w: number;
  h: number;
  url: string;
}

export interface PageData {
  index: number;
  width: number;
  height: number;
  runs: TextRun[];
  graphics: Graphic[];
  links: PageLink[];
  /** Exact colours the page uses for text (from the content stream). */
  textColors: string[];
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const right = (b: Box) => b.x + b.w;
export const bottom = (b: Box) => b.y + b.h;

export function union(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function intersects(a: Box, b: Box, pad = 0): boolean {
  return a.x - pad < b.x + b.w && b.x - pad < a.x + a.w && a.y - pad < b.y + b.h && b.y - pad < a.y + a.h;
}

export function inside(p: { x: number; y: number }, b: Box, pad = 0): boolean {
  return p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad;
}

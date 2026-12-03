import { classifyFont, charCodes } from './fonts';
import type { FontInfo, Graphic, PageData, PageLink, TextRun } from './types';
import { hex6 } from '../tex';

/**
 * Reads one PDF page through pdf.js: the text runs with their fonts, sizes
 * and positions, every painted path and image with its bounding box, and the
 * link annotations. Written against the small slice of the pdf.js API used
 * here, so the same code runs in the browser and under Node in the tests.
 */

/* Minimal pdf.js surface (types from pdfjs-dist are not imported, to keep the
   converter independent of which build - browser or legacy - is loaded). */
export interface PdfjsLike {
  OPS: Record<string, number>;
  Util: { transform(a: number[], b: number[]): number[] };
}
interface Viewport {
  width: number;
  height: number;
  transform: number[];
  convertToViewportPoint(x: number, y: number): number[];
  convertToViewportRectangle(r: number[]): number[];
}
export interface PdfPageLike {
  getViewport(o: { scale: number }): Viewport;
  getTextContent(o?: Record<string, unknown>): Promise<{ items: unknown[]; styles: Record<string, { fontFamily?: string }> }>;
  getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[] }>;
  getAnnotations(): Promise<unknown[]>;
  commonObjs: { get(id: string): unknown; has?(id: string): boolean };
}

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
  hasEOL?: boolean;
}

function colorOf(args: unknown): string {
  if (typeof args === 'string') return args.replace('#', '').toUpperCase();
  const a = args as ArrayLike<number> | null;
  if (a && typeof a === 'object' && a.length !== undefined && a.length >= 3) return hex6(a[0], a[1], a[2]);
  if (a && typeof a === 'object' && 0 in a) return hex6((a as Record<number, number>)[0], (a as Record<number, number>)[1], (a as Record<number, number>)[2]);
  return '000000';
}

export async function extractPage(pdfjs: PdfjsLike, page: PdfPageLike, index: number): Promise<PageData> {
  const vp = page.getViewport({ scale: 1 });
  // The operator list loads the fonts into commonObjs, which gives their names.
  const ops = await page.getOperatorList();
  const tc = await page.getTextContent({ disableNormalization: false });

  /* ------------------------------------------------------------- fonts */
  const fontCache = new Map<string, FontInfo>();
  const fontOf = (key: string): FontInfo => {
    let f = fontCache.get(key);
    if (f) return f;
    let name = key;
    try {
      const obj = page.commonObjs.get(key) as { name?: string; bold?: boolean; italic?: boolean; black?: boolean; isMonospace?: boolean } | null;
      if (obj?.name) name = obj.name;
      f = classifyFont(name);
      if (obj?.bold || obj?.black) f.bold = true;
      if (obj?.italic && f.math === 'none') f.italic = true;
      if (obj?.isMonospace) f.mono = true;
    } catch {
      f = classifyFont(name);
    }
    const fam = tc.styles[key]?.fontFamily;
    if (f.name === key && fam === 'monospace') f.mono = true;
    fontCache.set(key, f);
    return f;
  };

  /* -------------------------------------------------------------- text */
  const runs: TextRun[] = [];
  let i = 0;
  for (const raw of tc.items) {
    const it = raw as TextItem;
    if (typeof it.str !== 'string' || !it.transform) continue;
    if (!it.str && !(it.width > 0)) continue;
    const [a, b, c, d, e, f] = it.transform;
    const size = Math.hypot(c, d) || Math.abs(it.height) || 0;
    if (size <= 0.5) continue;
    const rotated = Math.abs(b) > 0.01 * Math.abs(a) || Math.abs(c) > 0.01 * Math.abs(d) || a < 0;
    const [x, y] = vp.convertToViewportPoint(e, f);
    const font = fontOf(it.fontName);
    // Glyphs with no text (control codes from Type 3 fonts, U+FFFD) are kept as shapes.
    const str = /^[\u0000-\u001f\u007f-\u009f\ufffd]+$/.test(it.str) ? '' : it.str.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
    const run: TextRun = { str, x, y, w: Math.abs(it.width), size, font, i: i++ };
    if (rotated) run.rotated = true;
    // The extension font's codes are control characters (\Bigg[ is 0x14): read them from the raw text.
    // Each code stands for itself (a private-use placeholder), spaces stay spaces.
    if (font.math === 'ext') {
      run.codes = charCodes(it.str);
      run.str = run.codes.map((c) => (c === 0x20 ? ' ' : c >= 0x80 && c < 0xe000 ? String.fromCharCode(c) : String.fromCharCode(0xe000 + (c & 0x1fff)))).join('');
    } else if (!str.trim() && it.width > 0) run.codes = charCodes(str);
    if (!run.str.length && it.width > 0) run.glyph = true;
    // Collapse pdf.js's explicit space items into gaps; keep real text.
    if (font.math !== 'ext' && !str.trim() && str.length && it.width > 0) {
      run.str = ' ';
      delete run.codes;
    }
    runs.push(run);
  }

  /* ---------------------------------------------------------- graphics */
  const OPS = pdfjs.OPS;
  const graphics: Graphic[] = [];
  const textColors = new Set<string>();
  let ctm = vp.transform.slice();
  const stack: { ctm: number[]; fill: string; stroke: string; lw: number }[] = [];
  let fill = '000000';
  let stroke = '000000';
  let lw = 1;
  const stream: { ch: string; color: string; adv: number }[] = [];
  let path: { minX: number; minY: number; maxX: number; maxY: number; segs: number; straight: boolean } | null = null;

  /*
   * Text state, followed for the maths extension font only. pdf.js's text
   * layer gives its glyphs (big delimiters, radicals, sums) as one item with
   * no width, or as control characters; here every glyph gets its original
   * code, its own position and its advance, exactly as the page draws it.
   */
  type Mat = [number, number, number, number, number, number];
  const mul = (m: Mat, n: number[]): Mat => [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
  let tm: Mat = [1, 0, 0, 1, 0, 0];
  let tlm: Mat = [1, 0, 0, 1, 0, 0];
  let tfKey = '';
  let tfSize = 0;
  let tcs = 0;
  let tw = 0;
  let th = 1;
  let tl = 0;
  let trise = 0;
  const extGlyphs: TextRun[] = [];
  const moveText = (x: number, y: number) => {
    tlm = mul([1, 0, 0, 1, x, y], tlm);
    tm = tlm.slice() as Mat;
  };
  const showGlyphs = (list: unknown[]) => {
    const font = tfKey ? fontOf(tfKey) : null;
    const ext = font?.math === 'ext';
    for (const gl of list) {
      if (typeof gl === 'number') {
        tm = mul([1, 0, 0, 1, (-gl / 1000) * tfSize * th, 0], tm);
        continue;
      }
      if (!gl || typeof gl !== 'object') continue;
      const g = gl as { width?: number; originalCharCode?: number; isSpace?: boolean };
      const adv = (((g.width ?? 0) / 1000) * tfSize + tcs + (g.isSpace ? tw : 0)) * th;
      if (ext && font && typeof g.originalCharCode === 'number') {
        const trm = mul(mul([tfSize * th, 0, 0, tfSize, 0, trise], tm), ctm);
        const end = mul(mul([tfSize * th, 0, 0, tfSize, 0, trise], mul([1, 0, 0, 1, adv, 0], tm)), ctm);
        const size = Math.hypot(trm[2], trm[3]);
        const code = g.originalCharCode;
        if (size > 0.5 && code !== 0x20)
          extGlyphs.push({ str: String.fromCharCode(0xe000 + (code & 0x1fff)), codes: [code], x: trm[4], y: trm[5], w: Math.abs(end[4] - trm[4]), size, font, i: 0 });
      }
      tm = mul([1, 0, 0, 1, adv, 0], tm);
    }
  };
  const tp = (x: number, y: number): [number, number] => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
  const addPt = (x: number, y: number) => {
    const [px, py] = tp(x, y);
    if (!path) path = { minX: px, minY: py, maxX: px, maxY: py, segs: 0, straight: true };
    path.minX = Math.min(path.minX, px);
    path.minY = Math.min(path.minY, py);
    path.maxX = Math.max(path.maxX, px);
    path.maxY = Math.max(path.maxY, py);
  };
  const scale = () => Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])) || 1;
  const paint = (kind: 'stroke' | 'fill') => {
    const p = path as { minX: number; minY: number; maxX: number; maxY: number; segs: number; straight: boolean } | null;
    if (!p) return;
    const lwPx = kind === 'stroke' ? Math.max(lw * scale(), 0.1) : 0;
    const half = lwPx / 2;
    const g: Graphic = {
      kind,
      x: p.minX - half,
      y: p.minY - half,
      w: p.maxX - p.minX + 2 * half,
      h: p.maxY - p.minY + 2 * half,
      lineWidth: lwPx,
      color: kind === 'stroke' ? stroke : fill,
      straight: p.straight && p.segs <= 1,
    };
    // Shapes outside the page (bleed, crop marks) and empty paths are ignored.
    if (g.w > 0 && g.h > 0 && g.x < vp.width && g.y < vp.height && g.x + g.w > 0 && g.y + g.h > 0) graphics.push(g);
  };

  const fn = ops.fnArray;
  const args = ops.argsArray;
  for (let k = 0; k < fn.length; k++) {
    const op = fn[k];
    const a = args[k] as unknown[];
    switch (op) {
      case OPS.beginText:
        tm = [1, 0, 0, 1, 0, 0];
        tlm = [1, 0, 0, 1, 0, 0];
        break;
      case OPS.setFont:
        tfKey = String(a?.[0] ?? '');
        tfSize = Number(a?.[1]) || 0;
        break;
      case OPS.setCharSpacing:
        tcs = Number(a?.[0]) || 0;
        break;
      case OPS.setWordSpacing:
        tw = Number(a?.[0]) || 0;
        break;
      case OPS.setHScale:
        th = (Number(a?.[0]) || 100) / 100;
        break;
      case OPS.setLeading:
        tl = Number(a?.[0]) || 0;
        break;
      case OPS.setTextRise:
        trise = Number(a?.[0]) || 0;
        break;
      case OPS.setTextMatrix: {
        const m = (Array.isArray(a?.[0]) ? a[0] : a) as number[];
        tm = [m[0], m[1], m[2], m[3], m[4], m[5]].map(Number) as Mat;
        tlm = tm.slice() as Mat;
        break;
      }
      case OPS.moveText:
        moveText(Number(a?.[0]) || 0, Number(a?.[1]) || 0);
        break;
      case OPS.setLeadingMoveText:
        tl = -(Number(a?.[1]) || 0);
        moveText(Number(a?.[0]) || 0, Number(a?.[1]) || 0);
        break;
      case OPS.nextLine:
        moveText(0, -tl);
        break;
      case OPS.save:
        stack.push({ ctm: ctm.slice(), fill, stroke, lw });
        break;
      case OPS.restore: {
        const s = stack.pop();
        if (s) ({ ctm, fill, stroke, lw } = s);
        break;
      }
      case OPS.transform:
        ctm = pdfjs.Util.transform(ctm, a as number[]);
        break;
      case OPS.paintFormXObjectBegin: {
        stack.push({ ctm: ctm.slice(), fill, stroke, lw });
        const m = a?.[0] as number[] | null;
        if (m && m.length === 6) ctm = pdfjs.Util.transform(ctm, m);
        break;
      }
      case OPS.paintFormXObjectEnd: {
        const s = stack.pop();
        if (s) ({ ctm, fill, stroke, lw } = s);
        break;
      }
      case OPS.setLineWidth:
        lw = Number(a?.[0]) || 0;
        break;
      case OPS.setFillRGBColor:
        fill = colorOf(a);
        break;
      case OPS.setStrokeRGBColor:
        stroke = colorOf(a);
        break;
      case OPS.setFillGray:
        fill = hex6(Number(a?.[0]) * 255, Number(a?.[0]) * 255, Number(a?.[0]) * 255);
        break;
      case OPS.setStrokeGray:
        stroke = hex6(Number(a?.[0]) * 255, Number(a?.[0]) * 255, Number(a?.[0]) * 255);
        break;
      case OPS.showText:
      case OPS.showSpacedText:
      case OPS.nextLineShowText:
      case OPS.nextLineSetSpacingShowText: {
        textColors.add(fill);
        if (op === OPS.nextLineShowText || op === OPS.nextLineSetSpacingShowText) moveText(0, -tl);
        const glyphs = (a?.[0] ?? []) as unknown[];
        try {
          showGlyphs(glyphs);
        } catch {
          /* positions of this string are left to the text layer */
        }
        for (const gl of glyphs) {
          if (!gl || typeof gl !== 'object') continue;
          const gg = gl as { unicode?: string; width?: number; isSpace?: boolean };
          const u = (gg.unicode ?? '').normalize('NFKC');
          if (!u || gg.isSpace || !u.trim()) continue;
          const chars = Array.from(u);
          for (const ch of chars) stream.push({ ch, color: fill, adv: (gg.width ?? 500) / chars.length });
        }
        break;
      }
      case OPS.constructPath: {
        const pops = (a?.[0] ?? []) as number[];
        const coords = (a?.[1] ?? []) as number[];
        let j = 0;
        for (const po of pops) {
          if (po === OPS.rectangle) {
            const [x, y, w, h] = [coords[j], coords[j + 1], coords[j + 2], coords[j + 3]];
            j += 4;
            addPt(x, y);
            addPt(x + w, y + h);
            addPt(x + w, y);
            addPt(x, y + h);
            path!.segs += 4;
            path!.straight = false;
          } else if (po === OPS.moveTo) {
            addPt(coords[j], coords[j + 1]);
            j += 2;
          } else if (po === OPS.lineTo) {
            addPt(coords[j], coords[j + 1]);
            j += 2;
            path!.segs++;
          } else if (po === OPS.curveTo) {
            addPt(coords[j], coords[j + 1]);
            addPt(coords[j + 2], coords[j + 3]);
            addPt(coords[j + 4], coords[j + 5]);
            j += 6;
            path!.segs++;
            path!.straight = false;
          } else if (po === OPS.curveTo2 || po === OPS.curveTo3) {
            addPt(coords[j], coords[j + 1]);
            addPt(coords[j + 2], coords[j + 3]);
            j += 4;
            path!.segs++;
            path!.straight = false;
          } else if (po === OPS.closePath) {
            const pp = path as { segs: number; straight: boolean } | null;
            if (pp) pp.straight = pp.segs <= 1 && pp.straight;
          }
        }
        break;
      }
      case OPS.stroke:
      case OPS.closeStroke:
        paint('stroke');
        path = null;
        break;
      case OPS.fill:
      case OPS.eoFill:
        paint('fill');
        path = null;
        break;
      case OPS.fillStroke:
      case OPS.eoFillStroke:
      case OPS.closeFillStroke:
      case OPS.closeEOFillStroke:
        paint('fill');
        paint('stroke');
        path = null;
        break;
      case OPS.endPath:
        path = null;
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintImageXObjectRepeat:
      case OPS.paintSolidColorImageMask: {
        const corners = [tp(0, 0), tp(1, 0), tp(0, 1), tp(1, 1)];
        const xs = corners.map((c) => c[0]);
        const ys = corners.map((c) => c[1]);
        const x = Math.min(...xs);
        const y = Math.min(...ys);
        const w = Math.max(...xs) - x;
        const h = Math.max(...ys) - y;
        const pxW = Number((a?.[1] as number) ?? (a?.[0] as { width?: number })?.width ?? 0) || undefined;
        const pxH = Number((a?.[2] as number) ?? (a?.[0] as { height?: number })?.height ?? 0) || undefined;
        if (w > 0.5 && h > 0.5) graphics.push({ kind: 'image', x, y, w, h, lineWidth: 0, color: fill, pxW, pxH });
        break;
      }
      case OPS.shadingFill: {
        // A gradient fills the current clip: approximate by nothing - the
        // shape that clipped it usually comes with a stroke or neighbours.
        break;
      }
      default:
        break;
    }
  }

  // Extension-font glyphs from the content stream replace the text layer's version of them.
  if (extGlyphs.length) {
    const kept = runs.filter((r) => r.font.math !== 'ext');
    let n = runs.length;
    for (const g of extGlyphs) g.i = n++;
    runs.length = 0;
    runs.push(...kept, ...extGlyphs);
  }

  /* ------------------------------------- exact colours and advances */
  const splitRuns: TextRun[] = [];
  let si = 0;
  for (const run of runs) {
    const chars = Array.from(run.str);
    if (!run.str.trim() || run.rotated) {
      splitRuns.push(run);
      continue;
    }
    const colors: (string | null)[] = [];
    const advs: number[] = [];
    for (const ch of chars) {
      if (!ch.trim()) {
        colors.push(null);
        advs.push(250);
        continue;
      }
      let found = -1;
      for (let look = si; look < Math.min(stream.length, si + 6); look++) {
        if (stream[look].ch === ch) {
          found = look;
          break;
        }
      }
      if (found >= 0) {
        colors.push(stream[found].color);
        advs.push(stream[found].adv || 500);
        si = found + 1;
      } else {
        colors.push(null);
        advs.push(500);
      }
    }
    const sum = advs.reduce((x, y) => x + y, 0) || 1;
    run.adv = advs.map((v) => v / sum);
    // Fill gaps (spaces) with the colour around them.
    for (let k = 0; k < colors.length; k++) if (colors[k] === null) colors[k] = colors[k - 1] ?? colors.find((c) => c !== null) ?? null;
    const distinct = new Set(colors.filter(Boolean));
    if (distinct.size <= 1) {
      const c = [...distinct][0];
      if (c) run.color = c;
      splitRuns.push(run);
      continue;
    }
    // Several colours in one run: cut it where the colour changes.
    let start = 0;
    let acc = 0;
    for (let k = 1; k <= chars.length; k++) {
      if (k === chars.length || colors[k] !== colors[start]) {
        const a0 = acc;
        const piece = run.adv.slice(start, k);
        const frac = piece.reduce((x, y) => x + y, 0);
        acc += frac;
        const pieceSum = frac || 1;
        splitRuns.push({
          ...run,
          str: chars.slice(start, k).join(''),
          x: run.x + run.w * a0,
          w: run.w * frac,
          color: colors[start] ?? undefined,
          adv: piece.map((v) => v / pieceSum),
          codes: run.codes?.slice(start, k),
          i: run.i + start / 1000,
        });
        start = k;
      }
    }
  }
  runs.length = 0;
  runs.push(...splitRuns);

  /* ------------------------------------------------------------- links */
  const links: PageLink[] = [];
  try {
    const annots = (await page.getAnnotations()) as { subtype?: string; url?: string; unsafeUrl?: string; rect?: number[] }[];
    for (const an of annots) {
      const url = an.url ?? an.unsafeUrl;
      if (an.subtype !== 'Link' || !url || !an.rect) continue;
      if (!/^(https?:|mailto:)/i.test(url)) continue;
      const [x1, y1, x2, y2] = vp.convertToViewportRectangle(an.rect);
      links.push({ x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1), url });
    }
  } catch {
    /* annotations are optional */
  }

  return { index, width: vp.width, height: vp.height, runs, graphics, links, textColors: [...textColors] };
}

/**
 * Sample each run's colour from a rendering of the page: the darkest pixels
 * under the glyphs, snapped to the exact colours the page sets for text.
 */
export function sampleColors(page: PageData, rgba: Uint8ClampedArray | Uint8Array, pxW: number, pxH: number, scale: number): void {
  const exact = page.textColors.map((h) => {
    const n = parseInt(h, 16);
    return { hex: h, r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  });
  for (const run of page.runs) {
    if (!run.str.trim() || run.rotated || run.color) continue;
    const x0 = Math.max(0, Math.floor(run.x * scale));
    const x1 = Math.min(pxW - 1, Math.ceil((run.x + run.w) * scale));
    const y0 = Math.max(0, Math.floor((run.y - run.size * 0.7) * scale));
    const y1 = Math.min(pxH - 1, Math.ceil((run.y + run.size * 0.15) * scale));
    if (x1 <= x0 || y1 <= y0) continue;
    const ink: { d: number; r: number; g: number; b: number }[] = [];
    const step = Math.max(1, Math.floor((x1 - x0) / 120));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x += step) {
        const o = (y * pxW + x) * 4;
        const r = rgba[o];
        const g = rgba[o + 1];
        const b = rgba[o + 2];
        const d = 255 - Math.min(r, g, b);
        if (d > 70) ink.push({ d, r, g, b });
      }
    }
    if (ink.length < 3) continue;
    ink.sort((p, q) => q.d - p.d);
    const top = ink.slice(0, Math.max(3, Math.ceil(ink.length * 0.3)));
    const r = top.reduce((s, p) => s + p.r, 0) / top.length;
    const g = top.reduce((s, p) => s + p.g, 0) / top.length;
    const b = top.reduce((s, p) => s + p.b, 0) / top.length;
    let best = hex6(r, g, b);
    let bestD = Infinity;
    for (const e of exact) {
      const dd = Math.hypot(e.r - r, e.g - g, e.b - b);
      if (dd < bestD) {
        bestD = dd;
        best = e.hex;
      }
    }
    if (bestD > 70) best = hex6(r, g, b);
    run.color = best;
  }
}

/** True when some text on the page has no colour from the content stream. */
export function needsColorSampling(page: PageData): boolean {
  return page.runs.some((r) => r.str.trim() && !r.rotated && !r.color);
}

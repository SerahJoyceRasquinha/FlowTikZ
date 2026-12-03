/**
 * Checks a rebuilt formula against the page it came from.
 *
 * The LaTeX is typeset with MathJax (whose TeX font is Computer Modern, the
 * font of almost every PDF made by LaTeX), drawn into a small canvas, and
 * compared pixel by pixel with the same formula cut out of a rendering of
 * the original page. Only a formula that looks the same is kept as LaTeX;
 * any other is placed as an exact picture of the original, so a converted
 * document never shows a garbled formula.
 *
 * Everything here is synchronous apart from loading MathJax, works the same
 * in the browser and in Node (both draw SVG path data with Path2D), and
 * never throws: a formula that cannot be checked is reported as such.
 */

export interface Ctx2D {
  fillStyle: string | CanvasGradient | CanvasPattern;
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  fill(path: Path2D): void;
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray | Uint8Array };
}

/** A canvas of the given size and the Path2D constructor that draws on it. */
export type CanvasMaker = (w: number, h: number) => { ctx: Ctx2D; Path2D: new (d?: string) => Path2D; dispose?: () => void };

/** A black-and-white picture: 1 where there is ink. */
export interface Mask {
  w: number;
  h: number;
  bits: Uint8Array;
}

export type Typeset = (tex: string, display: boolean) => { viewBox: [number, number, number, number]; inner: string };

/* ------------------------------------------------------------- SVG drawing */

interface El {
  tag: string;
  attrs: Record<string, string>;
  kids: El[];
}

/** MathJax's SVG is plain, well-formed markup: a tiny tag reader is enough. */
function parseSvg(src: string): El {
  const root: El = { tag: 'root', attrs: {}, kids: [] };
  const stack = [root];
  const re = /<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const [, close, tag, rest, selfClose] = m;
    if (close) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of rest.matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
    const el: El = { tag, attrs, kids: [] };
    stack[stack.length - 1].kids.push(el);
    if (!selfClose) stack.push(el);
  }
  return root;
}

function applyTransform(ctx: Ctx2D, t: string | undefined) {
  if (!t) return;
  for (const m of t.matchAll(/(translate|scale|matrix)\(([^)]*)\)/g)) {
    const n = m[2].split(/[\s,]+/).filter(Boolean).map(Number);
    if (m[1] === 'translate') ctx.transform(1, 0, 0, 1, n[0] || 0, n[1] || 0);
    else if (m[1] === 'scale') ctx.transform(n[0] ?? 1, 0, 0, n[1] ?? n[0] ?? 1, 0, 0);
    else if (n.length === 6) ctx.transform(n[0], n[1], n[2], n[3], n[4], n[5]);
  }
}

function drawEl(ctx: Ctx2D, P: new (d?: string) => Path2D, el: El) {
  ctx.save();
  if (el.tag === 'svg') {
    // A nested viewport (stretched delimiters): place, scale and clip.
    const x = Number(el.attrs.x) || 0;
    const y = Number(el.attrs.y) || 0;
    const w = Number(el.attrs.width) || 0;
    const h = Number(el.attrs.height) || 0;
    const vb = (el.attrs.viewBox ?? `0 0 ${w} ${h}`).split(/[\s,]+/).map(Number);
    ctx.transform(1, 0, 0, 1, x, y);
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    const sx = vb[2] ? w / vb[2] : 1;
    const sy = vb[3] ? h / vb[3] : 1;
    ctx.transform(sx, 0, 0, sy, -vb[0] * sx, -vb[1] * sy);
  }
  applyTransform(ctx, el.attrs.transform);
  if (el.tag === 'path' && el.attrs.d) ctx.fill(new P(el.attrs.d));
  else if (el.tag === 'rect') ctx.fillRect(Number(el.attrs.x) || 0, Number(el.attrs.y) || 0, Number(el.attrs.width) || 0, Number(el.attrs.height) || 0);
  for (const k of el.kids) drawEl(ctx, P, k);
  ctx.restore();
}

/** Draw MathJax output so that 1 em is `emPx` pixels; returns its ink. */
export function drawFormula(make: CanvasMaker, render: { viewBox: [number, number, number, number]; inner: string }, emPx: number): Mask | null {
  const [vx, vy, vw, vh] = render.viewBox;
  const s = emPx / 1000;
  const pad = 2;
  const w = Math.ceil(vw * s) + pad * 2;
  const h = Math.ceil(vh * s) + pad * 2;
  if (!(w > 2 && h > 2) || w * h > 6_000_000) return null;
  const { ctx, Path2D, dispose } = make(w, h);
  try {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#000000';
    ctx.setTransform(s, 0, 0, s, (pad - vx * s), (pad - vy * s));
    drawEl(ctx, Path2D, parseSvg(render.inner));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    return maskOf(data, w, h);
  } finally {
    dispose?.();
  }
}

/* ------------------------------------------------------------------ masks */

/** Ink where a pixel is clearly darker than paper (any colour counts). */
export function maskOf(data: Uint8ClampedArray | Uint8Array, w: number, h: number, x0 = 0, y0 = 0, cw = w, ch = h): Mask {
  const bits = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const k = ((y0 + y) * w + (x0 + x)) * 4;
      const lum = 0.299 * data[k] + 0.587 * data[k + 1] + 0.114 * data[k + 2];
      if (lum < 150) bits[y * cw + x] = 1;
    }
  }
  return { w: cw, h: ch, bits };
}

export function inkBox(m: Mask): { x: number; y: number; w: number; h: number } | null {
  let x1 = m.w;
  let y1 = m.h;
  let x2 = -1;
  let y2 = -1;
  for (let y = 0; y < m.h; y++) {
    for (let x = 0; x < m.w; x++) {
      if (!m.bits[y * m.w + x]) continue;
      if (x < x1) x1 = x;
      if (x > x2) x2 = x;
      if (y < y1) y1 = y;
      if (y > y2) y2 = y;
    }
  }
  return x2 < 0 ? null : { x: x1, y: y1, w: x2 - x1 + 1, h: y2 - y1 + 1 };
}

/** The ink inside a box, resampled to a given size (nearest neighbour). */
function dilate(m: Mask, r: number): Mask {
  const bits = new Uint8Array(m.w * m.h);
  for (let y = 0; y < m.h; y++) {
    for (let x = 0; x < m.w; x++) {
      if (!m.bits[y * m.w + x]) continue;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= m.h) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx >= 0 && xx < m.w) bits[yy * m.w + xx] = 1;
        }
      }
    }
  }
  return { w: m.w, h: m.h, bits };
}

export interface Match {
  /** 0..1: the worst-matched piece of ink, in either picture. */
  score: number;
  /** Width and height of the rebuilt formula over the original's. */
  wRatio: number;
  hRatio: number;
  ok: boolean;
}

/** Thresholds, calibrated on formulas known to be right and known to be wrong (see the tests). */
export const MATCH = { piece: 0.73, ratioLo: 0.86, ratioHi: 1.16 };

/** Connected pieces of ink (8-neighbours), as lists of pixel indices. */
function pieces(m: Mask, minPx: number): number[][] {
  const seen = new Uint8Array(m.w * m.h);
  const out: number[][] = [];
  const stack: number[] = [];
  for (let start = 0; start < m.bits.length; start++) {
    if (!m.bits[start] || seen[start]) continue;
    const comp: number[] = [];
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const k = stack.pop()!;
      comp.push(k);
      const x = k % m.w;
      const y = (k - x) / m.w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= m.h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= m.w) continue;
          const n = yy * m.w + xx;
          if (m.bits[n] && !seen[n]) {
            seen[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    if (comp.length >= minPx) out.push(comp);
  }
  return out;
}

interface Fit {
  /** Share of the piece's pixels on the other picture's ink at the best shift. */
  c: number;
  dx: number;
  dy: number;
  /** Centre of the piece. */
  x: number;
  y: number;
}

/** Where a piece of ink best lands on the other picture, within a window of shifts. */
function fit(comp: number[], w: number, other: Mask, reachX: number, reachY: number, cx0 = 0, cy0 = 0): Fit {
  const n = comp.length;
  const xs = new Int32Array(n);
  const ys = new Int32Array(n);
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    xs[i] = comp[i] % w;
    ys[i] = (comp[i] - xs[i]) / w;
    sx += xs[i];
    sy += ys[i];
  }
  const at = (dx: number, dy: number) => {
    let hit = 0;
    for (let i = 0; i < n; i++) {
      const x = xs[i] + dx;
      const y = ys[i] + dy;
      if (x >= 0 && y >= 0 && x < other.w && y < other.h && other.bits[y * other.w + x]) hit++;
    }
    return hit / n;
  };
  let best = { c: -1, dx: 0, dy: 0 };
  const better = (c: number, dx: number, dy: number) => c > best.c + 0.01 || (c > best.c - 0.01 && Math.abs(dx) + Math.abs(dy) < Math.abs(best.dx) + Math.abs(best.dy));
  // Coarse, then fine around the best.
  const step = Math.max(reachX, reachY) > 10 ? 2 : 1;
  for (let dy = cy0 - reachY; dy <= cy0 + reachY; dy += step) {
    for (let dx = cx0 - reachX; dx <= cx0 + reachX; dx += step) {
      const c = at(dx, dy);
      if (better(c, dx, dy)) best = { c, dx, dy };
    }
  }
  if (step > 1) {
    const c0 = best;
    for (let dy = c0.dy - step; dy <= c0.dy + step; dy++) {
      for (let dx = c0.dx - step; dx <= c0.dx + step; dx++) {
        if (Math.abs(dx - cx0) > reachX || Math.abs(dy - cy0) > reachY) continue;
        const c = at(dx, dy);
        if (better(c, dx, dy)) best = { c, dx, dy };
      }
    }
  }
  return { c: Math.max(0, best.c), dx: best.dx, dy: best.dy, x: sx / n, y: sy / n };
}

/** A mask's ink box copied to the centre of a W x H canvas. */
function place(m: Mask, b: { x: number; y: number; w: number; h: number }, W: number, H: number): Mask {
  const bits = new Uint8Array(W * H);
  const ox = Math.floor((W - b.w) / 2);
  const oy = Math.floor((H - b.h) / 2);
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) if (m.bits[(b.y + y) * m.w + b.x + x]) bits[(oy + y) * W + ox + x] = 1;
  return { w: W, h: H, bits };
}

function median(v: number[]): number {
  const s = [...v].sort((p, q) => p - q);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

/**
 * Compare two inks. The sizes must agree first (a missing or extra part
 * changes them). Then, at the original's size, every separate piece of ink
 * in either picture (a letter, a bar, a limit, a script) must find the other
 * picture's ink in the same place, give or take a small shift for the
 * spacing differences between Latin Modern and MathJax's Computer Modern.
 * A lost script, a moved limit, swapped fraction parts or a different
 * symbol leaves a piece unmatched.
 */
export function compareInk(orig: Mask, cand: Mask, emPx = 40): Match {
  const a = inkBox(orig);
  const b = inkBox(cand);
  if (!a || !b) return { score: 0, wRatio: 0, hRatio: 0, ok: false };
  const wRatio = b.w / a.w;
  const hRatio = b.h / a.h;
  // Thin things (a bar, a dot) are judged by pixels, not by ratio.
  const off = (r: number, x: number, y: number) => (Math.min(x, y) < emPx * 0.3 ? Math.abs(x - y) > Math.max(3, emPx * 0.06) : r < MATCH.ratioLo || r > MATCH.ratioHi);
  if (off(wRatio, a.w, b.w) || off(hRatio, a.h, b.h)) return { score: 0, wRatio, hRatio, ok: false };
  // Both are drawn at the same size: no stretching (it would change the
  // glyphs' shapes), just one canvas with the two centred on each other.
  const W = Math.max(a.w, b.w) + 2;
  const H = Math.max(a.h, b.h) + 2;
  const A = place(orig, a, W, H);
  const B = place(cand, b, W, H);
  const Ad = dilate(A, 1);
  const Bd = dilate(B, 1);
  // Spacing between Latin Modern and MathJax's Computer Modern drifts along a
  // long formula, so each piece may move - but only as far as its neighbours
  // do: a script, limit or symbol that lands somewhere its neighbours do not
  // is in the wrong place.
  const reachX = Math.max(3, Math.round(emPx * 0.6 + Math.abs(a.w - b.w) / 2));
  const reachY = Math.max(2, Math.round(emPx * 0.25 + Math.abs(a.h - b.h) / 2));
  const tolX = Math.max(2, emPx * 0.22);
  const tolY = Math.max(1.5, emPx * 0.09);
  const minPx = Math.max(3, Math.round(emPx * emPx * 0.0015));
  let worst = 1;
  for (const [P, O] of [[A, Bd], [B, Ad]] as const) {
    if (worst < MATCH.piece) break;
    const comps = pieces(P, minPx);
    const fits = comps.map((comp) => fit(comp, P.w, O, reachX, reachY));
    fits.forEach((f, i) => {
      const near = fits
        .filter((_, j) => j !== i)
        .sort((p, q) => Math.hypot(p.x - f.x, p.y - f.y) - Math.hypot(q.x - f.x, q.y - f.y))
        .slice(0, 4);
      const mdx = near.length ? median(near.map((g) => g.dx)) : 0;
      const mdy = near.length ? median(near.map((g) => g.dy)) : 0;
      // How well it matches where its neighbours put it.
      // Bars (fraction bars, overlines, minus signs) are placed by their own rules in each typesetter: their best place counts.
      const xs = comps[i].map((k) => k % P.w);
      const ys = comps[i].map((k) => Math.floor(k / P.w));
      const bw = Math.max(...xs) - Math.min(...xs) + 1;
      const bh = Math.max(...ys) - Math.min(...ys) + 1;
      const bar = bw > bh * 4;
      const sc = near.length ? fit(comps[i], P.w, O, Math.round(bar ? tolX * 2 : tolX), Math.round(bar ? tolY * 2 : tolY), Math.round(mdx), Math.round(mdy)).c : f.c;
      worst = Math.min(worst, sc);
    });
  }
  return { score: worst, wRatio, hRatio, ok: worst >= MATCH.piece };
}

/* ----------------------------------------------------------------- checking */

export interface FormulaCheck {
  tex: string;
  display: boolean;
  /** The original's ink, cut from the page rendering. */
  orig: Mask;
  /** Font size of the formula in pixels of that rendering. */
  emPx: number;
}

/**
 * Check one formula. null means it could not be checked (MathJax refused
 * the LaTeX, or nothing was drawn): the caller treats that as a mismatch.
 */
export function checkFormula(typeset: Typeset, make: CanvasMaker, f: FormulaCheck): Match | null {
  try {
    const r = typeset(f.tex, f.display);
    // MathJax's em is the formula's font size; LaTeX sets display maths at the text size.
    const cand = drawFormula(make, r, f.emPx);
    if (!cand) return null;
    return compareInk(f.orig, cand, f.emPx);
  } catch {
    return null;
  }
}

/**
 * Only the ink that touches `core` (the formula's own glyph boxes, in mask
 * pixels): a letter of the next word or a descender of the line above,
 * caught in the margin around a formula, is left out.
 */
export function keepNear(m: Mask, core: { x: number; y: number; w: number; h: number }): Mask {
  const bits = new Uint8Array(m.w * m.h);
  for (const comp of pieces(m, 1)) {
    let touches = false;
    for (const k of comp) {
      const x = k % m.w;
      const y = (k - x) / m.w;
      if (x >= core.x && x < core.x + core.w && y >= core.y && y < core.y + core.h) {
        touches = true;
        break;
      }
    }
    if (touches) for (const k of comp) bits[k] = 1;
  }
  return { w: m.w, h: m.h, bits };
}

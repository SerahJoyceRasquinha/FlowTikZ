import type { NormalizedSeg, Node, Point } from './types';
import type { Seg } from './path';
import { makeNode } from './defaults';

/**
 * Freehand strokes as vectors.
 *
 * The pointer gives a dense, jittery polyline. It is smoothed lightly, split
 * at real corners, and each piece is fitted with as few cubic Bezier curves
 * as keep within a tolerance of what was drawn (Schneider's algorithm). The
 * result is a handful of `C` segments: the canvas draws them with SVG `C`,
 * TikZ with `.. controls .. and ..`, so the compiled stroke is the very same
 * curve as the one on screen - not a picture of it.
 */

export type InkTool = 'pen' | 'highlighter';

export interface InkStyle {
  color: string;
  /** Stroke width in diagram units. */
  width: number;
  opacity: number;
  /** 0 = follow the hand exactly, 1 = light smoothing, 2 = strong smoothing. */
  smoothing: 0 | 1 | 2;
}

export const DEFAULT_INK: Record<InkTool, InkStyle> = {
  pen: { color: '#1f2933', width: 2.5, opacity: 1, smoothing: 1 },
  highlighter: { color: '#facc15', width: 16, opacity: 0.4, smoothing: 2 },
};

export const INK_COLORS = ['#1f2933', '#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#facc15', '#ec4899', '#ffffff'];

type V = Point;
const sub = (a: V, b: V): V => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: V, b: V): V => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: V, k: number): V => ({ x: a.x * k, y: a.y * k });
const dot = (a: V, b: V) => a.x * b.x + a.y * b.y;
const len = (a: V) => Math.hypot(a.x, a.y);
const dist = (a: V, b: V) => Math.hypot(a.x - b.x, a.y - b.y);
const norm = (a: V): V => {
  const l = len(a);
  return l > 1e-9 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
};

/** Drop points closer than `min` to the previous one (the last point always stays). */
export function dedupe(pts: V[], min: number): V[] {
  const out: V[] = [];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (!out.length || dist(out[out.length - 1], p) >= min) out.push({ x: p.x, y: p.y });
  }
  const last = pts[pts.length - 1];
  if (last && out.length && dist(out[out.length - 1], last) > 1e-6) out.push({ x: last.x, y: last.y });
  return out;
}

/** Moving-average smoothing with fixed ends. */
export function smooth(pts: V[], radius: number): V[] {
  if (radius <= 0 || pts.length < 3) return pts.slice();
  return pts.map((p, i) => {
    if (i === 0 || i === pts.length - 1) return p;
    const r = Math.min(radius, i, pts.length - 1 - i);
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (let k = -r; k <= r; k++) {
      const w = r + 1 - Math.abs(k);
      sx += pts[i + k].x * w;
      sy += pts[i + k].y * w;
      n += w;
    }
    return { x: sx / n, y: sy / n };
  });
}

/** Indices where the stroke turns sharply (kept as corners, not rounded off). */
export function corners(pts: V[], span: number, angleDeg = 65): number[] {
  const out = [0];
  const cos = Math.cos((angleDeg * Math.PI) / 180);
  let last = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    // Look a fixed distance back and ahead, not one jittery point.
    let a = i;
    while (a > 0 && dist(pts[a], pts[i]) < span) a--;
    let b = i;
    while (b < pts.length - 1 && dist(pts[b], pts[i]) < span) b++;
    if (a === i || b === i) continue;
    const u = norm(sub(pts[i], pts[a]));
    const v = norm(sub(pts[b], pts[i]));
    if (dot(u, v) < cos && i - last > 2) {
      // Take the sharpest point of the turn.
      let best = i;
      let bestDot = dot(u, v);
      for (let j = i + 1; j < Math.min(b, pts.length - 1); j++) {
        let a2 = j;
        while (a2 > 0 && dist(pts[a2], pts[j]) < span) a2--;
        let b2 = j;
        while (b2 < pts.length - 1 && dist(pts[b2], pts[j]) < span) b2++;
        const d2 = dot(norm(sub(pts[j], pts[a2])), norm(sub(pts[b2], pts[j])));
        if (d2 < bestDot) {
          bestDot = d2;
          best = j;
        }
      }
      out.push(best);
      last = best;
      i = best + 1;
    }
  }
  out.push(pts.length - 1);
  return [...new Set(out)].sort((p, q) => p - q);
}

/* ------------------------------------------------- Schneider curve fitting */

type Bez = [V, V, V, V];

function bezierAt(b: Bez, t: number): V {
  const mt = 1 - t;
  return add(add(mul(b[0], mt * mt * mt), mul(b[1], 3 * mt * mt * t)), add(mul(b[2], 3 * mt * t * t), mul(b[3], t * t * t)));
}

function chordParams(pts: V[]): number[] {
  const u = [0];
  for (let i = 1; i < pts.length; i++) u.push(u[i - 1] + dist(pts[i], pts[i - 1]));
  const total = u[u.length - 1] || 1;
  return u.map((x) => x / total);
}

function generate(pts: V[], u: number[], t1: V, t2: V): Bez {
  const first = pts[0];
  const last = pts[pts.length - 1];
  const C = [
    [0, 0],
    [0, 0],
  ];
  const X = [0, 0];
  for (let i = 0; i < pts.length; i++) {
    const t = u[i];
    const mt = 1 - t;
    const a1 = mul(t1, 3 * mt * mt * t);
    const a2 = mul(t2, 3 * mt * t * t);
    C[0][0] += dot(a1, a1);
    C[0][1] += dot(a1, a2);
    C[1][1] += dot(a2, a2);
    const tmp = sub(pts[i], add(mul(first, mt * mt * mt + 3 * mt * mt * t), mul(last, 3 * mt * t * t + t * t * t)));
    X[0] += dot(a1, tmp);
    X[1] += dot(a2, tmp);
  }
  C[1][0] = C[0][1];
  const det = C[0][0] * C[1][1] - C[1][0] * C[0][1];
  let alpha1 = det ? (X[0] * C[1][1] - X[1] * C[0][1]) / det : 0;
  let alpha2 = det ? (C[0][0] * X[1] - C[1][0] * X[0]) / det : 0;
  const seg = dist(first, last);
  const eps = 1e-6 * seg;
  if (alpha1 < eps || alpha2 < eps) {
    alpha1 = seg / 3;
    alpha2 = seg / 3;
  }
  return [first, add(first, mul(t1, alpha1)), add(last, mul(t2, alpha2)), last];
}

function maxError(pts: V[], b: Bez, u: number[]): { err: number; at: number } {
  let err = 0;
  let at = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i++) {
    const d = dist(bezierAt(b, u[i]), pts[i]);
    if (d > err) {
      err = d;
      at = i;
    }
  }
  return { err, at };
}

function newton(b: Bez, p: V, t: number): number {
  const d = sub(bezierAt(b, t), p);
  const q1: Bez = [mul(sub(b[1], b[0]), 3), mul(sub(b[2], b[1]), 3), mul(sub(b[3], b[2]), 3), { x: 0, y: 0 }];
  const q1t = add(add(mul(q1[0], (1 - t) * (1 - t)), mul(q1[1], 2 * (1 - t) * t)), mul(q1[2], t * t));
  const q2t = add(mul(mul(sub(q1[1], q1[0]), 2), 1 - t), mul(mul(sub(q1[2], q1[1]), 2), t));
  const num = dot(d, q1t);
  const den = dot(q1t, q1t) + dot(d, q2t);
  if (Math.abs(den) < 1e-12) return t;
  return Math.min(1, Math.max(0, t - num / den));
}

function fitCubic(pts: V[], t1: V, t2: V, error: number, out: Bez[], depth = 0): void {
  if (pts.length === 2) {
    const d = dist(pts[0], pts[1]) / 3;
    out.push([pts[0], add(pts[0], mul(t1, d)), add(pts[1], mul(t2, d)), pts[1]]);
    return;
  }
  let u = chordParams(pts);
  let bez = generate(pts, u, t1, t2);
  let { err, at } = maxError(pts, bez, u);
  if (err < error) {
    out.push(bez);
    return;
  }
  if (err < error * 4) {
    for (let it = 0; it < 20; it++) {
      u = u.map((t, i) => newton(bez, pts[i], t));
      bez = generate(pts, u, t1, t2);
      ({ err, at } = maxError(pts, bez, u));
      if (err < error) {
        out.push(bez);
        return;
      }
    }
  }
  if (depth > 40 || pts.length < 3) {
    out.push(bez);
    return;
  }
  const split = Math.max(1, Math.min(pts.length - 2, at));
  const centre = norm(sub(pts[split - 1], pts[split + 1]));
  fitCubic(pts.slice(0, split + 1), t1, centre, error, out, depth + 1);
  fitCubic(pts.slice(split), mul(centre, -1), t2, error, out, depth + 1);
}

/** Tangent at one end, averaged over a short distance so jitter does not tilt it. */
function endTangent(pts: V[], fromStart: boolean, span: number): V {
  const n = pts.length;
  const p0 = fromStart ? pts[0] : pts[n - 1];
  let q = p0;
  for (let k = 1; k < n; k++) {
    q = fromStart ? pts[k] : pts[n - 1 - k];
    if (dist(q, p0) >= span) break;
  }
  return norm(sub(q, p0));
}

export interface FitOptions {
  /** Largest allowed distance between the drawn line and the curve (diagram units). */
  tolerance: number;
  smoothing: 0 | 1 | 2;
  /** Pointer samples closer than this are merged (diagram units). */
  minStep?: number;
}

/** A stroke as path segments in diagram coordinates: M then C... */
export function fitStroke(raw: V[], opts: FitOptions): Seg[] {
  const step = opts.minStep ?? opts.tolerance * 0.4;
  let pts = dedupe(raw, step);
  if (pts.length === 0) return [];
  if (pts.length === 1) {
    // A dot: a zero-length line with round caps draws a disc of the pen width.
    const p = pts[0];
    return [
      { c: 'M', p },
      { c: 'L', p: { x: p.x + 0.01, y: p.y } },
    ];
  }
  pts = smooth(pts, [0, 2, 4][opts.smoothing]);
  if (pts.length === 2) return [{ c: 'M', p: pts[0] }, { c: 'L', p: pts[1] }];
  const span = Math.max(opts.tolerance * 3, 4);
  const cuts = corners(pts, span);
  const out: Seg[] = [{ c: 'M', p: pts[0] }];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const piece = pts.slice(cuts[k], cuts[k + 1] + 1);
    if (piece.length < 2) continue;
    // A nearly straight piece is a straight line.
    const a = piece[0];
    const b = piece[piece.length - 1];
    const chord = dist(a, b);
    const dev = Math.max(...piece.map((p) => (chord > 1e-6 ? Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / chord : dist(p, a))));
    if (dev <= opts.tolerance * 0.6) {
      out.push({ c: 'L', p: b });
      continue;
    }
    const beziers: Bez[] = [];
    fitCubic(piece, endTangent(piece, true, span), endTangent(piece, false, span), opts.tolerance, beziers);
    for (const z of beziers) out.push({ c: 'C', c1: z[1], c2: z[2], p: z[3] });
  }
  return out;
}

/** A straight stroke (Shift held). */
export function straightStroke(a: V, b: V): Seg[] {
  return [{ c: 'M', p: a }, { c: 'L', p: b }];
}

/* ---------------------------------------------------------- ink nodes */

/** Bounding box of a path, control points included (they bound the curve). */
export function segBounds(segs: Seg[]): { x: number; y: number; w: number; h: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const take = (p: V) => {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  };
  for (const s of segs) {
    if (s.c === 'Z') continue;
    take(s.p);
    if (s.c === 'C') {
      take(s.c1);
      take(s.c2);
    }
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * An ink node: the box is the stroke's extent padded by half the pen, and
 * the path is stored relative to that box (fractions), so moving and
 * resizing work like any shape while the pen width stays as drawn.
 */
export function makeInkNode(segs: Seg[], style: InkStyle, id: string): Node | null {
  if (segs.length < 2) return null;
  const b = segBounds(segs);
  const pad = style.width / 2;
  const box = { x: b.x - pad, y: b.y - pad, w: Math.max(b.w + 2 * pad, 1), h: Math.max(b.h + 2 * pad, 1) };
  const nx = (p: V): V => ({ x: (p.x - box.x) / box.w, y: (p.y - box.y) / box.h });
  const path: NormalizedSeg[] = segs.map((s) => {
    if (s.c === 'M' || s.c === 'L') return { c: s.c, p: nx(s.p) };
    if (s.c === 'C') return { c: 'C', c1: nx(s.c1), c2: nx(s.c2), p: nx(s.p) };
    return { c: 'Z' };
  });
  const node = makeNode('ink', box.x, box.y, { id, w: box.w, h: box.h, path, text: '' });
  node.style = {
    ...node.style,
    fill: '#ffffff',
    fillOpacity: 0,
    stroke: style.color,
    strokeWidth: style.width,
    strokeOpacity: style.opacity,
    strokeStyle: 'solid',
    shadow: false,
    shading: 'none',
    cornerRadius: 0,
  };
  return node;
}

/** Distance from a point to a polyline. */
export function distanceToPolyline(p: V, poly: V[]): number {
  let best = Infinity;
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1];
    const b = poly[i];
    const ab = sub(b, a);
    const l2 = dot(ab, ab);
    const t = l2 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
    best = Math.min(best, dist(p, add(a, mul(ab, t))));
  }
  if (poly.length === 1) best = dist(p, poly[0]);
  return best;
}

/** A path flattened to points (curves sampled), for hit testing. */
export function flattenSegs(segs: Seg[], steps = 12): V[] {
  const out: V[] = [];
  let cur: V | null = null;
  for (const s of segs) {
    if (s.c === 'M') {
      cur = s.p;
      out.push(s.p);
    } else if (s.c === 'L') {
      out.push(s.p);
      cur = s.p;
    } else if (s.c === 'C' && cur) {
      const b: Bez = [cur, s.c1, s.c2, s.p];
      for (let k = 1; k <= steps; k++) out.push(bezierAt(b, k / steps));
      cur = s.p;
    }
  }
  return out;
}

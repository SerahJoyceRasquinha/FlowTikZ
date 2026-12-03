// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import App from '../App';
import { useEditor } from '../state/store';
import { emptyDiagram } from '../model/defaults';
import { resetIdCounters } from '../model/ids';
import { corners, fitStroke, flattenSegs, makeInkNode, distanceToPolyline, segBounds, DEFAULT_INK } from '../model/ink';
import { nodeOutline } from '../model/shapes';
import { nodeHitTest } from '../model/hittest';
import { generateLatex, generateStandalone } from '../latex/generator';
import { lintLatex } from './latexLint';
import { serialize, deserialize } from '../persistence/schema';
import type { Seg } from '../model/path';

/**
 * Freehand drawing: strokes become a few cubic Bezier curves that follow the
 * hand within tolerance, keep their corners, survive save and load, and are
 * written to TikZ as exactly the curves the canvas draws.
 */

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const circle = (cx: number, cy: number, r: number, n = 240) => Array.from({ length: n + 1 }, (_, i) => ({ x: cx + r * Math.cos((i / n) * Math.PI * 2), y: cy + r * Math.sin((i / n) * Math.PI * 2) }));
const jitter = (pts: { x: number; y: number }[], a: number) => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * a;
  return pts.map((p) => ({ x: p.x + rnd(), y: p.y + rnd() }));
};

describe('stroke fitting', () => {
  it('fits a hand-drawn circle with a few curves that stay within tolerance', () => {
    const raw = circle(100, 100, 60);
    const segs = fitStroke(raw, { tolerance: 0.8, smoothing: 0 });
    const curves = segs.filter((s) => s.c === 'C').length;
    expect(curves).toBeGreaterThan(1);
    expect(curves).toBeLessThan(16);
    const flat = flattenSegs(segs, 24);
    const worst = Math.max(...raw.map((p) => distanceToPolyline(p, flat)));
    expect(worst).toBeLessThan(1.2);
  });

  it('smooths jitter away without drifting from the drawn path', () => {
    const clean = circle(0, 0, 80, 400);
    const noisy = jitter(clean, 1.2);
    const segs = fitStroke(noisy, { tolerance: 1.4, smoothing: 2 });
    const flat = flattenSegs(segs, 24);
    const drift = Math.max(...clean.map((p) => distanceToPolyline(p, flat)));
    expect(drift).toBeLessThan(3);
    // Far fewer pieces than samples: it is a curve, not a polyline.
    expect(segs.length).toBeLessThan(40);
  });

  it('keeps a sharp corner as a corner', () => {
    const v: { x: number; y: number }[] = [];
    for (let i = 0; i <= 50; i++) v.push({ x: i * 2, y: i * 2 });
    for (let i = 1; i <= 50; i++) v.push({ x: 100 + i * 2, y: 100 - i * 2 });
    const idx = corners(v, 6);
    expect(idx.some((i) => Math.abs(v[i].x - 100) < 3)).toBe(true);
    const segs = fitStroke(v, { tolerance: 0.8, smoothing: 1 });
    const ends = segs.filter((s) => s.c !== 'Z').map((s) => (s as { p: { x: number; y: number } }).p);
    expect(ends.some((p) => Math.abs(p.x - 100) < 2.5 && Math.abs(p.y - 100) < 2.5)).toBe(true);
  });

  it('turns a straight drag into one straight segment', () => {
    const line = Array.from({ length: 60 }, (_, i) => ({ x: 10 + i * 3, y: 20 + i * 0.5 }));
    const segs = fitStroke(line, { tolerance: 0.8, smoothing: 1 });
    expect(segs.map((s) => s.c)).toEqual(['M', 'L']);
  });

  it('makes a dot from a single tap', () => {
    const segs = fitStroke([{ x: 5, y: 5 }], { tolerance: 1, smoothing: 1 });
    expect(segs).toHaveLength(2);
  });
});

describe('ink nodes', () => {
  const wave = Array.from({ length: 200 }, (_, i) => ({ x: i * 1.5, y: 40 + 25 * Math.sin(i / 14) }));

  it('stores the curve relative to its box and gives it back exactly', () => {
    const segs = fitStroke(wave, { tolerance: 0.8, smoothing: 1 });
    const node = makeInkNode(segs, DEFAULT_INK.pen, 'n1')!;
    const out = nodeOutline(node).map((s) => {
      if (s.c === 'Z') return s;
      const t = (p: { x: number; y: number }) => ({ x: p.x + node.x, y: p.y + node.y });
      return s.c === 'C' ? { c: 'C', c1: t(s.c1), c2: t(s.c2), p: t(s.p) } : { c: s.c, p: t(s.p) };
    }) as Seg[];
    expect(out.length).toBe(segs.length);
    out.forEach((s, i) => {
      const a = s as { p: { x: number; y: number } };
      const b = segs[i] as { p: { x: number; y: number } };
      expect(a.p.x).toBeCloseTo(b.p.x, 9);
      expect(a.p.y).toBeCloseTo(b.p.y, 9);
    });
    // The box holds the whole stroke, pen width included.
    const b = segBounds(segs);
    expect(node.x).toBeLessThanOrEqual(b.x - DEFAULT_INK.pen.width / 2 + 1e-9);
    expect(node.w).toBeGreaterThanOrEqual(b.w + DEFAULT_INK.pen.width - 1e-9);
  });

  it('is picked on the line, not across its empty box', () => {
    const segs = fitStroke(wave, { tolerance: 0.8, smoothing: 1 });
    const node = makeInkNode(segs, DEFAULT_INK.pen, 'n1')!;
    expect(nodeHitTest(node, { x: wave[60].x, y: wave[60].y })).toBe(true);
    expect(nodeHitTest(node, { x: wave[60].x, y: wave[60].y + 20 })).toBe(false);
  });

  it('survives save and load', () => {
    const d = emptyDiagram('Ink');
    const node = makeInkNode(fitStroke(wave, { tolerance: 0.8, smoothing: 1 }), DEFAULT_INK.highlighter, 'n1')!;
    d.nodes.n1 = node;
    d.order.push('n1');
    const back = deserialize(serialize(d)).diagram;
    expect(back.nodes.n1.kind).toBe('ink');
    expect(back.nodes.n1.path).toEqual(node.path);
    expect(back.nodes.n1.style.strokeOpacity).toBeCloseTo(DEFAULT_INK.highlighter.opacity, 6);
  });

  it('is written to TikZ as the very curves the canvas draws', () => {
    const d = emptyDiagram('Ink');
    const segs = fitStroke(wave, { tolerance: 0.8, smoothing: 1 });
    const node = makeInkNode(segs, { ...DEFAULT_INK.pen, color: '#2563eb', width: 3 }, 'n1')!;
    d.nodes.n1 = node;
    d.order.push('n1');
    const code = generateLatex(d, { mode: 'standalone', comments: true }).code;
    expect(lintLatex(code, { standalone: true }).problems).toEqual([]);
    expect(code).toMatch(/line cap=round/);
    expect(code).toMatch(/line join=round/);
    expect(code).not.toMatch(/fill=/);
    // Every control point and end point, converted with the document's own scale.
    const nums = [...code.matchAll(/\((-?[\d.]+),\s*(-?[\d.]+)\)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    const ctrl = segs.flatMap((s) => (s.c === 'C' ? [s.c1, s.c2, s.p] : s.c === 'Z' ? [] : [s.p]));
    expect(nums.length).toBeGreaterThanOrEqual(ctrl.length);
    const upc = d.settings.unitsPerCm;
    // Origin: the generator anchors coordinates to a grid point; recover it from the first point.
    const ox = ctrl[0].x - nums[0][0] * upc;
    const oy = ctrl[0].y + nums[0][1] * upc;
    ctrl.forEach((p, i) => {
      expect((p.x - ox) / upc).toBeCloseTo(nums[i][0], 3);
      expect(-(p.y - oy) / upc).toBeCloseTo(nums[i][1], 3);
    });
  });

  const hasTex = spawnSync('pdflatex', ['--version']).status === 0;
  it.skipIf(!hasTex)('compiles with pdflatex', () => {
    const d = emptyDiagram('Ink');
    const a = makeInkNode(fitStroke(circle(80, 80, 50), { tolerance: 0.8, smoothing: 1 }), DEFAULT_INK.pen, 'n1')!;
    const b = makeInkNode(fitStroke(wave, { tolerance: 0.8, smoothing: 1 }), DEFAULT_INK.highlighter, 'n2')!;
    d.nodes.n1 = a;
    d.nodes.n2 = b;
    d.order.push('n1', 'n2');
    const dir = mkdtempSync(join(tmpdir(), 'ftz-ink-'));
    writeFileSync(join(dir, 'ink.tex'), generateStandalone(d));
    const r = spawnSync('pdflatex', ['-interaction=nonstopmode', '-halt-on-error', 'ink.tex'], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
    expect(r.status, r.stdout.slice(-800)).toBe(0);
    expect(existsSync(join(dir, 'ink.pdf'))).toBe(true);
  });
});

/* ===================================================================== UI */

let container: HTMLDivElement;
let root: Root;

function pointerEvent(type: string, init: MouseEventInit = {}): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  Object.defineProperty(e, 'pointerType', { value: 'pen' });
  Object.defineProperty(e, 'isPrimary', { value: true });
  return e;
}
const svg = () => container.querySelector('.canvas-svg') as SVGSVGElement;
const at = (p: { x: number; y: number }) => {
  const v = useEditor.getState().view;
  return { clientX: p.x * v.zoom + v.panX, clientY: p.y * v.zoom + v.panY };
};
async function frame() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 24));
  });
}
async function stroke(points: { x: number; y: number }[], init: MouseEventInit = {}) {
  act(() => {
    svg().dispatchEvent(pointerEvent('pointerdown', { button: 0, ...at(points[0]), ...init }));
  });
  for (const p of points.slice(1)) {
    act(() => {
      svg().dispatchEvent(pointerEvent('pointermove', { ...at(p), ...init }));
    });
  }
  await frame();
  act(() => {
    svg().dispatchEvent(pointerEvent('pointerup', { button: 0, ...at(points[points.length - 1]), ...init }));
  });
}
function key(k: string) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
}

describe('drawing on the board', () => {
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    localStorage.clear();
    resetIdCounters();
    useEditor.setState({ doc: emptyDiagram(), selection: [], tool: 'select', pendingShape: null, past: [], future: [], snapshot: null, dirty: false, view: { zoom: 1, panX: 60, panY: 60 }, boardFocused: true });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<App />));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('draws a stroke with the pen, as one undo step, and keeps the pen active', async () => {
    act(() => (container.querySelector('[data-tour="ink"] .btn') as HTMLButtonElement).click());
    expect(useEditor.getState().tool).toBe('pen');
    expect(container.querySelector('[data-testid="ink-bar"]')).toBeTruthy();
    await stroke(Array.from({ length: 40 }, (_, i) => ({ x: 20 + i * 4, y: 50 + 20 * Math.sin(i / 5) })));
    const d = useEditor.getState().doc;
    const ink = Object.values(d.nodes).filter((n) => n.kind === 'ink');
    expect(ink).toHaveLength(1);
    expect(useEditor.getState().tool).toBe('pen');
    expect(container.querySelector('[data-kind="ink"] path:last-child')?.getAttribute('stroke-linecap')).toBe('round');
    act(() => useEditor.getState().undo());
    expect(Object.keys(useEditor.getState().doc.nodes)).toHaveLength(0);
  });

  it('uses the pen settings from the bar', async () => {
    act(() => useEditor.getState().setTool('pen'));
    await frame();
    act(() => (container.querySelector('[data-ink-color="#dc2626"]') as HTMLButtonElement).click());
    act(() => (container.querySelector('[data-ink-width="7"]') as HTMLButtonElement).click());
    await stroke([
      { x: 10, y: 10 },
      { x: 60, y: 30 },
      { x: 120, y: 15 },
    ]);
    const n = Object.values(useEditor.getState().doc.nodes)[0];
    expect(n.style.stroke).toBe('#dc2626');
    expect(n.style.strokeWidth).toBe(7);
    // Remembered for next time.
    expect(JSON.parse(localStorage.getItem('flowtikz.ink.v1')!).pen.color).toBe('#dc2626');
  });

  it('draws a straight line with Shift, and highlights with the marker', async () => {
    key('m');
    expect(useEditor.getState().tool).toBe('highlighter');
    await stroke(
      [
        { x: 10, y: 10 },
        { x: 50, y: 40 },
        { x: 100, y: 12 },
      ],
      { shiftKey: true },
    );
    const n = Object.values(useEditor.getState().doc.nodes)[0];
    expect(n.path!.map((s) => s.c)).toEqual(['M', 'L']);
    expect(n.style.strokeOpacity).toBeLessThan(1);
  });

  it('erases strokes it passes over, as one undo step', async () => {
    key('p');
    await stroke(Array.from({ length: 20 }, (_, i) => ({ x: 20 + i * 5, y: 40 })));
    await stroke(Array.from({ length: 20 }, (_, i) => ({ x: 20 + i * 5, y: 140 })));
    act(() => useEditor.getState().addNode('process', { x: 300, y: 300 }));
    expect(Object.keys(useEditor.getState().doc.nodes)).toHaveLength(3);
    key('Escape');
    key('e');
    expect(useEditor.getState().tool).toBe('eraser');
    await stroke([
      { x: 60, y: 10 },
      { x: 60, y: 90 },
      { x: 60, y: 180 },
      { x: 300, y: 300 },
    ]);
    const left = Object.values(useEditor.getState().doc.nodes);
    // Both strokes gone; the box is not ink and stays.
    expect(left.map((n) => n.kind)).toEqual(['process']);
    act(() => useEditor.getState().undo());
    expect(Object.values(useEditor.getState().doc.nodes).filter((n) => n.kind === 'ink')).toHaveLength(2);
  });

  it('selects a stroke and edits its pen in the inspector', async () => {
    key('p');
    await stroke(Array.from({ length: 20 }, (_, i) => ({ x: 20 + i * 5, y: 40 + i })));
    const id = Object.keys(useEditor.getState().doc.nodes)[0];
    act(() => useEditor.getState().setTool('select'));
    act(() => useEditor.getState().setSelection([id]));
    expect(container.querySelector('.inspector')?.textContent).toMatch(/Freehand stroke/);
    expect(container.querySelector('.inspector')?.textContent).not.toMatch(/Typography/);
  });
});

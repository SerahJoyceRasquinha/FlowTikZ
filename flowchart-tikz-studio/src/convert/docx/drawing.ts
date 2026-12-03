import type { XmlElement } from '../../import/xml/parser';
import { at, child, childrenNamed, descendants, emu, firstDesc, kids, ln, type DocxPackage, type Rel } from './ooxml';
import { adjustColor, themeColor, type Theme } from './styles';
import type { ChartSpec, ChartType, DataTable, LegendPos } from '../../charts/types';
import { DEFAULT_CHART_STYLE } from '../../charts/defaults';
import { emptyIR, type IRArrow, type IRConnector, type IRDash, type IRDiagram, type IRObject, type IRShapeType } from '../../import/ir/types';
import { irToDiagram } from '../../import/conversion/diagramMapper';
import { ReportBuilder } from '../../import/report';
import { makeNode, emptyDiagram } from '../../model/defaults';
import type { Diagram } from '../../model/types';
import { normalizeOrder } from '../../model/diagram';

/**
 * What a <w:drawing> holds: a picture, a chart, shapes (a single shape, a
 * group, a drawing canvas, SmartArt) or a text box.
 */
export type DrawingInfo =
  | { kind: 'picture'; target: string; wPt: number; hPt: number; crop: { l: number; t: number; r: number; b: number } | null; descr: string; floating: boolean }
  | { kind: 'chart'; diagram: Diagram; wPt: number; hPt: number; title: string; floating: boolean }
  | { kind: 'shapes'; diagram: Diagram; wPt: number; hPt: number; floating: boolean }
  | { kind: 'textbox'; content: XmlElement[]; wPt: number; hPt: number; floating: boolean; border?: string; fill?: string }
  | { kind: 'unsupported'; what: string; wPt: number; hPt: number };

const DU_PER_PT = 50 / 28.3464567;

export async function readDrawing(el: XmlElement, pkg: DocxPackage, rels: Map<string, Rel>, theme: Theme): Promise<DrawingInfo | null> {
  const holder = kids(el).find((k) => ln(k) === 'inline' || ln(k) === 'anchor');
  if (!holder) return null;
  const floating = ln(holder) === 'anchor';
  const ext = child(holder, 'extent');
  const wPt = emu(at(ext, 'cx'));
  const hPt = emu(at(ext, 'cy'));
  const gd = firstDesc(holder, 'graphicdata');
  const uri = at(gd, 'uri') ?? '';
  const docPr = child(holder, 'docpr');
  const descr = at(docPr, 'descr') ?? at(docPr, 'title') ?? '';

  if (/\/picture$/.test(uri)) {
    const blip = firstDesc(gd, 'blip');
    const id = at(blip, 'embed') ?? at(blip, 'link');
    const rel = id ? rels.get(id) : undefined;
    if (!rel || rel.external) return { kind: 'unsupported', what: 'a linked picture', wPt, hPt };
    const src = firstDesc(gd, 'srcrect');
    const pctv = (v?: string) => (Number(v) || 0) / 100000;
    const crop = src ? { l: pctv(at(src, 'l')), t: pctv(at(src, 't')), r: pctv(at(src, 'r')), b: pctv(at(src, 'b')) } : null;
    return { kind: 'picture', target: rel.target, wPt, hPt, crop: crop && (crop.l || crop.t || crop.r || crop.b) ? crop : null, descr, floating };
  }
  if (/\/chart$/.test(uri)) {
    const id = at(firstDesc(gd, 'chart'), 'id');
    const rel = id ? rels.get(id) : undefined;
    const xml = rel ? await pkg.readXml(rel.target) : null;
    if (!xml) return { kind: 'unsupported', what: 'a chart whose data is missing', wPt, hPt };
    const res = chartToDiagram(xml, theme, wPt, hPt);
    if (!res) return { kind: 'unsupported', what: 'a chart type that has no equivalent', wPt, hPt };
    return { kind: 'chart', diagram: res.diagram, wPt, hPt, title: res.title, floating };
  }
  if (/\/diagram$/.test(uri)) {
    // SmartArt: Word stores a ready-drawn copy of the shapes next to the data.
    const relIds = firstDesc(gd, 'relids');
    const dm = at(relIds, 'dm');
    let drawingPath: string | undefined;
    for (const r of rels.values()) if (/diagramDrawing$/.test(r.type)) drawingPath = drawingPath ?? r.target;
    if (dm && !drawingPath) {
      const dataRel = rels.get(dm);
      if (dataRel) {
        const drels = await pkg.rels(dataRel.target);
        for (const r of drels.values()) if (/diagramDrawing$/.test(r.type)) drawingPath = r.target;
      }
    }
    const xml = drawingPath ? await pkg.readXml(drawingPath) : null;
    const tree = xml ? firstDesc(xml, 'sptree') : null;
    if (!tree) return { kind: 'unsupported', what: 'a SmartArt graphic without its drawing', wPt, hPt };
    const d = shapesToDiagram([tree], theme, null);
    return d ? { kind: 'shapes', diagram: d, wPt, hPt, floating } : { kind: 'unsupported', what: 'a SmartArt graphic', wPt, hPt };
  }
  if (/wordprocessingShape$/.test(uri) || /wordprocessingGroup$/.test(uri) || /wordprocessingCanvas$/.test(uri)) {
    const top = kids(gd)[0];
    if (!top) return null;
    // A lone text box is text, not a drawing.
    if (ln(top) === 'wsp') {
      const txbx = firstDesc(top, 'txbxcontent');
      const geom = at(firstDesc(top, 'prstgeom'), 'prst') ?? 'rect';
      if (txbx && geom === 'rect') {
        const sp = child(top, 'sppr');
        const fill = solidFill(child(sp, 'solidfill'), theme);
        const ln0 = child(sp, 'ln');
        const border = child(ln0, 'nofill') ? undefined : solidFill(child(ln0, 'solidfill'), theme) ?? (ln0 ? '000000' : undefined);
        return { kind: 'textbox', content: kids(txbx), wPt, hPt, floating, border, fill: fill ?? undefined };
      }
    }
    const d = shapesToDiagram([top], theme, { wPt, hPt });
    return d ? { kind: 'shapes', diagram: d, wPt, hPt, floating } : { kind: 'unsupported', what: 'a drawing', wPt, hPt };
  }
  return { kind: 'unsupported', what: 'an embedded object', wPt, hPt };
}

/* ================================================================ colours */

function colorMods(el: XmlElement): { tint?: number; shade?: number; lumMod?: number; lumOff?: number } {
  const m: { tint?: number; shade?: number; lumMod?: number; lumOff?: number } = {};
  for (const k of kids(el)) {
    const v = Number(at(k)) / 100000;
    if (ln(k) === 'tint') m.tint = v;
    if (ln(k) === 'shade') m.shade = v;
    if (ln(k) === 'lummod') m.lumMod = v;
    if (ln(k) === 'lumoff') m.lumOff = v;
  }
  return m;
}

/** a:solidFill (or any colour-bearing element) -> hex. */
export function solidFill(el: XmlElement | null, theme: Theme): string | null {
  if (!el) return null;
  for (const k of kids(el)) {
    const n = ln(k);
    let base: string | undefined;
    if (n === 'srgbclr') base = at(k);
    else if (n === 'schemeclr') base = themeColor(theme, ({ tx1: 'dk1', tx2: 'dk2', bg1: 'lt1', bg2: 'lt2' } as Record<string, string>)[at(k) ?? ''] ?? at(k));
    else if (n === 'sysclr') base = at(k, 'lastClr');
    else if (n === 'prstclr') base = ({ black: '000000', white: 'FFFFFF', red: 'FF0000', blue: '0000FF', green: '008000', yellow: 'FFFF00' } as Record<string, string>)[at(k) ?? ''];
    if (base) return adjustColor(base.toUpperCase(), colorMods(k));
  }
  return null;
}

/* ================================================================= charts */

function cacheValues(el: XmlElement | null): (string | number | null)[] {
  const cache = el ? firstDesc(el, 'numcache') ?? firstDesc(el, 'strcache') ?? firstDesc(el, 'numlit') ?? firstDesc(el, 'strlit') : null;
  if (!cache) return [];
  const count = Number(at(child(cache, 'ptcount')) ?? 0);
  const out: (string | number | null)[] = new Array(count).fill(null);
  const numeric = ln(cache) === 'numcache' || ln(cache) === 'numlit';
  for (const p of childrenNamed(cache, 'pt')) {
    const idx = Number(at(p, 'idx') ?? 0);
    const v = child(p, 'v')?.children.map((x) => (x.type === 'text' ? x.value : '')).join('') ?? '';
    out[idx] = numeric ? (v === '' ? null : Number(v)) : v;
  }
  return out;
}

function richText(el: XmlElement | null): string {
  if (!el) return '';
  return descendants(el, 't')
    .map((t) => t.children.map((x) => (x.type === 'text' ? x.value : '')).join(''))
    .join('')
    .trim();
}

export function chartToDiagram(xml: XmlElement, theme: Theme, wPt: number, hPt: number): { diagram: Diagram; title: string } | null {
  const chart = firstDesc(xml, 'chart');
  const plot = child(chart, 'plotarea');
  if (!plot) return null;
  const typeEl = kids(plot).find((k) => /chart$/.test(ln(k)));
  if (!typeEl) return null;
  const tn = ln(typeEl);
  let type: ChartType = 'column';
  let stacked = false;
  if (tn === 'barchart' || tn === 'bar3dchart') {
    type = at(child(typeEl, 'bardir')) === 'bar' ? 'bar' : 'column';
    stacked = /stacked/i.test(at(child(typeEl, 'grouping')) ?? '');
  } else if (tn === 'linechart' || tn === 'line3dchart') type = 'line';
  else if (tn === 'areachart' || tn === 'area3dchart') {
    type = 'area';
    stacked = /stacked/i.test(at(child(typeEl, 'grouping')) ?? '');
  } else if (tn === 'piechart' || tn === 'pie3dchart' || tn === 'ofpiechart') type = 'pie';
  else if (tn === 'doughnutchart') type = 'donut';
  else if (tn === 'scatterchart' || tn === 'bubblechart') type = 'scatter';
  else return null;

  const series = childrenNamed(typeEl, 'ser');
  if (!series.length) return null;
  const seriesColors: Record<string, string> = {};
  let table: DataTable;
  let spec: ChartSpec;
  const titleEl = child(chart, 'title');
  const autoDeleted = at(child(chart, 'autotitledeleted')) === '1';
  const names = series.map((s, k) => {
    const v = cacheValues(child(s, 'tx'));
    return String(v[0] ?? richText(child(s, 'tx')) ?? '') || `Series ${k + 1}`;
  });
  // Unique column names.
  const used = new Set<string>();
  const colNames = names.map((n) => {
    let m = n;
    for (let k = 2; used.has(m); k++) m = `${n} (${k})`;
    used.add(m);
    return m;
  });
  series.forEach((s, k) => {
    const c = solidFill(child(child(s, 'sppr'), 'solidfill'), theme) ?? solidFill(firstDesc(child(child(s, 'sppr'), 'ln'), 'solidfill'), theme);
    if (c) seriesColors[colNames[k]] = `#${c}`;
  });

  if (type === 'scatter') {
    const xs = cacheValues(child(series[0], 'xval'));
    const cols = [{ name: 'x', type: 'number' as const }, ...colNames.map((n) => ({ name: n, type: 'number' as const }))];
    const ys = series.map((s) => cacheValues(child(s, 'yval')));
    const rows = xs.map((x, r) => [typeof x === 'number' ? x : Number(x), ...ys.map((y) => (typeof y[r] === 'number' ? (y[r] as number) : null))]);
    table = { name: 'Chart data', source: 'docx', columns: cols, rows };
    spec = baseSpec(type, table, 'x', [colNames[0]]);
  } else {
    const cats = cacheValues(child(series[0], 'cat'));
    const vals = series.map((s) => cacheValues(child(s, 'val')));
    const n = Math.max(cats.length, ...vals.map((v) => v.length));
    const cols = [{ name: 'Category', type: 'text' as const }, ...colNames.map((nm) => ({ name: nm, type: 'number' as const }))];
    const rows = Array.from({ length: n }, (_, r) => [String(cats[r] ?? r + 1), ...vals.map((v) => (typeof v[r] === 'number' ? (v[r] as number) : null))]);
    table = { name: 'Chart data', source: 'docx', columns: cols, rows };
    spec = baseSpec(type, table, 'Category', type === 'pie' || type === 'donut' ? [colNames[0]] : colNames);
    if (type === 'pie' || type === 'donut') {
      // Pie slices carry their own colours.
      const dpts = childrenNamed(series[0], 'dpt');
      for (const dp of dpts) {
        const idx = Number(at(child(dp, 'idx')) ?? -1);
        const c = solidFill(child(child(dp, 'sppr'), 'solidfill'), theme);
        if (c && rows[idx]) seriesColors[String(rows[idx][0])] = `#${c}`;
      }
    }
  }
  spec.stacked = stacked;
  const title = titleEl && !autoDeleted ? richText(child(titleEl, 'tx')) || (series.length === 1 ? names[0] : '') : '';
  spec.style.title = title || null;
  spec.style.seriesColors = seriesColors;
  const lp = at(child(child(chart, 'legend'), 'legendpos'));
  const legend: LegendPos = !child(chart, 'legend') ? 'none' : lp === 'r' ? 'right' : lp === 't' ? 'top-right' : lp === 'l' ? 'top-left' : 'bottom';
  spec.style.legend = series.length > 1 || type === 'pie' || type === 'donut' ? legend : 'none';
  const valAx = child(plot, 'valax');
  const catAx = child(plot, 'catax');
  spec.style.grid = child(valAx, 'majorgridlines') ? (child(catAx, 'majorgridlines') ? 'both' : type === 'bar' ? 'x' : 'y') : 'none';
  spec.style.dataLabels = at(firstDesc(typeEl, 'showval')) === '1';
  const axTitle = (ax: XmlElement | null) => (ax ? richText(child(child(ax, 'title'), 'tx')) || null : null);
  // No title in Word means none here ('' - null would let the chart invent one).
  spec.style.xTitle = axTitle(catAx ?? childrenNamed(plot, 'valax')[1] ?? null) ?? '';
  spec.style.yTitle = axTitle(valAx) ?? '';
  const minV = at(child(child(valAx, 'scaling'), 'min'));
  const maxV = at(child(child(valAx, 'scaling'), 'max'));
  if (minV !== undefined) spec.style.yMin = Number(minV);
  if (maxV !== undefined) spec.style.yMax = Number(maxV);
  // Chart text size (Word's default is 10 pt), in diagram units.
  const sz = Number(at(firstDesc(child(xml, 'txpr') ?? child(chart, 'txpr'), 'defrpr'), 'sz')) || 1000;
  spec.style.fontSize = Math.round((sz / 100) * DU_PER_PT * 10) / 10;
  if (tn === 'linechart') spec.style.marks = childrenNamed(typeEl, 'marker').some((m) => at(m) === '0') ? 'none' : 'circle';

  const d = emptyDiagram('Chart');
  const node = makeNode('chart', 0, 0, { w: Math.max(200, wPt * DU_PER_PT), h: Math.max(140, hPt * DU_PER_PT), chart: spec });
  node.style = { ...node.style, fillOpacity: 0, strokeStyle: 'none' };
  d.nodes[node.id] = node;
  d.order.push(node.id);
  normalizeOrder(d);
  return { diagram: d, title };
}

function baseSpec(type: ChartType, data: DataTable, x: string, values: string[]): ChartSpec {
  return {
    type,
    data,
    x,
    values: values.map((f) => ({ field: f, agg: 'sum' as const, label: f })),
    legend: null,
    filters: [],
    sort: 'data',
    topN: 0,
    stacked: false,
    bins: 0,
    dateGroup: 'none',
    style: { ...DEFAULT_CHART_STYLE, seriesColors: {} },
  };
}

/* ================================================================= shapes */

const PRST: Record<string, IRShapeType> = {
  rect: 'rectangle', roundRect: 'rounded-rectangle', snipRoundRect: 'rounded-rectangle', round2SameRect: 'rounded-rectangle', ellipse: 'ellipse',
  diamond: 'diamond', parallelogram: 'parallelogram', hexagon: 'hexagon', trapezoid: 'trapezoid', triangle: 'triangle', rtTriangle: 'triangle',
  flowChartProcess: 'rectangle', flowChartAlternateProcess: 'rounded-rectangle', flowChartDecision: 'diamond', flowChartInputOutput: 'parallelogram',
  flowChartPredefinedProcess: 'predefined-process', flowChartInternalStorage: 'internal-storage', flowChartDocument: 'document',
  flowChartMultidocument: 'multi-document', flowChartTerminator: 'terminator', flowChartPreparation: 'hexagon', flowChartManualInput: 'manual-input',
  flowChartManualOperation: 'trapezoid', flowChartConnector: 'circle', flowChartOffpageConnector: 'off-page', flowChartPunchedCard: 'card',
  flowChartSummingJunction: 'summing-junction', flowChartOr: 'or', flowChartExtract: 'triangle', flowChartMerge: 'inverted-triangle',
  flowChartOnlineStorage: 'stored-data', flowChartMagneticDisk: 'cylinder', can: 'cylinder', flowChartMagneticDrum: 'direct-access-storage',
  flowChartDisplay: 'display', flowChartDelay: 'delay', foldedCorner: 'note', plaque: 'rounded-rectangle', octagon: 'hexagon',
};
const CONNECTOR = /^(line|straightConnector\d?|bentConnector\d|curvedConnector\d)$/;

interface GroupTf {
  /** child coords -> parent coords */
  map: (x: number, y: number) => { x: number; y: number };
  scale: number;
}

const identity: GroupTf = { map: (x, y) => ({ x, y }), scale: 1 };

function xfrmOf(el: XmlElement | null): { x: number; y: number; w: number; h: number; rot: number; flipH: boolean; flipV: boolean; chX: number; chY: number; chW: number; chH: number } | null {
  if (!el) return null;
  const off = child(el, 'off');
  const ext = child(el, 'ext');
  const choff = child(el, 'choff');
  const chext = child(el, 'chext');
  return {
    x: Number(at(off, 'x')) || 0,
    y: Number(at(off, 'y')) || 0,
    w: Number(at(ext, 'cx')) || 0,
    h: Number(at(ext, 'cy')) || 0,
    rot: (Number(at(el, 'rot')) || 0) / 60000,
    flipH: at(el, 'flipH') === '1',
    flipV: at(el, 'flipV') === '1',
    chX: Number(at(choff, 'x')) || 0,
    chY: Number(at(choff, 'y')) || 0,
    chW: Number(at(chext, 'cx')) || 0,
    chH: Number(at(chext, 'cy')) || 0,
  };
}

function dashOf(ln0: XmlElement | null): IRDash {
  const d = at(child(ln0, 'prstdash'));
  if (!d || d === 'solid') return 'solid';
  if (/dot/i.test(d) && /dash/i.test(d)) return 'dashdot';
  if (/dot/i.test(d)) return 'dotted';
  return 'dashed';
}

function arrowOf(end: XmlElement | null): IRArrow {
  const t = at(end, 'type');
  if (!t || t === 'none') return 'none';
  if (t === 'stealth') return 'stealth';
  if (t === 'arrow') return 'open';
  if (t === 'oval') return 'circle';
  if (t === 'diamond') return 'diamond';
  return 'triangle';
}

function textOf(body: XmlElement | null, theme: Theme): { text: string; size: number; bold: boolean; italic: boolean; color: string; align: 'left' | 'center' | 'right' } | null {
  if (!body) return null;
  const paras = descendants(body, 'p');
  const lines: string[] = [];
  let size = 0;
  let bold = false;
  let italic = false;
  let color = '';
  let align: 'left' | 'center' | 'right' = 'center';
  for (const p of paras) {
    let s = '';
    for (const t of descendants(p, 't')) s += t.children.map((x) => (x.type === 'text' ? x.value : '')).join('');
    lines.push(s);
    const jc = at(firstDesc(p, 'jc')) ?? at(child(p, 'ppr'), 'algn');
    if (jc === 'left' || jc === 'l') align = 'left';
    if (jc === 'right' || jc === 'r') align = 'right';
    const sz = firstDesc(p, 'sz');
    if (sz && !size) size = Number(at(sz)) / 2;
    const rpr = firstDesc(p, 'rpr');
    if (rpr && at(rpr, 'sz') && !size) size = Number(at(rpr, 'sz')) / 100;
    if (firstDesc(p, 'b') || at(rpr, 'b') === '1') bold = true;
    if (firstDesc(p, 'i') || at(rpr, 'i') === '1') italic = true;
    const c = firstDesc(p, 'color');
    if (c && !color) color = at(c) ?? '';
    const sf = rpr ? child(rpr, 'solidfill') : null;
    if (sf && !color) color = solidFill(sf, theme) ?? '';
  }
  const text = lines.join('\n').trim();
  if (!text) return null;
  return { text, size: size || 11, bold, italic, color: color && color !== 'auto' ? `#${color}` : '#000000', align };
}

/** Shapes of a Word drawing (shape, group, canvas or SmartArt tree) as an editable diagram. */
export function shapesToDiagram(tops: XmlElement[], theme: Theme, box: { wPt: number; hPt: number } | null): Diagram | null {
  const ir: IRDiagram = emptyIR('docx');
  let z = 0;
  const walk = (el: XmlElement, tf: GroupTf) => {
    const n = ln(el);
    if (n === 'wgp' || n === 'grpsp' || n === 'wpc' || n === 'sptree') {
      const gx = xfrmOf(child(child(el, 'grpsppr'), 'xfrm'));
      let inner = tf;
      if (gx && gx.chW && gx.chH) {
        const sx = gx.w / gx.chW;
        const sy = gx.h / gx.chH;
        inner = { map: (x, y) => tf.map(gx.x + (x - gx.chX) * sx, gx.y + (y - gx.chY) * sy), scale: tf.scale * Math.sqrt(sx * sy) };
      }
      for (const k of kids(el)) walk(k, inner);
      return;
    }
    if (n !== 'wsp' && n !== 'sp' && n !== 'cxnsp') return;
    const sp = child(el, 'sppr');
    const x = xfrmOf(child(sp, 'xfrm'));
    if (!x) return;
    const p0 = tf.map(x.x, x.y);
    const p1 = tf.map(x.x + x.w, x.y + x.h);
    const X = emu(String(Math.min(p0.x, p1.x)));
    const Y = emu(String(Math.min(p0.y, p1.y)));
    const W = emu(String(Math.abs(p1.x - p0.x)));
    const H = emu(String(Math.abs(p1.y - p0.y)));
    const prst = at(child(sp, 'prstgeom'), 'prst') ?? (child(sp, 'custgeom') ? 'custom' : 'rect');
    const style = child(el, 'style');
    const ln0 = child(sp, 'ln');
    const strokeColor = child(ln0, 'nofill') ? null : solidFill(child(ln0, 'solidfill'), theme) ?? solidFill(child(style, 'lnref'), theme) ?? (ln0 || style ? '000000' : null);
    const strokeWidth = (Number(at(ln0, 'w')) || 9525) / 12700;
    if (CONNECTOR.test(prst) || n === 'cxnsp') {
      // Line from one corner of its box to the other, honouring flips.
      const sx = x.flipH ? p1.x : p0.x;
      const sy = x.flipV ? p1.y : p0.y;
      const ex = x.flipH ? p0.x : p1.x;
      const ey = x.flipV ? p0.y : p1.y;
      const pts = [
        { x: emu(String(sx)), y: emu(String(sy)) },
        { x: emu(String(ex)), y: emu(String(ey)) },
      ];
      const routing = /^bent/.test(prst) ? 'orthogonal' : /^curved/.test(prst) ? 'curved' : 'straight';
      const conn: IRConnector = {
        id: `c${ir.connectors.length + 1}`,
        points: pts,
        routing,
        arrowStart: arrowOf(child(ln0, 'headend')),
        arrowEnd: arrowOf(child(ln0, 'tailend')),
        style: { stroke: `#${strokeColor ?? '000000'}`, strokeWidth, strokeOpacity: 1, dash: dashOf(ln0), opacity: 1 },
        z: z++,
      };
      ir.connectors.push(conn);
      return;
    }
    const fillEl = child(sp, 'solidfill');
    const noFill = !!child(sp, 'nofill');
    const fill = noFill ? null : solidFill(fillEl, theme) ?? solidFill(child(style, 'fillref'), theme) ?? (style ? 'FFFFFF' : null);
    const body = child(el, 'txbx') ? firstDesc(child(el, 'txbx'), 'txbxcontent') : child(el, 'txbody');
    const t = textOf(body, theme);
    let shape: IRShapeType = PRST[prst] ?? 'rectangle';
    if (!fill && !strokeColor && t) shape = 'text';
    const obj: IRObject = {
      id: `s${ir.objects.length + 1}`,
      shape,
      x: X,
      y: Y,
      w: Math.max(1, W),
      h: Math.max(1, H),
      rotation: x.rot,
      style: {
        fill: fill ? `#${fill}` : null,
        fillOpacity: fill ? 1 : 0,
        stroke: strokeColor ? `#${strokeColor}` : null,
        strokeOpacity: 1,
        strokeWidth,
        dash: dashOf(ln0),
        opacity: 1,
        cornerRadius: shape === 'rounded-rectangle' ? Math.min(W, H) * 0.16 : 0,
        shadow: false,
      },
      z: z++,
    };
    if (t) obj.text = { content: t.text, fontSize: t.size, fontFamily: 'sans', bold: t.bold, italic: t.italic, underline: false, color: t.color, align: t.align, valign: 'middle' };
    if (!PRST[prst] && prst !== 'rect') obj.notes = [`Word shape "${prst}" drawn as a ${shape}.`];
    ir.objects.push(obj);
  };
  for (const t of tops) walk(t, identity);
  if (!ir.objects.length && !ir.connectors.length) return null;
  const pts = [...ir.objects.flatMap((o) => [o.x, o.x + o.w]), ...ir.connectors.flatMap((c) => c.points.map((p) => p.x))];
  const width = Math.max(...pts) - Math.min(...pts);
  ir.canvas = { width, height: box?.hPt ?? 0 };
  const res = irToDiagram(ir, { report: new ReportBuilder(), format: 'docx', name: 'Drawing', scale: DU_PER_PT, origin: { x: 0, y: 0 }, inferAttachments: true });
  return res.diagram;
}

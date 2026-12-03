import { writeFileSync } from 'node:fs';
import { emptyDiagram } from '../model/defaults';
import { fitStroke, makeInkNode, DEFAULT_INK } from '../model/ink';
import { generateStandalone } from '../latex/generator';
const d = emptyDiagram('Ink');
let seed = 3;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
const spiral = Array.from({ length: 500 }, (_, i) => ({ x: 150 + (i / 6) * Math.cos(i / 25) + rnd() * 1.2, y: 150 + (i / 6) * Math.sin(i / 25) + rnd() * 1.2 }));
const sig = Array.from({ length: 300 }, (_, i) => ({ x: 20 + i, y: 330 + 25 * Math.sin(i / 18) * Math.cos(i / 47) + rnd() }));
const star: { x: number; y: number }[] = [];
for (let k = 0; k <= 5; k++) { const a = (k * 4 * Math.PI) / 5 - Math.PI / 2; const b = ((k + 1) * 4 * Math.PI) / 5 - Math.PI / 2; for (let t = 0; t < 1; t += 0.02) star.push({ x: 400 + 70 * ((1 - t) * Math.cos(a) + t * Math.cos(b)), y: 150 + 70 * ((1 - t) * Math.sin(a) + t * Math.sin(b)) }); }
const add = (pts: typeof star, st = DEFAULT_INK.pen, id = `n${Object.keys(d.nodes).length + 1}`) => { const n = makeInkNode(fitStroke(pts, { tolerance: 0.9, smoothing: st.smoothing }), st, id)!; d.nodes[id] = n; d.order.push(id); };
add(spiral, { ...DEFAULT_INK.pen, color: '#2563eb', width: 3 });
add(star, { ...DEFAULT_INK.pen, color: '#dc2626', width: 4 });
add(sig, DEFAULT_INK.highlighter);
writeFileSync('/tmp/ink/ink.tex', generateStandalone(d));

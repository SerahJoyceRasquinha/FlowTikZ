import { readFileSync } from 'node:fs';
import { loadPdfNode } from './helpers/pdfNode';
import { extractPage } from '../convert/pdf/extract';
import { buildLines } from '../convert/pdf/layout';
declare const process: { argv: string[] };
const [file, pg, filt] = process.argv.slice(2);
const { pdfjs, doc } = await loadPdfNode(new Uint8Array(readFileSync(file)));
const page = await doc.getPage(Number(pg));
const d = await extractPage(pdfjs, page, 0);
for (const l of buildLines(d.runs, 0)) {
  const t = l.runs.map((r) => (r.glyph ? '[G]' : r.str)).join('|');
  if (filt && !t.includes(filt)) continue;
  console.log(l.y.toFixed(1), l.x.toFixed(1), l.size.toFixed(1), t.slice(0, 110));
  if (filt) for (const r of l.runs) console.log("   ", JSON.stringify(r.str), [...r.str].map(c=>(c.codePointAt(0) ?? 0).toString(16)), r.x.toFixed(2), r.w.toFixed(2), r.y.toFixed(2), r.size.toFixed(2), r.font.name, r.glyph ? 'G' : '', r.color ?? '');
}

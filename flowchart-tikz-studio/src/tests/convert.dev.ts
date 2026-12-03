// Dev runner (not a test): vite-node src/tests/convert.dev.ts <pdf> <outdir>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadPdfNode } from './helpers/pdfNode';
import { convertPdf } from '../convert/pdf/convert';

declare const process: { argv: string[] };
const [file, out] = process.argv.slice(2);
const { pdfjs, doc, renderer } = await loadPdfNode(new Uint8Array(readFileSync(file)));
const res = await convertPdf(pdfjs, doc, renderer, { name: file.split('/').pop()!, dpi: 300 });
for (const f of res.files) {
  const p = join(out, f.path);
  mkdirSync(p.split('/').slice(0, -1).join('/'), { recursive: true });
  writeFileSync(p, typeof f.data === 'string' ? f.data : f.data);
}
console.log(JSON.stringify(res.report, null, 1));

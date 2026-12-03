// Dev runner (not a test): vite-node src/tests/batch.dev.ts <outdir> <files...>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Blob as NodeBlob } from 'node:buffer';
import { loadPdfNode } from './helpers/pdfNode';
import { convertPdf } from '../convert/pdf/convert';
import { convertDocx } from '../convert/docx/convert';
import { documentKind, friendlyConvertError } from '../state/projectStore';

declare const process: { argv: string[] };
const [out, ...files] = process.argv.slice(2);
for (const file of files) {
  const name = file.split('/').pop()!;
  const bytes = new Uint8Array(readFileSync(file));
  const kind = await documentKind(new NodeBlob([bytes]) as unknown as Blob, name);
  const t0 = Date.now();
  try {
    if (kind !== 'pdf' && kind !== 'docx') throw Object.assign(new Error(kind === 'doc' ? 'old .doc' : 'unsupported'), { name: 'Unsupported' });
    const res = kind === 'pdf'
      ? await (async () => { const { pdfjs, doc, renderer } = await loadPdfNode(bytes); return convertPdf(pdfjs, doc, renderer, { name, dpi: 110 }); })()
      : await convertDocx(new NodeBlob([bytes]) as unknown as Blob, { name });
    const dir = join(out, name.replace(/\W/g, '_'));
    for (const f of res.files) {
      const p = join(dir, f.path);
      mkdirSync(p.split('/').slice(0, -1).join('/'), { recursive: true });
      writeFileSync(p, typeof f.data === 'string' ? f.data : f.data);
    }
    console.log(JSON.stringify({ file: name, ok: true, dir, ms: Date.now() - t0, notes: res.report.notes }));
  } catch (err) {
    console.log(JSON.stringify({ file: name, ok: false, kind, raw: String((err as Error)?.stack ?? err).split('\n').slice(0, 3).join(' | '), message: friendlyConvertError(err, kind === 'docx' ? 'docx' : 'pdf') }));
  }
}

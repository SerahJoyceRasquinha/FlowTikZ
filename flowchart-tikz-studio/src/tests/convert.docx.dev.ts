// Dev runner: vite-node src/tests/convert.docx.dev.ts <docx> <outdir>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { convertDocx } from '../convert/docx/convert';
declare const process: { argv: string[] };
const [file, out] = process.argv.slice(2);
const res = await convertDocx(new Blob([readFileSync(file)]), { name: file.split('/').pop()! });
for (const f of res.files) {
  const p = join(out, f.path);
  mkdirSync(p.split('/').slice(0, -1).join('/'), { recursive: true });
  writeFileSync(p, typeof f.data === 'string' ? f.data : f.data);
}
console.log(JSON.stringify(res.report));

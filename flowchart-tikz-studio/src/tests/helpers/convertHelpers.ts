import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { packProject, type ConversionResult } from '../../convert/project';

export const hasTex = spawnSync('pdflatex', ['--version']).status === 0 && spawnSync('python3', ['--version']).status === 0;

/** Unzip a converted project with an independent reader and compile it twice. */
export async function compileProject(res: ConversionResult): Promise<{ ok: boolean; log: string; pages: number; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'ftz-convert-'));
  const zip = join(dir, 'p.zip');
  writeFileSync(zip, new Uint8Array(await (await packProject(res)).arrayBuffer()));
  execFileSync('python3', ['-c', 'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; z.extractall(sys.argv[2])', zip, join(dir, 'x')]);
  const cwd = join(dir, 'x');
  let ok = true;
  for (let pass = 0; pass < 2; pass++) {
    const r = spawnSync('pdflatex', ['-interaction=nonstopmode', '-halt-on-error', res.mainPath], { cwd, encoding: 'latin1', timeout: 180_000 });
    if (r.status !== 0) ok = false;
  }
  const logPath = join(cwd, res.mainPath.replace(/\.tex$/, '.log'));
  const log = existsSync(logPath) ? readFileSync(logPath, 'latin1') : '';
  const pdf = join(cwd, res.mainPath.replace(/\.tex$/, '.pdf'));
  let pages = 0;
  if (existsSync(pdf)) {
    const info = spawnSync('pdfinfo', [pdf], { encoding: 'latin1' });
    pages = Number(/Pages:\s+(\d+)/.exec(info.stdout ?? '')?.[1] ?? 0) || Number(/\/Type\s*\/Pages[\s\S]*?\/Count (\d+)/.exec(readFileSync(pdf, 'latin1'))?.[1] ?? 0);
  }
  return { ok: ok && existsSync(pdf), log, pages, dir: cwd };
}

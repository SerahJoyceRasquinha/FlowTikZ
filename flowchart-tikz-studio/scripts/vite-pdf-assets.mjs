/**
 * Serves the PDF reader's files from this app, so PDF conversion works with
 * no internet connection: the pdf.js worker, the standard fonts used by PDFs
 * that do not embed them, and the character maps for CJK text.
 *
 *   /pdfjs/pdf.worker.min.mjs
 *   /pdfjs/standard_fonts/*
 *   /pdfjs/cmaps/*
 *
 * In development they are streamed from node_modules; in a build they are
 * copied into dist/pdfjs/. Nothing is fetched from a CDN.
 */
import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);

export function pdfAssetMap() {
  const map = {};
  try {
    const dir = dirname(require.resolve('pdfjs-dist/package.json'));
    map['pdfjs/pdf.worker.min.mjs'] = join(dir, 'legacy', 'build', 'pdf.worker.min.mjs');
    for (const sub of ['standard_fonts', 'cmaps']) {
      const d = join(dir, sub);
      if (!existsSync(d)) continue;
      for (const f of readdirSync(d)) map[`pdfjs/${sub}/${f}`] = join(d, f);
    }
  } catch {
    /* pdfjs-dist not installed: PDF conversion is unavailable */
  }
  for (const [k, v] of Object.entries(map)) if (!existsSync(v)) delete map[k];
  return map;
}

const TYPES = { '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.bcmap': 'application/octet-stream' };

export function pdfAssets() {
  let map = {};
  return {
    name: 'pdf-assets',
    configResolved() {
      map = pdfAssetMap();
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = decodeURIComponent((req.url || '').split('?')[0]).replace(/^\/+/, '');
        const file = map[path];
        if (!file) return next();
        res.setHeader('content-type', TYPES[path.slice(path.lastIndexOf('.'))] || 'application/octet-stream');
        res.setHeader('cache-control', 'public, max-age=86400');
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const [fileName, file] of Object.entries(map)) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(file) });
      }
    },
  };
}

import type { Diagram } from '../model/types';
import type { PdfRenderer } from './pdf/convert';
import type { PdfjsLike, PdfPageLike } from './pdf/extract';
import type { Box } from './pdf/types';
import type { ConversionResult, ProgressFn } from './project';

/**
 * The browser side of the converters: pdf.js with its worker and fonts
 * served by this app, canvas rendering for figure snapshots, and image
 * re-encoding. Loaded only when a conversion starts.
 */

export const CONVERT_LIMITS = { maxBytes: 300 * 1024 * 1024 };

function base(): string {
  return (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || '/';
}

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

function toPng(c: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    c.toBlob(async (b) => {
      if (!b) return reject(new Error('The picture could not be encoded.'));
      resolve(new Uint8Array(await b.arrayBuffer()));
    }, 'image/png');
  });
}

/* ==================================================================== PDF */

export async function convertPdfFile(file: Blob, name: string, opts: { dpi: number; onProgress?: ProgressFn }): Promise<ConversionResult> {
  if (file.size > CONVERT_LIMITS.maxBytes) throw new Error(`This PDF is ${Math.round(file.size / 1048576)} MB; the largest that can be converted here is ${CONVERT_LIMITS.maxBytes / 1048576} MB.`);
  const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfjsLike & {
    GlobalWorkerOptions: { workerSrc: string };
    getDocument(o: Record<string, unknown>): { promise: Promise<{ numPages: number; getPage(n: number): Promise<PdfPageLike> }> };
  };
  pdfjs.GlobalWorkerOptions.workerSrc = `${base()}pdfjs/pdf.worker.min.mjs`;
  const data = new Uint8Array(await file.arrayBuffer());
  let doc;
  try {
    doc = await pdfjs.getDocument({
      data,
      standardFontDataUrl: `${base()}pdfjs/standard_fonts/`,
      cMapUrl: `${base()}pdfjs/cmaps/`,
      cMapPacked: true,
      isEvalSupported: false,
      verbosity: 0,
    }).promise;
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/password/i.test(msg)) throw new Error('This PDF is password-protected. Remove the password (print it to a new PDF) and try again.');
    throw new Error('This file could not be read as a PDF.');
  }
  const renderer: PdfRenderer = {
    async renderPage(page, scale) {
      const p = page as unknown as { getViewport(o: { scale: number }): { width: number; height: number }; render(o: Record<string, unknown>): { promise: Promise<void> } };
      const vp = p.getViewport({ scale });
      const c = canvas(vp.width, vp.height);
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      await p.render({ canvasContext: ctx, viewport: vp }).promise;
      const img = ctx.getImageData(0, 0, c.width, c.height);
      return { data: img.data, width: c.width, height: c.height };
    },
    async renderRegion(page, box: Box, scale) {
      const p = page as unknown as { getViewport(o: { scale: number }): unknown; render(o: Record<string, unknown>): { promise: Promise<void> } };
      const vp = p.getViewport({ scale });
      const c = canvas(box.w * scale, box.h * scale);
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      await p.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -box.x * scale, -box.y * scale] }).promise;
      return toPng(c);
    },
    canvas(w, h) {
      const c = canvas(w, h);
      return { ctx: c.getContext('2d', { willReadFrequently: true })!, Path2D };
    },
  };
  const { convertPdf } = await import('./pdf/convert');
  return convertPdf(pdfjs, doc, renderer, { name, dpi: opts.dpi, onProgress: opts.onProgress });
}

/* =================================================================== Word */

/** GIF, BMP, TIFF, WebP and SVG pictures re-encoded as PNG at their own size. */
async function convertImage(bytes: Uint8Array, ext: string): Promise<Uint8Array | null> {
  const type = ext === 'svg' ? 'image/svg+xml' : ext === 'gif' ? 'image/gif' : ext === 'bmp' ? 'image/bmp' : ext === 'webp' ? 'image/webp' : /tiff?/.test(ext) ? 'image/tiff' : '';
  if (!type) return null;
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('decode'));
      img.src = url;
    });
    // Vector pictures are rendered at print resolution.
    const k = ext === 'svg' ? 4 : 1;
    const c = canvas((img.naturalWidth || 800) * k, (img.naturalHeight || 600) * k);
    const ctx = c.getContext('2d')!;
    if (ext !== 'svg') ctx.drawImage(img, 0, 0);
    else ctx.drawImage(img, 0, 0, c.width, c.height);
    return await toPng(c);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A chart or drawing rendered by the canvas's own renderers, at 4x (about 300 dpi). */
async function rasterizeDiagram(d: Diagram, wPt: number): Promise<Uint8Array | null> {
  try {
    const [{ renderToStaticMarkup }, React, { DiagramPicture }] = await Promise.all([
      import('react-dom/server'),
      import('react'),
      import('../components/project/DiagramPicture'),
    ]);
    const pxPerCm = 28.3464567 * (96 / 72);
    const markup = renderToStaticMarkup(React.createElement(DiagramPicture, { diagram: d, pxPerCm, maxWidthPx: 1e6 }));
    const svg = markup.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    const wPx = Number(/width="([\d.]+)"/.exec(svg)?.[1] ?? wPt);
    const hPx = Number(/height="([\d.]+)"/.exec(svg)?.[1] ?? wPt * 0.6);
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('svg'));
        img.src = url;
      });
      const k = 4;
      const c = canvas(wPx * k, hPx * k);
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      return await toPng(c);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

export async function convertDocxFile(file: Blob, name: string, opts: { vectorFigures: boolean; onProgress?: ProgressFn }): Promise<ConversionResult> {
  if (file.size > CONVERT_LIMITS.maxBytes) throw new Error(`This document is ${Math.round(file.size / 1048576)} MB; the largest that can be converted here is ${CONVERT_LIMITS.maxBytes / 1048576} MB.`);
  const { convertDocx } = await import('./docx/convert');
  return convertDocx(file, { name, vectorFigures: opts.vectorFigures, rasterizeDiagram: (d, w) => rasterizeDiagram(d, w), convertImage, onProgress: opts.onProgress });
}

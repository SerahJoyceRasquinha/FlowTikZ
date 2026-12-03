/**
 * pdf.js under Node for the converter tests: the legacy build, with the
 * canvas implementation pdf.js ships for Node.
 */
import type { PdfRenderer } from '../../convert/pdf/convert';
import type { PdfjsLike, PdfPageLike } from '../../convert/pdf/extract';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export async function loadPdfNode(bytes: Uint8Array): Promise<{ pdfjs: PdfjsLike; doc: Any; renderer: PdfRenderer }> {
  const pdfjs: Any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc: Any = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 }).promise;
  const factory = doc.canvasFactory;
  const napi: Any = await import('@napi-rs/canvas');
  const renderer: PdfRenderer = {
    async renderPage(page: PdfPageLike, scale: number) {
      const p = page as Any;
      const vp = p.getViewport({ scale });
      const w = Math.ceil(vp.width);
      const h = Math.ceil(vp.height);
      const { canvas, context } = factory.create(w, h);
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, w, h);
      await p.render({ canvasContext: context, viewport: vp }).promise;
      const img = context.getImageData(0, 0, w, h);
      factory.destroy({ canvas, context });
      return { data: img.data, width: w, height: h };
    },
    async renderRegion(page: PdfPageLike, box, scale: number) {
      const p = page as Any;
      const vp = p.getViewport({ scale });
      const w = Math.max(1, Math.ceil(box.w * scale));
      const h = Math.max(1, Math.ceil(box.h * scale));
      const { canvas, context } = factory.create(w, h);
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, w, h);
      await p.render({ canvasContext: context, viewport: vp, transform: [1, 0, 0, 1, -box.x * scale, -box.y * scale] }).promise;
      const png: Uint8Array = canvas.toBuffer('image/png');
      return new Uint8Array(png);
    },
    canvas(w: number, h: number) {
      const c = napi.createCanvas(Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h)));
      return { ctx: c.getContext('2d') as Any, Path2D: napi.Path2D as Any };
    },
  };
  return { pdfjs, doc, renderer };
}

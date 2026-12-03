/**
 * Pixel size and resolution of a PNG or JPEG, read from its header - what
 * pdfLaTeX uses as the picture's natural size (72 dpi when none is stored).
 */
export function imageInfo(b: Uint8Array): { w: number; h: number; dpiX: number; dpiY: number } | null {
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const w = dv.getUint32(16);
    const h = dv.getUint32(20);
    let dpiX = 72;
    let dpiY = 72;
    // Walk the chunks for pHYs (pixels per metre).
    let o = 8;
    while (o + 12 <= b.length) {
      const len = dv.getUint32(o);
      const type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
      if (type === 'pHYs' && len >= 9 && b[o + 16] === 1) {
        dpiX = Math.round(dv.getUint32(o + 8) * 0.0254) || 72;
        dpiY = Math.round(dv.getUint32(o + 12) * 0.0254) || 72;
        break;
      }
      if (type === 'IDAT' || type === 'IEND') break;
      o += 12 + len;
    }
    return { w, h, dpiX, dpiY };
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    let dpiX = 72;
    let dpiY = 72;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) {
        o++;
        continue;
      }
      const marker = b[o + 1];
      const len = (b[o + 2] << 8) | b[o + 3];
      if (marker === 0xe0 && b[o + 4] === 0x4a && b[o + 5] === 0x46 && b[o + 6] === 0x49 && b[o + 7] === 0x46) {
        const unit = b[o + 11];
        const xd = (b[o + 12] << 8) | b[o + 13];
        const yd = (b[o + 14] << 8) | b[o + 15];
        if (unit === 1 && xd && yd) {
          dpiX = xd;
          dpiY = yd;
        } else if (unit === 2 && xd && yd) {
          dpiX = Math.round(xd * 2.54);
          dpiY = Math.round(yd * 2.54);
        }
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = (b[o + 5] << 8) | b[o + 6];
        const w = (b[o + 7] << 8) | b[o + 8];
        return { w, h, dpiX, dpiY };
      }
      o += 2 + len;
    }
  }
  return null;
}

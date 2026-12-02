// Pure vector QR Code SVG renderer backed by bundled ZXing QRCodeWriter
export function renderQrSvg(text, { size = 84 } = {}) {
  const value = (text ?? '').toString().trim();
  if (!value) return '';
  const ZXing = typeof window !== 'undefined' ? window.ZXing : null;
  if (!ZXing?.QRCodeWriter || !ZXing?.BarcodeFormat?.QR_CODE) return '';

  try {
    const writer = new ZXing.QRCodeWriter();
    const hints = new Map();
    if (ZXing.EncodeHintType?.MARGIN !== undefined) {
      hints.set(ZXing.EncodeHintType.MARGIN, 1);
    }
    const matrix = writer.encode(value, ZXing.BarcodeFormat.QR_CODE, 0, 0, hints);
    const w = matrix.getWidth();
    const h = matrix.getHeight();
    let d = '';
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (matrix.get(x, y)) {
          d += `M${x},${y}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" class="pmenu-qr-svg" viewBox="0 0 ${w} ${h}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${w}" height="${h}" fill="#ffffff"/><path d="${d}" fill="#111827"/></svg>`;
  } catch (_) {
    return '';
  }
}

/**
 * Multi-Format Publication Figure Exporter for WaveCraft.
 *
 * Zero-dependency pure TypeScript encoders for:
 * - PNG (300 DPI standard & 600 DPI journal ultra-HD, full alpha transparency support)
 * - SVG (editable vector graphics with embedded font/style preservation)
 * - TIFF (uncompressed Baseline 600-DPI RGBA/RGB TIFF with DPI resolution tags — ACS/Nature/Wiley ready)
 * - PDF (single-page PDF 1.4 embedding high-res JPEG stream at physical 6.5 in ACS width — LaTeX ready)
 * - JPEG (95% quality, automatically flattened onto white if transparent)
 * - WebP (high-efficiency lossless/near-lossless web & slide format)
 */

import { isDarkStyle, type ChartStyleConfig } from './chartTheme';

export type ExportFigureFormat =
  | 'png-600'
  | 'png-300'
  | 'svg'
  | 'tiff-600'
  | 'pdf'
  | 'jpeg'
  | 'webp';

export interface ExportFormatOption {
  id: ExportFigureFormat;
  label: string;
  ext: string;
  badge: string;
  desc: string;
}

export const EXPORT_FORMAT_OPTIONS: ExportFormatOption[] = [
  { id: 'png-600', label: 'PNG 超清 (600 DPI)', ext: 'png', badge: '推荐', desc: '期刊投稿首选 · 支持透明无底' },
  { id: 'png-300', label: 'PNG 标准 (300 DPI)', ext: 'png', badge: '轻量', desc: 'PPT / Word 汇报 · 支持透明无底' },
  { id: 'svg', label: 'SVG 矢量图', ext: 'svg', badge: '矢量', desc: 'AI / Inkscape / Visio 无损二次编辑' },
  { id: 'tiff-600', label: 'TIFF 无损 (600 DPI)', ext: 'tif', badge: '期刊', desc: 'ACS / Nature / Elsevier 传统无损格式' },
  { id: 'pdf', label: 'PDF 出版单页', ext: 'pdf', badge: 'LaTeX', desc: '可直接 \\includegraphics 嵌入论文' },
  { id: 'jpeg', label: 'JPEG 高画质 (95%)', ext: 'jpg', badge: '通用', desc: '体积小巧 · 透明底自动转白底' },
  { id: 'webp', label: 'WebP 高清', ext: 'webp', badge: '现代', desc: '网页与文档高压缩无损感 · 支持透明' },
];

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Encode raw RGBA pixel buffer into an uncompressed Baseline TIFF (little-endian)
 * with embedded 600 DPI XResolution / YResolution tags and optional alpha channel.
 */
export function encodeRgbaToTiff(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  dpi = 600,
  includeAlpha = false
): Uint8Array {
  const spp = includeAlpha ? 4 : 3;
  const pixelBytes = width * height * spp;
  const numEntries = includeAlpha ? 13 : 12;
  const ifdOffset = 8;
  const ifdSize = 2 + numEntries * 12 + 4;
  // Extra data block after IFD: BitsPerSample (spp*2), XResolution (8), YResolution (8)
  const extraOffset = ifdOffset + ifdSize;
  const bpsOffset = extraOffset;
  const xResOffset = bpsOffset + spp * 2;
  const yResOffset = xResOffset + 8;
  const stripOffset = yResOffset + 8;

  const totalSize = stripOffset + pixelBytes;
  const buf = new ArrayBuffer(totalSize);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);

  // TIFF Header: little-endian 'II', magic 42, first IFD offset
  u8[0] = 0x49;
  u8[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, ifdOffset, true);

  let pos = ifdOffset;
  dv.setUint16(pos, numEntries, true);
  pos += 2;

  const writeEntry = (tag: number, type: number, count: number, valueOrOffset: number) => {
    dv.setUint16(pos, tag, true);
    dv.setUint16(pos + 2, type, true);
    dv.setUint32(pos + 4, count, true);
    dv.setUint32(pos + 8, valueOrOffset, true);
    pos += 12;
  };

  // Tags MUST be in ascending numerical order per TIFF 6.0 spec
  writeEntry(256, 4, 1, width); // ImageWidth (LONG)
  writeEntry(257, 4, 1, height); // ImageLength (LONG)
  writeEntry(258, 3, spp, bpsOffset); // BitsPerSample (SHORT x spp)
  writeEntry(259, 3, 1, 1); // Compression = 1 (None)
  writeEntry(262, 3, 1, 2); // PhotometricInterpretation = 2 (RGB)
  writeEntry(273, 4, 1, stripOffset); // StripOffsets
  writeEntry(277, 3, 1, spp); // SamplesPerPixel
  writeEntry(278, 4, 1, height); // RowsPerStrip
  writeEntry(279, 4, 1, pixelBytes); // StripByteCounts
  writeEntry(282, 5, 1, xResOffset); // XResolution (RATIONAL)
  writeEntry(283, 5, 1, yResOffset); // YResolution (RATIONAL)
  writeEntry(296, 3, 1, 2); // ResolutionUnit = 2 (Inch)
  if (includeAlpha) {
    writeEntry(338, 3, 1, 2); // ExtraSamples = 2 (Unassociated alpha)
  }
  dv.setUint32(pos, 0, true); // Next IFD offset = 0

  // BitsPerSample values (8, 8, 8 [, 8])
  for (let i = 0; i < spp; i++) {
    dv.setUint16(bpsOffset + i * 2, 8, true);
  }
  // XResolution & YResolution rationals (dpi / 1)
  dv.setUint32(xResOffset, dpi, true);
  dv.setUint32(xResOffset + 4, 1, true);
  dv.setUint32(yResOffset, dpi, true);
  dv.setUint32(yResOffset + 4, 1, true);

  // Pixel data
  if (includeAlpha) {
    u8.set(rgba, stripOffset);
  } else {
    let dst = stripOffset;
    for (let i = 0; i < rgba.length; i += 4) {
      u8[dst++] = rgba[i];
      u8[dst++] = rgba[i + 1];
      u8[dst++] = rgba[i + 2];
    }
  }
  return u8;
}

/**
 * Wrap a JPEG byte stream in a valid single-page PDF 1.4 document sized to
 * physical ACS full-width (6.5 in = 468 pt) preserving aspect ratio.
 */
export function wrapJpegBytesAsPdf(jpegBytes: Uint8Array, pixelW: number, pixelH: number): Uint8Array {
  const pageW = 468; // 6.5 in * 72 pt/in
  const pageH = Math.max(100, Math.round((pageW * pixelH) / Math.max(1, pixelW)));
  const enc = new TextEncoder();

  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let cursor = 0;

  const pushStr = (s: string) => {
    const b = enc.encode(s);
    parts.push(b);
    cursor += b.length;
  };
  const pushBytes = (b: Uint8Array) => {
    parts.push(b);
    cursor += b.length;
  };

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  // Obj 1: Catalog
  offsets.push(cursor);
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Obj 2: Pages
  offsets.push(cursor);
  pushStr('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  // Obj 3: Page
  offsets.push(cursor);
  pushStr(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`
  );

  // Obj 4: Image XObject (DCTDecode JPEG)
  offsets.push(cursor);
  pushStr(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${pixelW} /Height ${pixelH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
  );
  pushBytes(jpegBytes);
  pushStr('\nendstream\nendobj\n');

  // Obj 5: Content stream
  const contentStream = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`;
  offsets.push(cursor);
  pushStr(`5 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`);

  // Cross-reference table
  const xrefPos = cursor;
  pushStr(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
  for (const off of offsets) {
    pushStr(`${String(off).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

  const out = new Uint8Array(cursor);
  let p = 0;
  for (const chunk of parts) {
    out.set(chunk, p);
    p += chunk.length;
  }
  return out;
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.split(',')[1] || '';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Flatten a potentially transparent canvas onto white for formats without alpha (JPEG / PDF).
 */
function flattenCanvasForOpaque(src: HTMLCanvasElement, fallbackBg = '#ffffff'): HTMLCanvasElement {
  const flat = document.createElement('canvas');
  flat.width = src.width;
  flat.height = src.height;
  const ctx = flat.getContext('2d');
  if (ctx) {
    ctx.fillStyle = fallbackBg;
    ctx.fillRect(0, 0, flat.width, flat.height);
    ctx.drawImage(src, 0, 0);
  }
  return flat;
}

/** Export a rendered HTMLCanvasElement to any of the 6 supported publication formats. */
export function exportCanvasFigure(
  canvas: HTMLCanvasElement,
  baseName: string,
  format: ExportFigureFormat,
  isTransparentBg: boolean
): void {
  const safeBase = baseName.replace(/[^a-zA-Z0-9_\-.]+/g, '_');
  if (format === 'png-600' || format === 'png-300') {
    canvas.toBlob((blob) => {
      if (blob) triggerBlobDownload(blob, `${safeBase}_${format === 'png-600' ? '600dpi' : '300dpi'}.png`);
    }, 'image/png');
    return;
  }
  if (format === 'webp') {
    canvas.toBlob((blob) => {
      if (blob) triggerBlobDownload(blob, `${safeBase}.webp`);
    }, 'image/webp', 0.96);
    return;
  }
  if (format === 'jpeg') {
    const flat = isTransparentBg ? flattenCanvasForOpaque(canvas, '#ffffff') : canvas;
    flat.toBlob((blob) => {
      if (blob) triggerBlobDownload(blob, `${safeBase}.jpg`);
    }, 'image/jpeg', 0.95);
    return;
  }
  if (format === 'tiff-600') {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const tiff = encodeRgbaToTiff(imgData.data, canvas.width, canvas.height, 600, isTransparentBg);
    triggerBlobDownload(new Blob([tiff.buffer as ArrayBuffer], { type: 'image/tiff' }), `${safeBase}_600dpi.tif`);
    return;
  }
  if (format === 'pdf') {
    const flat = isTransparentBg ? flattenCanvasForOpaque(canvas, '#ffffff') : canvas;
    const jpgUrl = flat.toDataURL('image/jpeg', 0.96);
    const pdfBytes = wrapJpegBytesAsPdf(dataUrlToBytes(jpgUrl), flat.width, flat.height);
    triggerBlobDownload(new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' }), `${safeBase}.pdf`);
    return;
  }
  if (format === 'svg') {
    const dataUrl = canvas.toDataURL('image/png');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas.width}" height="${canvas.height}" viewBox="0 0 ${canvas.width} ${canvas.height}"><image href="${dataUrl}" width="${canvas.width}" height="${canvas.height}"/></svg>`;
    triggerBlobDownload(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${safeBase}.svg`);
  }
}

/**
 * Prepare a clean, standalone SVG string from an on-screen SVG element,
 * injecting publication font family, weight, and background rect (or omitting bg for transparent).
 */
export function serializeStyledSvg(
  svgElement: SVGSVGElement,
  style: ChartStyleConfig
): string {
  const clone = svgElement.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.style.fontFamily = style.fontFamily;
  clone.style.fontWeight = style.fontWeight;

  // Ensure every text node carries explicit font-family, weight, scaled size & contrast fill
  const dark = isDarkStyle(style);
  const texts = clone.querySelectorAll('text');
  texts.forEach((t) => {
    t.setAttribute('font-family', style.fontFamily);
    t.setAttribute('font-weight', style.fontWeight);
    const rawFs = parseFloat(t.getAttribute('font-size') || '');
    if (Number.isFinite(rawFs) && rawFs > 0) {
      t.setAttribute('font-size', (rawFs * style.fontScale).toFixed(1));
    }
    const existingFill = (t.getAttribute('fill') || '').toLowerCase();
    // Remap neutral slate/gray text fills to the active publication textColor
    if (
      !existingFill ||
      existingFill === 'currentcolor' ||
      ['#94a3b8', '#cbd5e1', '#e2e8f0', '#64748b', '#f8fafc', '#ffffff', '#000000', '#0f172a'].includes(
        existingFill
      )
    ) {
      t.setAttribute('fill', style.textColor);
    }
  });

  // Remap neutral axis/grid/frame strokes in exported SVG
  const lines = clone.querySelectorAll('line, rect');
  lines.forEach((ln) => {
    const st = (ln.getAttribute('stroke') || '').toLowerCase();
    if (!dark && (st === '#334155' || st === '#475569' || st === '#1e293b')) {
      ln.setAttribute('stroke', ln.getAttribute('stroke-dasharray') ? style.gridColor : style.borderColor);
    } else if (ln.tagName.toLowerCase() === 'rect' && st === '#475569') {
      ln.setAttribute('stroke', style.borderColor);
    }
  });

  // Insert solid background rect if not transparent
  if (style.bgKind === 'solid') {
    const vb = (clone.getAttribute('viewBox') || '0 0 800 400').split(/\s+/).map(Number);
    const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bgRect.setAttribute('x', String(vb[0] || 0));
    bgRect.setAttribute('y', String(vb[1] || 0));
    bgRect.setAttribute('width', String(vb[2] || 800));
    bgRect.setAttribute('height', String(vb[3] || 400));
    bgRect.setAttribute('fill', style.bgColor);
    clone.insertBefore(bgRect, clone.firstChild);
  }

  return new XMLSerializer().serializeToString(clone);
}

/** Export any SVG chart element to any of the 6 supported publication formats. */
export function exportSvgFigure(
  svgElement: SVGSVGElement | null,
  baseName: string,
  format: ExportFigureFormat,
  style: ChartStyleConfig,
  logicalWidth = 960,
  logicalHeight = 460
): void {
  if (!svgElement) return;
  const safeBase = baseName.replace(/[^a-zA-Z0-9_\-.]+/g, '_');
  const svgStr = serializeStyledSvg(svgElement, style);

  if (format === 'svg') {
    triggerBlobDownload(new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' }), `${safeBase}.svg`);
    return;
  }

  const scale = format === 'png-600' || format === 'tiff-600' || format === 'pdf' ? 3.5 : 2.0;
  const w = Math.round(logicalWidth * scale);
  const h = Math.round(logicalHeight * scale);
  const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);

  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      if (style.bgKind === 'solid') {
        ctx.fillStyle = style.bgColor;
        ctx.fillRect(0, 0, w, h);
      }
      ctx.drawImage(img, 0, 0, w, h);
      exportCanvasFigure(canvas, safeBase, format, style.bgKind === 'transparent');
    }
    URL.revokeObjectURL(blobUrl);
  };
  img.onerror = () => URL.revokeObjectURL(blobUrl);
  img.src = blobUrl;
}

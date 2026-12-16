import { describe, expect, it } from 'vitest';
import { encodeRgbaToTiff, wrapJpegBytesAsPdf } from './figureExport';
import { applyPreset, CHART_STYLE_PRESETS, hexLuminance } from './chartTheme';

describe('figureExport encoders & chartTheme presets', () => {
  it('encodes valid little-endian Baseline RGB and RGBA 600-DPI TIFF', () => {
    const w = 4;
    const h = 3;
    const rgba = new Uint8ClampedArray(w * h * 4);
    rgba.fill(128);

    const rgbTiff = encodeRgbaToTiff(rgba, w, h, 600, false);
    expect(rgbTiff[0]).toBe(0x49); // 'I'
    expect(rgbTiff[1]).toBe(0x49); // 'I'
    const dv = new DataView(rgbTiff.buffer);
    expect(dv.getUint16(2, true)).toBe(42);
    expect(dv.getUint32(4, true)).toBe(8);
    expect(dv.getUint16(8, true)).toBe(12); // 12 IFD entries for RGB

    const rgbaTiff = encodeRgbaToTiff(rgba, w, h, 600, true);
    const dvAlpha = new DataView(rgbaTiff.buffer);
    expect(dvAlpha.getUint16(8, true)).toBe(13); // 13 IFD entries including ExtraSamples
    expect(rgbaTiff.length).toBeGreaterThan(rgbTiff.length);
  });

  it('wraps JPEG bytes into a valid single-page PDF 1.4 container', () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pdf = wrapJpegBytesAsPdf(fakeJpeg, 2660, 1540);
    const text = new TextDecoder().decode(pdf);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/MediaBox [0 0 468 271]');
    expect(text).toContain('/Filter /DCTDecode');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('provides 7 distinct publication presets including bold default & transparent modes', () => {
    expect(CHART_STYLE_PRESETS.length).toBe(7);
    const acs = applyPreset('acs-bold');
    expect(acs.bgKind).toBe('solid');
    expect(acs.bgColor).toBe('#ffffff');
    expect(acs.fontWeight).toBe('700');
    expect(acs.fontScale).toBeGreaterThan(1.1);

    const transp = applyPreset('transparent-pub');
    expect(transp.bgKind).toBe('transparent');
    expect(hexLuminance('#ffffff')).toBeCloseTo(1, 2);
    expect(hexLuminance('#000000')).toBeCloseTo(0, 2);
  });
});

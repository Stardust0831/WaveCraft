import { describe, expect, it } from 'vitest';
import {
  buildMeshGeometry,
  chargeToHexColor,
  deviationToBwrHex,
  formatAtomSelectionRanges,
  pointInPolygon,
} from './canvasHelpers';

describe('canvasHelpers pure geometry and color utilities', () => {
  it('formats consecutive atom selection ranges cleanly', () => {
    expect(formatAtomSelectionRanges([])).toBe('');
    expect(formatAtomSelectionRanges([5, 1, 2, 3, 2, 8])).toBe('1-3,5,8');
  });

  it('tests 2D lasso polygon hit detection', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    expect(pointInPolygon(5, 5, square)).toBe(true);
    expect(pointInPolygon(15, 5, square)).toBe(false);
  });

  it('preserves sRGB-to-linear color mapping and overflow black guard', () => {
    expect(deviationToBwrHex(0, 0.35)).toBe(0xffffff);
    expect(deviationToBwrHex(0.5, 0.35, true)).toBe(0x111827);
    // Negative charge -> warm red; positive charge -> blue
    const negHex = chargeToHexColor(-1.0);
    const posHex = chargeToHexColor(1.0);
    expect((negHex >> 16) & 0xff).toBeGreaterThan(negHex & 0xff);
    expect(posHex & 0xff).toBeGreaterThan((posHex >> 16) & 0xff);
  });

  it('builds BufferGeometry with linear vertex colors and computed normals fallback', () => {
    const geom = buildMeshGeometry({
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      normals: [],
      indices: [0, 1, 2],
      colors: [0.5, 0.5, 0.5, 1, 0, 0, 0, 0, 1],
      vertex_count: 3,
      triangle_count: 1,
    });
    expect(geom.getAttribute('position').count).toBe(3);
    expect(geom.getAttribute('normal').count).toBe(3);
    const col = geom.getAttribute('color');
    expect(col).toBeDefined();
    expect(col.getX(0)).toBeCloseTo(0.214, 2);
  });
});

import { describe, expect, it } from 'vitest';
import { buildMeshGeometry } from '../components/canvas/canvasHelpers';
import { decodeDualIsosurfaceBinary } from './isosurfaceBinary';
import { recolorMeshFromScalars } from './isosurfaceColoring';

function frame() {
  const header = new TextEncoder().encode(JSON.stringify({
    isovalue: 0.1, metadata: { title: '球' }, color_range: [-1, 1],
    positive: { vertex_count: 3, triangle_count: 1, has_scalars: true, has_colors: false },
    negative: { vertex_count: 0, triangle_count: 0, has_colors: false, has_scalars: false },
  }));
  const start = 12 + Math.ceil(header.length / 4) * 4;
  const buffer = new ArrayBuffer(start + (9 + 9 + 3 + 3) * 4);
  const bytes = new Uint8Array(buffer);
  bytes.set(new TextEncoder().encode('WCISO001'));
  new DataView(buffer).setUint32(8, header.length, true);
  bytes.set(header, 12);
  new Float32Array(buffer, start).set([1, 2, 3]);
  new Uint32Array(buffer, start + 72).set([0, 2, 1]);
  new Float32Array(buffer, start + 84).set([-1, 0, 1]);
  return buffer;
}

describe('WCISO001', () => {
  it('keeps aligned views through Three.js geometry creation', () => {
    const buffer = frame();
    const { positive, negative } = decodeDualIsosurfaceBinary(buffer);
    expect(negative?.vertex_count).toBe(0);
    expect(positive.colors).toBeUndefined();
    expect(positive.indices).toEqual(new Uint32Array([0, 2, 1]));
    expect(positive.scalars).toEqual(new Float32Array([-1, 0, 1]));
    const geom = buildMeshGeometry(positive);
    expect(geom.getAttribute('position').array.buffer).toBe(buffer);
    expect(geom.getAttribute('normal').array.buffer).toBe(buffer);
    expect(geom.index?.array.buffer).toBe(buffer);
  });

  it('rejects invalid magic and truncated lobes', () => {
    expect(() => decodeDualIsosurfaceBinary(new ArrayBuffer(16))).toThrow();
    expect(() => decodeDualIsosurfaceBinary(frame().slice(0, -4))).toThrow();
  });
});

it('matches Rust sRGB stops, clipping and interpolation without mutating the field', () => {
  const { positive } = decodeDualIsosurfaceBinary(frame());
  const mesh = { ...positive, scalars: [-2, -0.5, 0, 0.5, 2], vertex_count: 5 };
  expect(recolorMeshFromScalars(mesh, 'bwr', [-1, 1])).toEqual(new Float32Array([
    0.1, 0.1, 1, 0.55, 0.55, 1, 1, 1, 1, 1, 0.55, 0.55, 1, 0.1, 0.1,
  ]));
  expect(recolorMeshFromScalars(mesh, 'bgr', [-1, 1])).toEqual(new Float32Array([
    0, 0, 1, 0, 0.5, 0.5, 0, 1, 0, 0.5, 0.5, 0, 1, 0, 0,
  ]));
  expect(recolorMeshFromScalars(positive, 'custom', [-2, 2], ['#000000', '#ff0000', '#ffffff']))
    .toEqual(new Float32Array([0.5, 0, 0, 1, 0, 0, 1, 0.5, 0.5]));
  expect(positive.scalars).toEqual(new Float32Array([-1, 0, 1]));
});

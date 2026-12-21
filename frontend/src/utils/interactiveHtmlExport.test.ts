import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportInteractiveHtml, indexSurface, type InteractiveScene } from './interactiveHtmlExport';
import type { IsosurfaceMesh } from '../types/quantum';

const triangle: IsosurfaceMesh = {
  positions: [0,0,0, 1,0,0, 0,1,0],
  normals: [0,0,1, 0,0,1, 0,0,1],
  indices: [0,1,2],
  vertex_count: 3,
  triangle_count: 1,
};
const scene: InteractiveScene = {
  title: '分子 · H',
  background: 0x070b12,
  camera: { target: [1, 2, 3], distance: 10, fov: 42, rotation: [0, 0, 0, 1] },
  atoms: [{ symbol: 'H', color: 0xffffff, radius: 0.22, position: [0, 0, 0], opacity: 1 }],
  bonds: [],
};
const surface = {
  layers: [
    { mesh: triangle, color: 0xff0000 },
    { mesh: { ...triangle, positions: triangle.positions.map(x => x + 3) }, color: 0x0000ff },
  ],
  isovalue: 0.03, opacity: 0.65, visible: true, wireframe: false,
};

async function unpack(html: string) {
  const [, encoding, text] = html.match(/data-encoding="(gzip|raw)">([^<]+)</)!;
  const packed = Uint8Array.from(atob(text), c => c.charCodeAt(0));
  const bytes = encoding === 'gzip'
    ? await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : packed.buffer;
  const length = new Uint32Array(bytes)[0];
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, length)));
  return { encoding, meta, mesh: bytes.slice(4 + Math.ceil(length / 4) * 4) };
}

describe('indexSurface', () => {
  const square = {
    ...triangle,
    positions: [...triangle.positions, 0,1,0, 1.00000001,0,0, 1,1,0],
    normals: [...triangle.normals, ...triangle.normals],
    indices: [],
    vertex_count: 6,
    triangle_count: 2,
  };

  it('welds duplicated edges while preserving winding and input arrays', () => {
    const mesh = indexSurface(square);
    expect([...mesh.indices]).toEqual([0, 1, 2, 2, 1, 3]);
    expect([...mesh.positions]).toEqual([...triangle.positions, 1,1,0]);
    expect(mesh.normals.length).toBe(12);
    expect(square.positions[12]).toBe(1.00000001);
  });

  it('respects non-sequential indices and removes unreferenced vertices', () => {
    const mesh = indexSurface({ ...square, indices: [5, 1, 3] });
    expect([...mesh.positions]).toEqual([1,1,0, 1,0,0, 0,1,0]);
    expect([...mesh.indices]).toEqual([0, 1, 2]);
  });

  it('keeps discontinuous colors and normals at shared positions', () => {
    const colors = Array(18).fill(0);
    colors[9] = 1;
    const normals = square.normals.slice();
    normals[14] = -1;
    expect(indexSurface({ ...square, normals, colors }).positions.length).toBe(18);
  });

  it('rejects broken indices and partial attributes before writing a file', () => {
    expect(() => indexSurface({ ...triangle, indices: [0, 1, 3] })).toThrow();
    expect(() => indexSurface({ ...triangle, colors: [1] })).toThrow();
    expect(() => indexSurface({ ...triangle, normals: [1] })).toThrow();
  });
});

describe('standalone export', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('round trips a molecule with no surface through native gzip', async () => {
    const { encoding, meta, mesh } = await unpack(await exportInteractiveHtml(scene));
    expect(encoding).toBe('gzip');
    expect(meta).toEqual(scene);
    expect(mesh.byteLength).toBe(0);
  });

  it('supports an empty scene and drops zero-triangle layers', async () => {
    const empty = { ...scene, atoms: [] };
    const layers = [{ mesh: { ...triangle, triangle_count: 0 }, color: 0 }];
    const { meta } = await unpack(await exportInteractiveHtml({ ...empty, surface: { ...surface, layers } }));
    expect(meta).toEqual(empty);
  });

  it('preserves both MO phases and exact typed arrays with and without gzip', async () => {
    const molecule = { ...scene, surface };
    const gzip = await unpack(await exportInteractiveHtml(molecule));
    vi.stubGlobal('CompressionStream', undefined);
    const raw = await unpack(await exportInteractiveHtml(molecule));
    expect(raw.encoding).toBe('raw');
    expect(raw.meta).toEqual(gzip.meta);
    expect(raw.mesh).toEqual(gzip.mesh);
    expect(raw.meta.surface).toMatchObject({
      isovalue: 0.03, opacity: 0.65,
      layers: surface.layers.map(({ color }) => ({ color, vertices: 3, indices: 3, mapped: false })),
    });
    for (const [i, { mesh }] of surface.layers.entries()) {
      const start = i * 84;
      expect([...new Float32Array(raw.mesh, start, 9)]).toEqual(mesh.positions);
      expect([...new Float32Array(raw.mesh, start + 36, 9)]).toEqual(mesh.normals);
      expect([...new Uint32Array(raw.mesh, start + 72, 3)]).toEqual(mesh.indices);
    }
  });

  it('quantizes ESP colors, aligns the following layer and exports both tick units', async () => {
    const colors = [-1, 0.5, 2, 0.1, 1, 0.1, 0, 0, 1];
    const layers = [{ mesh: { ...triangle, colors }, color: 0 }, surface.layers[1]];
    const legend = { range: [-0.04, 0.04] as [number, number], stops: ['blue', 'white', 'red'], esp: true };
    const { meta, mesh } = await unpack(await exportInteractiveHtml({ ...scene, surface: { ...surface, layers, legend } }));
    expect(meta.surface.legend).toEqual({
      ...legend, ticks: [['-0.040', '-25.1'], ['0.000', '0.0'], ['+0.040', '+25.1']],
    });
    expect([...new Uint8Array(mesh, 84, 9)]).toEqual([0,128,255, 26,255,26, 0,0,255]);
    expect([...new Float32Array(mesh, 96, 9)]).toEqual(layers[1].mesh.positions);
  });

  it('keeps hostile labels inside the payload and handles long uncompressed Base64', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    const title = '</script><script>alert("x")</script> & 分子'.repeat(3000);
    const atoms = [{ ...scene.atoms[0], symbol: '<img src=x onerror=alert(1)>' }];
    const html = await exportInteractiveHtml({ ...scene, atoms, title });
    expect(html).not.toContain('alert(');
    expect((await unpack(html)).meta).toEqual({ ...scene, atoms, title });
  });
});

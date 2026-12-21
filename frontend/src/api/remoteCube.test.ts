import { describe, expect, it } from 'vitest';
import { decodeSlice, decodeSurface, type PackedSlice, type PackedSurface } from './remoteCube';

async function pack(data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>) {
  const stream = new Blob([new Uint8Array(data.buffer)]).stream().pipeThrough(new CompressionStream('deflate'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return btoa(String.fromCharCode(...bytes));
}

describe('remote Cube buffers', () => {
  it('decodes a float32 slice and rejects a truncated payload', async () => {
    const slice = { width: 2, height: 1, values: await pack(new Float32Array([-0.75, 1])) } as PackedSlice;
    expect((await decodeSlice(slice)).values).toEqual([-0.75, 1]);
    await expect(decodeSlice({ ...slice, width: 3 })).rejects.toThrow('不完整');
  });

  it('preserves ESP scalars and checks unsigned indices against the vertex count', async () => {
    const xyz = await pack(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
    const positive = {
      vertex_count: 3, triangle_count: 1, positions: xyz, normals: xyz, colors: xyz,
      scalars: await pack(new Float32Array([-1, 0, 1])),
      indices: await pack(new Uint32Array([0, 2, 1])),
    };
    const surface = { positive, negative: null } as PackedSurface;
    const result = await decodeSurface(surface);
    expect(result.positive.indices).toEqual([0, 2, 1]);
    expect(result.positive.scalars).toEqual([-1, 0, 1]);
    positive.indices = await pack(new Uint32Array([0, 2, 3]));
    await expect(decodeSurface(surface)).rejects.toThrow('越界');
  });
});

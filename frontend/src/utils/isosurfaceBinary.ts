import type { DualIsosurfaceResult, IsosurfaceMesh } from '../types/quantum';

interface Lobe {
  vertex_count: number;
  triangle_count: number;
  has_colors: boolean;
  has_scalars: boolean;
}

// WCISO001 is little endian. Keep aligned views into the response for WebGL.
export function decodeDualIsosurfaceBinary(buffer: ArrayBuffer): DualIsosurfaceResult {
  const decoder = new TextDecoder();
  if (buffer.byteLength < 12 || decoder.decode(new Uint8Array(buffer, 0, 8)) !== 'WCISO001') {
    throw new Error('Invalid isosurface frame');
  }
  const size = new DataView(buffer).getUint32(8, true);
  const header = JSON.parse(decoder.decode(new Uint8Array(buffer, 12, size)));
  let offset = 12 + Math.ceil(size / 4) * 4;
  const floats = (count: number) => {
    const view = new Float32Array(buffer, offset, count);
    offset += view.byteLength;
    return view;
  };
  const lobe = ({ vertex_count: v, triangle_count: t, has_colors, has_scalars }: Lobe): IsosurfaceMesh => {
    if (!Number.isSafeInteger(v) || !Number.isSafeInteger(t) || v < 0 || t < 0) {
      throw new Error('Invalid isosurface counts');
    }
    const positions = floats(3 * v);
    const normals = floats(3 * v);
    const indices = new Uint32Array(buffer, offset, 3 * t);
    offset += indices.byteLength;
    const scalars = has_scalars ? floats(v) : undefined;
    const colors = has_colors ? floats(3 * v) : undefined;
    return { positions, normals, indices, scalars, colors, vertex_count: v, triangle_count: t };
  };
  const positive = lobe(header.positive);
  const negative = header.negative ? lobe(header.negative) : null;
  if (offset !== buffer.byteLength) throw new Error('Invalid isosurface payload length');
  return {
    positive, negative, has_negative: !!negative,
    isovalue: header.isovalue,
    metadata: header.metadata,
    color_scale: header.color_scale ?? undefined,
    color_range: header.color_range ?? undefined,
    surface_value_range: header.surface_value_range ?? undefined,
  };
}

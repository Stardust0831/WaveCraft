import type {
  Atom3D, BondLink, CubeMetadata, DualIsosurfaceResult, IsosurfaceMesh, RemoteServerProfile, Slice2DData,
} from '../types/quantum';

export type CubeRequest = Omit<RemoteServerProfile, 'name' | 'id'> & {
  remote_path: string;
  allowed_workdir?: string;
  max_dim?: number;
};
export type SlicePlane = 'xy' | 'xz' | 'yz';

export interface TransferStats {
  raw_cube_bytes: number;
  wire_bytes: number;
  compression_ratio: number;
}

export type RemoteCubeMeta = Omit<CubeMetadata, 'min_value' | 'max_value'> & TransferStats & {
  step_angstrom: [number, number, number][];
  atoms: Atom3D[];
  bonds: BondLink[];
};

type PackedMesh = Pick<IsosurfaceMesh, 'vertex_count' | 'triangle_count'> & {
  positions: string;
  normals: string;
  indices: string;
  colors?: string;
  scalars?: string;
};
export type PackedSurface = Omit<DualIsosurfaceResult, 'positive' | 'negative'> & TransferStats & {
  positive: PackedMesh;
  negative: PackedMesh | null;
  sampled_dimensions: number[];
};
export type PackedSlice = Omit<Slice2DData, 'values'> & TransferStats & { values: string };

async function unpack(encoded: string, count: number, integer = false) {
  if (!Number.isSafeInteger(count) || count < 0 || count > 1_200_000) {
    throw new Error('远程预览数据超出限制');
  }
  const compressed = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const bytes = new Uint8Array(count * 4);
  let offset = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.length) {
      await reader.cancel();
      throw new Error('远程预览数据过长');
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  if (offset !== bytes.length) throw new Error('远程预览数据不完整');
  const view = new DataView(bytes.buffer);
  return Array.from({ length: count }, (_, i) =>
    integer ? view.getUint32(i * 4, true) : view.getFloat32(i * 4, true));
}

async function decodeMesh(mesh: PackedMesh) {
  const n = mesh.vertex_count;
  const [positions, normals, indices, colors, scalars] = await Promise.all([
    unpack(mesh.positions, n * 3), unpack(mesh.normals, n * 3),
    unpack(mesh.indices, mesh.triangle_count * 3, true),
    mesh.colors && unpack(mesh.colors, n * 3),
    mesh.scalars && unpack(mesh.scalars, n),
  ]);
  if (indices.some(i => i >= n)) throw new Error('远程网格索引越界');
  return { ...mesh, positions, normals, indices, colors: colors || undefined, scalars: scalars || undefined };
}

export async function decodeSurface(data: PackedSurface) {
  const positive = await decodeMesh(data.positive);
  const negative = data.negative && await decodeMesh(data.negative);
  return { ...data, positive, negative };
}

export async function decodeSlice(data: PackedSlice) {
  return { ...data, values: await unpack(data.values, data.width * data.height) };
}

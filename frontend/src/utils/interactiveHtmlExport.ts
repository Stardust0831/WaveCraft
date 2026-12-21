/// <reference types="vite/client" />
import viewer from './interactiveViewer.html?raw';
import { buildDualUnitTicks } from './publicationExport';
import type { IsosurfaceMesh } from '../types/quantum';

type Vector = [number, number, number];

interface Instance {
  position: Vector;
  radius: number;
  color: number; // sRGB 0xRRGGBB
  opacity: number;
}

export interface InteractiveScene {
  title: string;
  background: number;
  atoms: (Instance & { symbol: string })[];
  // Capture each displayed cylinder, including multiple bonds and aromatic dashes.
  bonds: (Instance & { length: number; rotation: [number, number, number, number] })[];
  camera: { target: Vector; rotation: [number, number, number, number]; distance: number; fov: number };
  surface?: {
    layers: { mesh: IsosurfaceMesh; color: number }[];
    isovalue: number;
    opacity: number;
    visible: boolean;
    wireframe: boolean;
    legend?: { range: [number, number]; stops: string[]; esp: boolean };
  };
}

const byte = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);

export function indexSurface({ positions, normals, indices, colors }: IsosurfaceMesh) {
  const size = positions.length;
  if (size % 3 || normals.length !== size || (colors?.length && colors.length !== size) ||
      (indices.length || size / 3) % 3) {
    throw new Error('等值面数据不完整');
  }

  const points = new Float32Array(size);
  const directions = new Float32Array(size);
  const rgb = colors?.length ? new Uint8Array(size) : undefined;
  const elements = new Uint32Array(indices.length || size / 3);
  const vertices = new Map<string, number>();
  for (let i = 0; i < elements.length; i++) {
    const src = indices.length ? indices[i] : i;
    if (!Number.isInteger(src) || src < 0 || src >= size / 3) throw new Error('等值面索引越界');
    const p = src * 3;
    // Weld coincident marching-cubes edges, retaining normal and color discontinuities.
    const tuple = (a: number[]) =>
      Math.round(a[p] * 1e6) + ',' + Math.round(a[p + 1] * 1e6) + ',' + Math.round(a[p + 2] * 1e6);
    let key = tuple(positions) + ',' + tuple(normals);
    if (rgb && colors) key += ',' + byte(colors[p]) + ',' + byte(colors[p + 1]) + ',' + byte(colors[p + 2]);
    let index = vertices.get(key);
    if (index === undefined) {
      index = vertices.size;
      vertices.set(key, index);
      for (let j = 0; j < 3; j++) {
        points[index * 3 + j] = positions[p + j];
        directions[index * 3 + j] = normals[p + j];
        if (rgb && colors) rgb[index * 3 + j] = byte(colors[p + j]);
      }
    }
    elements[i] = index;
  }
  const n = vertices.size * 3;
  return {
    positions: points.subarray(0, n),
    normals: directions.subarray(0, n),
    indices: elements,
    colors: rgb?.subarray(0, n),
  };
}

function packScene({ surface, ...scene }: InteractiveScene) {
  // uint32 JSON byte count, UTF-8 JSON, then 4-byte aligned typed arrays in layer order.
  const parts: BlobPart[] = [];
  const layers = surface?.layers.filter(({ mesh }) => mesh.triangle_count > 0).map(({ mesh, color }) => {
    const { positions, normals, indices, colors } = indexSurface(mesh);
    parts.push(positions, normals, indices);
    if (colors) parts.push(colors, new Uint8Array((-colors.length) & 3));
    return { color, vertices: positions.length / 3, indices: indices.length, mapped: !!colors };
  });
  const legend = surface?.legend;
  const ticks = legend && buildDualUnitTicks(...legend.range, 'a.u.', 3)
    .map(tick => [tick.labelSecondary, tick.labelKcal]);
  const metadata = new TextEncoder().encode(JSON.stringify({
    ...scene,
    surface: layers?.length ? { ...surface, layers, legend: legend && { ...legend, ticks } } : undefined,
  }));
  return new Blob([new Uint32Array([metadata.length]), metadata, new Uint8Array((-metadata.length) & 3), ...parts]);
}

export async function exportInteractiveHtml(scene: InteractiveScene): Promise<string> {
  const payload = packScene(scene);
  const gzip = typeof CompressionStream !== 'undefined';
  const buffer = gzip
    ? await new Response(payload.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
    : await payload.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  // Encode whole triples per chunk to avoid intermediate padding and large argument lists.
  const chunks: string[] = [];
  const step = 3 * 8192;
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + step))));
  }
  // Only Base64 and a fixed encoding name enter markup. All labels use textContent in the viewer.
  return viewer.replace('__ENCODING__', gzip ? 'gzip' : 'raw').replace('__PAYLOAD__', chunks.join(''));
}

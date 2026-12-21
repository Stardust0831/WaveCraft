import * as THREE from 'three';
import type { IsosurfaceMesh } from '../../types/quantum';
import { buildMeshGeometry } from './canvasHelpers';

export const ISOSURFACE_FINISH_OPTIONS = [
  { value: 'satin', label: 'Satin' },
  { value: 'translucent_shell', label: 'Shell' },
  { value: 'chalk', label: 'Chalk' },
  { value: 'unlit', label: 'Unlit' },
] as const;
export type IsosurfaceFinish = typeof ISOSURFACE_FINISH_OPTIONS[number]['value'];
export const MAX_SEPARATED_LOBES = 64;

export function splitShellOpacity(opacity: number): number {
  return 1 - Math.sqrt(1 - THREE.MathUtils.clamp(opacity || 0, 0, 1));
}

export interface LobeRange {
  start: number;
  count: number;
  center: [number, number, number];
}

export function splitMeshIntoLobes(mesh: IsosurfaceMesh, maxLobes = MAX_SEPARATED_LOBES) {
  const { positions, indices } = mesh;
  const triangles = indices.length / 3;
  const parent = new Uint32Array(triangles);
  const rank = new Uint8Array(triangles);
  function root(i: number): number {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }

  // Marching cubes duplicates vertices. Weld at 1e-4 Å for connectivity only.
  const owners = new Map<string, number>();
  let components = triangles;
  for (let t = 0; t < triangles; t++) {
    parent[t] = t;
    for (let i = 3 * t; i < 3 * t + 3; i++) {
      const p = indices[i] * 3;
      const key = `${Math.round(positions[p] * 1e4)},${Math.round(positions[p + 1] * 1e4)},${Math.round(positions[p + 2] * 1e4)}`;
      const owner = owners.get(key);
      if (owner === undefined) {
        owners.set(key, i);
        continue;
      }
      let a = root(t);
      let b = root(Math.floor(owner / 3));
      if (a === b) continue;
      if (rank[a] < rank[b]) [a, b] = [b, a];
      parent[b] = a;
      if (rank[a] === rank[b]) rank[a]++;
      components--;
    }
  }

  const truncated = components > maxLobes;
  const groups = new Map<number, LobeRange>();
  for (let t = 0; t < triangles; t++) {
    const id = truncated ? 0 : root(t);
    parent[t] = id;
    if (!groups.has(id)) groups.set(id, { start: 0, count: 0, center: [0, 0, 0] });
    groups.get(id)!.count += 3;
  }
  // Average distinct geometric vertices, independent of triangle valence.
  const sizes = new Map<number, number>();
  for (const i of owners.values()) {
    const id = parent[Math.floor(i / 3)];
    const center = groups.get(id)!.center;
    const p = 3 * indices[i];
    for (let k = 0; k < 3; k++) center[k] += positions[p + k];
    sizes.set(id, (sizes.get(id) ?? 0) + 1);
  }
  let start = 0;
  for (const [id, lobe] of groups) {
    for (let k = 0; k < 3; k++) lobe.center[k] /= sizes.get(id)!;
    lobe.start = start;
    start += lobe.count;
    lobe.count = 0;
  }
  const reordered = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i += 3) {
    const lobe = groups.get(parent[i / 3])!;
    for (let k = 0; k < 3; k++) reordered[lobe.start + lobe.count++] = indices[i + k];
  }
  return { indices: reordered, lobes: [...groups.values()], truncated };
}

interface SurfaceOptions {
  finish: IsosurfaceFinish;
  colorHex: number;
  opacity: number;
  wireframe: boolean;
}

export function createIsosurfaceMaterial({
  finish, colorHex, hasVertexColors, opacity, side, wireframe, depthWrite,
}: SurfaceOptions & { hasVertexColors: boolean; side: THREE.Side; depthWrite: boolean }): THREE.Material {
  const common = {
    color: hasVertexColors ? 0xffffff : colorHex,
    vertexColors: hasVertexColors,
    toneMapped: false,
    transparent: !depthWrite,
    opacity, side, wireframe, depthWrite,
  };
  if (finish === 'unlit') return new THREE.MeshBasicMaterial(common);
  if (finish === 'chalk') return new THREE.MeshStandardMaterial({ ...common, roughness: 0.92 });
  const shell = finish === 'translucent_shell';
  const material = new THREE.MeshPhysicalMaterial({
    ...common, roughness: shell ? 0.23 : 0.32, metalness: 0,
    clearcoat: shell ? 0.4 : 0.15, clearcoatRoughness: shell ? 0.2 : 0.35,
  });
  if (shell) {
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
        float rim = pow(1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0), 2.0);
        outgoingLight *= 1.0 - 0.32 * rim;
        diffuseColor.a += diffuseColor.a * (1.0 - diffuseColor.a) * (1.8 * rim - 0.55);
        #include <opaque_fragment>
      `);
    };
  }
  return material;
}

export interface TranslucentLobe {
  center: THREE.Vector3;
  backMesh: THREE.Mesh;
  frontMesh: THREE.Mesh;
}

export function orderLobes(lobes: TranslucentLobe[], direction: THREE.Vector3) {
  lobes.sort((a, b) => b.center.dot(direction) - a.center.dot(direction));
  lobes.forEach(({ backMesh, frontMesh }, i) => {
    backMesh.renderOrder = 10 + 2 * i;
    frontMesh.renderOrder = backMesh.renderOrder + 1;
  });
}

// Results are immutable backend payloads. Release the split when a phase is replaced.
const splits = new WeakMap<IsosurfaceMesh, ReturnType<typeof splitMeshIntoLobes>>();

export function addIsosurfacePhase(
  group: THREE.Group, mesh: IsosurfaceMesh, origin: THREE.Vector3,
  options: SurfaceOptions, lobes: TranslucentLobe[],
) {
  const { opacity, wireframe } = options;
  const depthWrite = opacity >= 0.99 || wireframe;
  let split;
  if (!depthWrite) {
    split = splits.get(mesh) ?? splitMeshIntoLobes(mesh);
    splits.set(mesh, split);
  }
  const geometry = buildMeshGeometry(mesh, split?.indices);
  const material = (side: THREE.Side) => createIsosurfaceMaterial({
    ...options, side, depthWrite, hasVertexColors: geometry.hasAttribute('color'),
    opacity: depthWrite ? 1 : splitShellOpacity(opacity),
  });
  function add(view: THREE.BufferGeometry, mat: THREE.Material) {
    const surface = new THREE.Mesh(view, mat);
    surface.position.copy(origin).negate();
    group.add(surface);
    return surface;
  }
  if (!split) {
    add(geometry, material(wireframe ? THREE.DoubleSide : THREE.FrontSide)).renderOrder = 2;
    return;
  }
  const back = material(THREE.BackSide);
  const front = material(THREE.FrontSide);
  geometry.computeBoundingSphere();
  for (const range of split.lobes) {
    const view = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geometry.attributes)) view.setAttribute(name, attribute);
    view.setIndex(geometry.index);
    view.boundingSphere = geometry.boundingSphere;
    view.setDrawRange(range.start, range.count);
    lobes.push({
      center: new THREE.Vector3(...range.center).sub(origin),
      backMesh: add(view, back),
      frontMesh: add(view, front),
    });
  }
}

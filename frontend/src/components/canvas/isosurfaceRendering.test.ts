import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  addIsosurfacePhase, createIsosurfaceMaterial, ISOSURFACE_FINISH_OPTIONS,
  orderLobes, splitMeshIntoLobes, splitShellOpacity, type TranslucentLobe,
} from './isosurfaceRendering';

function mesh(...triangles: number[][]) {
  const positions = triangles.flat();
  const indices = Array.from({ length: positions.length / 3 }, (_, i) => i);
  return { positions, indices, normals: [], triangle_count: triangles.length, vertex_count: indices.length };
}

const triangle = (x: number) => [x, 0, 0, x + 1, 0, 0, x, 1, 0];
const options = { colorHex: 0x0ea5e9, opacity: 0.62, wireframe: false, finish: 'satin' as const };

describe('isosurface rendering', () => {
  it('composes two layers to the requested opacity and clamps invalid inputs', () => {
    for (const opacity of [0, 0.01, 0.62, 0.99, 1]) {
      expect(1 - (1 - splitShellOpacity(opacity)) ** 2).toBeCloseTo(opacity, 12);
    }
    expect(splitShellOpacity(-1)).toBe(0);
    expect(splitShellOpacity(NaN)).toBe(0);
    expect(splitShellOpacity(2)).toBe(1);
  });

  it('welds duplicated vertices and packs interleaved triangles without changing winding', () => {
    const input = mesh(triangle(0), triangle(5), [1.00001, 0, 0, 1, 1, 0, 0, 1, 0]);
    const { indices, lobes } = splitMeshIntoLobes(input);
    expect([...indices]).toEqual([0, 1, 2, 6, 7, 8, 3, 4, 5]);
    expect(lobes).toEqual([
      { start: 0, count: 6, center: [0.5, 0.5, 0] },
      { start: 6, count: 3, center: [16 / 3, 1 / 3, 0] },
    ]);
  });

  it('applies the cap after connecting triangles and handles an empty mesh', () => {
    const phases = Array.from({ length: 64 }, (_, i) => triangle(i * 3));
    expect(splitMeshIntoLobes(mesh()).lobes).toEqual([]);
    expect(splitMeshIntoLobes(mesh(...phases, triangle(1))).lobes).toHaveLength(64);
    const result = splitMeshIntoLobes(mesh(...phases, triangle(500)));
    expect(result.truncated).toBe(true);
    expect(result.lobes).toMatchObject([{ start: 0, count: 195 }]);
  });

  it.each(ISOSURFACE_FINISH_OPTIONS)('preserves vertex colors with $label', ({ value: finish }) => {
    const mat = createIsosurfaceMaterial({
      ...options, finish, side: THREE.FrontSide, depthWrite: true, hasVertexColors: true,
    });
    expect(mat.toneMapped).toBe(false);
    expect(mat.vertexColors).toBe(true);
    if (finish === 'chalk') expect(mat).toBeInstanceOf(THREE.MeshLambertMaterial);
    else if (finish === 'translucent_shell') {
      expect(mat).toBeInstanceOf(THREE.MeshPhysicalMaterial);
      expect(mat).toMatchObject({ roughness: 0.38, metalness: 0, clearcoat: 0, specularIntensity: 0.5 });
    } else expect(mat).toBeInstanceOf(THREE.MeshBasicMaterial);
  });

  it('switches solid-color satin to shell shading only for transparent phases', () => {
    const base = { ...options, side: THREE.FrontSide, hasVertexColors: false };
    const solid = createIsosurfaceMaterial({ ...base, depthWrite: true, opacity: 1 });
    expect(solid).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(solid).toMatchObject({ roughness: 0.4, metalness: 0 });
    const shell = createIsosurfaceMaterial({ ...base, depthWrite: false });
    expect(shell).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(shell).toMatchObject({ roughness: 0.38 });
  });

  it('separates shader variants while reusing programs across opacity changes', () => {
    const keys = new Set<string>();
    for (const finish of ['satin', 'translucent_shell'] as const) {
      for (const side of [THREE.FrontSide, THREE.BackSide] as const) {
        for (const depthWrite of [true, false]) {
          const base = { ...options, finish, side, depthWrite, hasVertexColors: true };
          const key = createIsosurfaceMaterial(base).customProgramCacheKey();
          expect(keys.has(key)).toBe(false);
          keys.add(key);
          expect(createIsosurfaceMaterial({ ...base, opacity: 0.5 }).customProgramCacheKey()).toBe(key);
        }
      }
    }
  });

  it('shares buffers and reverses both phases together when the camera turns', () => {
    const group = new THREE.Group();
    const lobes: TranslucentLobe[] = [];
    const origin = new THREE.Vector3(1, 0, 0);
    addIsosurfacePhase(group, mesh(triangle(0), triangle(8)), origin, options, lobes);
    addIsosurfacePhase(group, mesh(triangle(4)), origin, options, lobes);
    const [near, far, middle] = lobes;
    expect(group.children).toHaveLength(6);
    expect(near.backMesh.geometry.index).toBe(far.backMesh.geometry.index);
    expect(near.backMesh.geometry.attributes.position).toBe(far.frontMesh.geometry.attributes.position);
    expect(far.frontMesh.geometry.drawRange).toEqual({ start: 3, count: 3 });
    expect(near.backMesh.material).toMatchObject({ depthWrite: false, side: THREE.BackSide });
    expect(near.frontMesh.material).toMatchObject({ depthWrite: false, side: THREE.FrontSide });
    for (const sign of [1, -1]) {
      orderLobes(lobes, new THREE.Vector3(sign, 0, 0));
      const expected = sign > 0 ? [far, middle, near] : [near, middle, far];
      expect(expected.flatMap(l => [l.backMesh.renderOrder, l.frontMesh.renderOrder]))
        .toEqual([10, 11, 12, 13, 14, 15]);
    }
  });

  it('uses one depth-writing mesh for opaque and wireframe phases', () => {
    for (const wireframe of [true, false]) {
      const group = new THREE.Group();
      addIsosurfacePhase(group, mesh(triangle(0), triangle(5)), new THREE.Vector3(),
        { ...options, wireframe, opacity: wireframe ? 0.4 : 1 }, []);
      expect(group.children).toHaveLength(1);
      expect(group.children[0]).toMatchObject({
        renderOrder: 2, material: { depthWrite: true, transparent: false, wireframe },
      });
    }
  });
});

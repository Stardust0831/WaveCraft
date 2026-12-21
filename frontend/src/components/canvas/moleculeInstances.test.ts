import * as THREE from 'three';
import { expect, it } from 'vitest';
import { batchOpaque, createMoleculeTransforms, disposeObject } from './moleculeInstances';

it('keeps opaque and individual atoms connected while vibrating and resetting', () => {
  const group = new THREE.Group();
  const selected = new THREE.Mesh();
  const atoms = [0, 1].map(i => ({
    index: i + 10, color: 0xff0000, radius: 0.5, dispIndex: i,
    base: new THREE.Vector3(i * 2, 0, 0), position: new THREE.Vector3(),
    mesh: i === 1 ? selected : undefined,
  }));
  const bonds = [{
    idx1: 0, idx2: 1, offset: 0.1, dashFrac: 0.25, lenScale: 0.5, radius: 0.1, color: 0xffffff,
  }];
  const spheres = batchOpaque(group, new THREE.SphereGeometry(), {}, atoms)!;
  const cylinders = batchOpaque(group, new THREE.CylinderGeometry(), {}, bonds)!;
  const update = createMoleculeTransforms(atoms, bonds, spheres, cylinders);
  const matrix = new THREE.Matrix4();
  expect(spheres.count).toBe(1);
  update({
    index: 1, label: '', frequency_cm1: 30, is_imaginary: false,
    displacements: [[-1, 0, 0], [1, 0, 0]],
  }, 1);
  spheres.getMatrixAt(0, matrix);
  expect(matrix.elements[12]).toBe(-1);
  expect(selected.position.x).toBe(3);
  cylinders.getMatrixAt(0, matrix);
  expect(matrix.elements[12]).toBe(2);
  expect(matrix.elements[13]).toBeCloseTo(-0.1);
  update(null, 0);
  cylinders.getMatrixAt(0, matrix);
  expect(matrix.elements[12]).toBe(1.5);
  expect(selected.position.x).toBe(2);
  disposeObject(group);
});

import * as THREE from 'three';
import type { VibrationalMode } from '../../types/quantum';

interface Primitive {
  color: number;
  radius: number;
  mesh?: THREE.Mesh;
}

export interface AtomInstance extends Primitive {
  index: number;
  base: THREE.Vector3;
  position: THREE.Vector3;
  dispIndex: number;
  ring?: THREE.Mesh;
  outline?: THREE.Mesh;
}

export interface BondInstance extends Primitive {
  idx1: number;
  idx2: number;
  offset: number;
  dashFrac: number;
  lenScale: number;
}

// Exceptional materials (selection, translucency, outlines) keep individual meshes.
export function batchOpaque(
  group: THREE.Group,
  geometry: THREE.BufferGeometry,
  finish: THREE.MeshStandardMaterialParameters,
  items: Primitive[],
) {
  const opaque = items.filter(item => !item.mesh);
  if (!opaque.length) return;
  const material = new THREE.MeshStandardMaterial({ ...finish, color: 0xffffff });
  const batch = new THREE.InstancedMesh(geometry, material, opaque.length);
  const color = new THREE.Color();
  opaque.forEach((item, i) => batch.setColorAt(i, color.setHex(item.color)));
  group.add(batch);
  return batch;
}

export function createMoleculeTransforms(
  atoms: AtomInstance[],
  bonds: BondInstance[],
  spheres?: THREE.InstancedMesh,
  cylinders?: THREE.InstancedMesh,
) {
  const transform = new THREE.Object3D();
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const perp = new THREE.Vector3();
  const ref = new THREE.Vector3();
  const batches = [spheres, cylinders];

  return (mode: VibrationalMode | null, scale: number) => {
    let sphere = 0;
    transform.quaternion.identity();
    for (const atom of atoms) {
      const { position, base, mesh, radius } = atom;
      const d = mode?.displacements[atom.dispIndex];
      if (d) position.set(base.x + d[0] * scale, base.y + d[1] * scale, base.z + d[2] * scale);
      else position.copy(base);
      atom.ring?.position.copy(position);
      atom.outline?.position.copy(position);
      if (mesh) {
        mesh.position.copy(position);
        mesh.scale.setScalar(radius);
      } else {
        transform.position.copy(position);
        transform.scale.setScalar(radius);
        transform.updateMatrix();
        spheres!.setMatrixAt(sphere++, transform.matrix);
      }
    }

    let cylinder = 0;
    for (const bond of bonds) {
      const { idx1, idx2, radius, offset, dashFrac, lenScale, mesh } = bond;
      const a = atoms[idx1].position;
      const b = atoms[idx2].position;
      dir.subVectors(b, a);
      const len = dir.length();
      dir.normalize();
      const target = mesh ?? transform;
      target.quaternion.setFromUnitVectors(up, dir);
      target.position.lerpVectors(a, b, 0.5 + dashFrac);
      if (offset) {
        if (Math.abs(dir.z) < 0.9) ref.set(0, 0, 1);
        else ref.set(1, 0, 0);
        target.position.addScaledVector(perp.crossVectors(dir, ref).normalize(), offset);
      }
      target.scale.set(radius, len * lenScale, radius);
      if (!mesh) {
        transform.updateMatrix();
        cylinders!.setMatrixAt(cylinder++, transform.matrix);
      }
    }
    for (const batch of batches) {
      if (!batch) continue;
      batch.instanceMatrix.needsUpdate = true;
      batch.boundingSphere = null;
    }
  };
}

export function disposeObject(root: THREE.Object3D) {
  const resources = new Set<{ dispose(): void }>();
  root.traverse(obj => {
    if (obj instanceof THREE.InstancedMesh) resources.add(obj);
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Sprite || obj instanceof THREE.Points) {
      resources.add(obj.geometry);
      for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        if (material.map) resources.add(material.map);
        resources.add(material);
      }
    }
  });
  resources.forEach(resource => resource.dispose());
}

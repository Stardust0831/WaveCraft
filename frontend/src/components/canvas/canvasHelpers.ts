import * as THREE from 'three';
import type { IsosurfaceMesh } from '../../types/quantum';

export interface CustomColorScaleConfig {
  min: number;
  max: number;
  low: string;
  mid: string;
  high: string;
}

export interface DipoleArrowStyleConfig {
  color: string;
  scale: number;
  shaftRadius: number;
  headRadius: number;
  headLengthRatio: number;
  originMode: 'centroid' | 'origin';
  showLabel: boolean;
  showComponents: boolean;
  showFragments: boolean;
}

export const DEFAULT_DIPOLE_STYLE: DipoleArrowStyleConfig = {
  color: '#f59e0b',
  scale: 1.0,
  shaftRadius: 0.11,
  headRadius: 0.26,
  headLengthRatio: 0.24,
  originMode: 'centroid',
  showLabel: true,
  showComponents: false,
  showFragments: true,
};

export interface FragmentDipoleVector {
  label: string;
  x: number;
  y: number;
  z: number;
  total?: number;
  origin: [number, number, number];
  color?: string;
  visible?: boolean;
  scale?: number;
  shaftRadius?: number;
  headRadius?: number;
  headLengthRatio?: number;
  showLabel?: boolean;
}

export interface PlanarityVisualConfig {
  autoLimit: boolean;
  limitAngstrom: number;
  overflowBlack: boolean;
  vmdOutline: boolean;
  showPlane: boolean;
  planeColor: string;
  planeOpacity: number;
}

export const DEFAULT_PLANARITY_VISUAL: PlanarityVisualConfig = {
  autoLimit: true,
  limitAngstrom: 2.0,
  overflowBlack: false,
  vmdOutline: true,
  showPlane: true,
  planeColor: '#38bdf8',
  planeOpacity: 0.22,
};

export interface FragmentStyleSpec {
  atomIndices: number[];
  color?: string | null;
  opacity: number;
}

export type RenderStyle = 'ball-stick' | 'spacefill' | 'wireframe' | 'licorice';

export function formatAtomSelectionRanges(indices: number[]): string {
  if (indices.length === 0) return '';
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return ranges.join(',');
}

export function pointInPolygon(x: number, y: number, poly: { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function deviationToBwrHex(ds: number, limit: number, overflowBlack = false): number {
  const safeLim = Math.max(0.05, limit);
  if (overflowBlack && Math.abs(ds) > safeLim) {
    return 0x111827;
  }
  const norm = Math.max(-1, Math.min(1, ds / safeLim));
  const c = new THREE.Color();
  if (norm < 0) {
    const t = -norm;
    c.setRGB(1.0 - 0.88 * t, 1.0 - 0.88 * t, 1.0, THREE.SRGBColorSpace);
  } else {
    const t = norm;
    c.setRGB(1.0, 1.0 - 0.88 * t, 1.0 - 0.88 * t, THREE.SRGBColorSpace);
  }
  return c.getHex();
}

export function chargeToHexColor(q: number): number {
  // Negative -> warm red/amber, Neutral -> slate-white, Positive -> sky/indigo blue
  const clamped = Math.max(-1.0, Math.min(1.0, q));
  const c = new THREE.Color();
  if (clamped < 0) {
    const t = Math.abs(clamped);
    c.setRGB(0.92, 0.92 - 0.62 * t, 0.94 - 0.68 * t, THREE.SRGBColorSpace);
  } else {
    const t = clamped;
    c.setRGB(0.92 - 0.68 * t, 0.92 - 0.36 * t, 0.95, THREE.SRGBColorSpace);
  }
  return c.getHex();
}

export function updateMeshColors(geom: THREE.BufferGeometry, colors: number[] | Float32Array) {
  // The backend and palettes use sRGB. Three.js vertex attributes use linear RGB.
  let attribute = geom.getAttribute('color');
  if (!attribute) {
    attribute = new THREE.BufferAttribute(new Float32Array(colors.length), 3);
    geom.setAttribute('color', attribute);
  }
  for (let i = 0; i < colors.length; i++) {
    const c = Math.max(0, Math.min(1, colors[i]));
    attribute.array[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  attribute.needsUpdate = true;
}

function floatAttribute(values: number[] | Float32Array) {
  return new THREE.BufferAttribute(values instanceof Float32Array ? values : new Float32Array(values), 3);
}

export function buildMeshGeometry(mesh: IsosurfaceMesh): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', floatAttribute(mesh.positions));
  if (mesh.normals.length === mesh.positions.length) {
    geom.setAttribute('normal', floatAttribute(mesh.normals));
  }
  if (mesh.colors?.length === mesh.positions.length) updateMeshColors(geom, mesh.colors);
  geom.setIndex(mesh.indices instanceof Uint32Array ? new THREE.BufferAttribute(mesh.indices, 1) : mesh.indices);
  if (mesh.normals.length !== mesh.positions.length) {
    geom.computeVertexNormals();
  }
  return geom;
}

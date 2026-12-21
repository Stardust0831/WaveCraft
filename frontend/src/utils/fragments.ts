import type { Atom3D, BondLink } from '../types/quantum';

/**
 * Compress a sorted list of 1-based atom indices into compact Multiwfn range expressions,
 * e.g. [1, 2, 3, 5, 7, 8] -> "1-3,5,7-8".
 */
export function compressAtomRanges(ids: number[]): string {
  if (ids.length === 0) return '';
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  const out: string[] = [];
  let start = sorted[0];
  let end = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === end + 1) {
      end = sorted[i];
    } else {
      out.push(start === end ? `${start}` : `${start}-${end}`);
      start = end = sorted[i];
    }
  }
  out.push(start === end ? `${start}` : `${start}-${end}`);
  return out.join(',');
}

/**
 * Detect connected molecular fragments via BFS over covalent bonds so dimers/complexes
 * (e.g. C2H4_HF -> [[1..6], [7, 8]]) are never blindly sliced in half across bonds.
 */
export function detectConnectedFragments(
  atoms: Pick<Atom3D, 'index'>[],
  bonds: Pick<BondLink, 'atom1' | 'atom2'>[],
): number[][] {
  const adj = new Map<number, number[]>();
  for (const a of atoms) adj.set(a.index, []);
  for (const b of bonds) {
    if (adj.has(b.atom1) && adj.has(b.atom2)) {
      adj.get(b.atom1)!.push(b.atom2);
      adj.get(b.atom2)!.push(b.atom1);
    }
  }
  const visited = new Set<number>();
  const comps: number[][] = [];
  for (const a of atoms) {
    if (visited.has(a.index)) continue;
    const comp: number[] = [];
    const queue: number[] = [a.index];
    visited.add(a.index);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      for (const nb of adj.get(cur) || []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }
    comp.sort((x, y) => x - y);
    comps.push(comp);
  }
  return comps;
}

/**
 * Produce a Multiwfn-ready fragment expression (e.g. "1-6; 7-8").
 * If multiple connected molecules exist, uses covalent-bond components (capped at maxFragments).
 * For a single connected molecule, falls back to splitting atom indices in half.
 */
export function autoSplitFragmentExpr(
  atoms: Pick<Atom3D, 'index'>[],
  bonds: Pick<BondLink, 'atom1' | 'atom2'>[],
  maxFragments = 8,
): string {
  if (atoms.length < 2) return '';
  const comps = detectConnectedFragments(atoms, bonds);
  if (comps.length >= 2) {
    return comps
      .slice(0, Math.max(2, maxFragments))
      .map(compressAtomRanges)
      .join('; ');
  }
  const n = atoms.length;
  const half = Math.floor(n / 2);
  return `1-${half}; ${half + 1}-${n}`;
}

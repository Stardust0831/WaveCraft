import { describe, expect, it } from 'vitest';
import {
  autoSplitFragmentExpr,
  compressAtomRanges,
  detectConnectedFragments,
} from './fragments';

describe('fragments BFS auto-split helpers', () => {
  it('compresses consecutive and duplicate atom indices cleanly', () => {
    expect(compressAtomRanges([])).toBe('');
    expect(compressAtomRanges([4])).toBe('4');
    expect(compressAtomRanges([8, 7, 1, 2, 3, 5, 3])).toBe('1-3,5,7-8');
  });

  it('detects C2H4_HF dimer without splitting across covalent bonds', () => {
    const atoms = [1, 2, 3, 4, 5, 6, 7, 8].map((index) => ({ index }));
    const bonds = [
      { atom1: 1, atom2: 2 },
      { atom1: 1, atom2: 3 },
      { atom1: 1, atom2: 4 },
      { atom1: 2, atom2: 5 },
      { atom1: 2, atom2: 6 },
      { atom1: 7, atom2: 8 },
    ];
    expect(detectConnectedFragments(atoms, bonds)).toEqual([
      [1, 2, 3, 4, 5, 6],
      [7, 8],
    ]);
    expect(autoSplitFragmentExpr(atoms, bonds)).toBe('1-6; 7-8');
  });

  it('handles interleaved atom ordering and caps fragment count', () => {
    const atoms = [1, 2, 3, 4, 5, 6].map((index) => ({ index }));
    const bonds = [
      { atom1: 1, atom2: 4 },
      { atom1: 2, atom2: 5 },
      { atom1: 3, atom2: 6 },
    ];
    expect(autoSplitFragmentExpr(atoms, bonds)).toBe('1,4; 2,5; 3,6');
    expect(autoSplitFragmentExpr(atoms, bonds, 2)).toBe('1,4; 2,5');
  });

  it('falls back to half-split for a single connected molecule', () => {
    const atoms = [1, 2, 3, 4, 5, 6].map((index) => ({ index }));
    const bonds = [
      { atom1: 1, atom2: 2 },
      { atom1: 2, atom2: 3 },
      { atom1: 3, atom2: 4 },
      { atom1: 4, atom2: 5 },
      { atom1: 5, atom2: 6 },
    ];
    expect(autoSplitFragmentExpr(atoms, bonds)).toBe('1-3; 4-6');
    expect(autoSplitFragmentExpr([{ index: 1 }], [])).toBe('');
  });
});

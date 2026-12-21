import { describe, expect, it } from 'vitest';
import type { MoleculeInspection } from '../types/quantum';
import { extractHomoLumoEv, niceStep, normalizeCurveValues } from './plotMath';

describe('plotMath pure helpers', () => {
  it('picks clean 1-2-5 nice axis steps and guards invalid ranges', () => {
    expect(niceStep(1.2, 6)).toBeCloseTo(0.2);
    expect(niceStep(3.5, 5)).toBeCloseTo(0.5);
    expect(niceStep(12, 6)).toBeCloseTo(2);
    expect(niceStep(0, 6)).toBeGreaterThan(0);
    expect(niceStep(Number.NaN, 6)).toBeGreaterThan(0);
  });

  it('normalizes positive and bipolar spectra by max absolute amplitude', () => {
    expect(normalizeCurveValues([0, 2, 4, 1], true)).toEqual([0, 0.5, 1, 0.25]);
    expect(normalizeCurveValues([-4, 2, 0], true)).toEqual([-1, 0.5, 0]);
    expect(normalizeCurveValues([0, 2, 4], false)).toEqual([0, 2, 4]);
    expect(normalizeCurveValues([0, 0, 0], true)).toEqual([0, 0, 0]);
  });

  it('extracts HOMO/LUMO from summary or orbital occupancy fallback', () => {
    const withSummary = {
      summary: { homo_energy_ev: -5.4, lumo_energy_ev: -3.4 },
      orbitals: [],
    } as unknown as Pick<MoleculeInspection, 'summary' | 'orbitals'>;
    const res1 = extractHomoLumoEv(withSummary);
    expect(res1).not.toBeNull();
    expect(res1!.homoEv).toBeCloseTo(-5.4);
    expect(res1!.lumoEv).toBeCloseTo(-3.4);
    expect(res1!.gapEv).toBeCloseTo(2.0);

    const fromOrbitals = {
      summary: {},
      orbitals: [
        { index: 1, energy_au: -0.3, energy_ev: -8.1, occupancy: 2 },
        { index: 2, energy_au: -0.2, energy_ev: -5.5, occupancy: 2 },
        { index: 3, energy_au: -0.1, energy_ev: -2.5, occupancy: 0 },
      ],
    } as unknown as Pick<MoleculeInspection, 'summary' | 'orbitals'>;
    expect(extractHomoLumoEv(fromOrbitals)).toEqual({
      homoEv: -5.5,
      lumoEv: -2.5,
      gapEv: 3.0,
    });

    const empty = {
      summary: {},
      orbitals: [],
    } as unknown as Pick<MoleculeInspection, 'summary' | 'orbitals'>;
    expect(extractHomoLumoEv(empty)).toBeNull();
  });
});

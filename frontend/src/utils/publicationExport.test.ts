import { describe, expect, it } from 'vitest';
import {
  auToEv,
  auToKcal,
  buildBgrColorbarTicks,
  buildDualUnitTicks,
  formatSigned,
  HARTREE_TO_EV,
  HARTREE_TO_KCAL,
} from './publicationExport';

describe('BGR colorbar ticks', () => {
  it.each([
    [-0.05, 0.05, ['-0.05', '0.00', '+0.05']],
    [-0.04, 0.02, ['-0.04', '-0.01', '+0.02']],
    [-0.05, -0.01, ['-0.05', '-0.03', '-0.01']],
  ] as const)('labels the range %f to %f', (min, max, labels) => {
    expect(buildBgrColorbarTicks(min, max).map(tick => tick.label)).toEqual(labels);
  });
});

describe('publicationExport dual-unit BWR colorbar math', () => {
  it('converts Hartree (a.u.) to kcal/mol and eV accurately per CODATA', () => {
    expect(auToKcal(1.0)).toBeCloseTo(HARTREE_TO_KCAL, 6);
    expect(auToEv(1.0)).toBeCloseTo(HARTREE_TO_EV, 6);
    expect(auToKcal(-0.042)).toBeCloseTo(-26.3554, 3);
    expect(auToKcal(0.028)).toBeCloseTo(17.5703, 3);
    expect(auToEv(0.028)).toBeCloseTo(0.7619, 3);
  });

  it('formats signed numbers cleanly without -0.0 artifacts', () => {
    expect(formatSigned(-0.00001, 2)).toBe('0.00');
    expect(formatSigned(-0.004, 2)).toBe('0.00');
    expect(formatSigned(0, 3)).toBe('0.000');
    expect(formatSigned(17.57, 1)).toBe('+17.6');
    expect(formatSigned(-26.355, 1)).toBe('-26.4');
  });

  it('builds OPV asymmetric dual-unit ticks (-0.042 to +0.028 a.u.) with accurate midpoint', () => {
    const ticks = buildDualUnitTicks(-0.042, 0.028, 'a.u.', 5);
    expect(ticks).toHaveLength(5);
    expect(ticks[0].fraction).toBe(0);
    expect(ticks[0].labelKcal).toBe('-26.4');
    expect(ticks[0].labelSecondary).toBe('-0.042');

    // Midpoint of [-0.042, +0.028] is -0.007 a.u. (~ -4.4 kcal/mol)
    expect(ticks[2].valueAu).toBeCloseTo(-0.007, 6);
    expect(ticks[2].labelKcal).toBe('-4.4');
    expect(ticks[2].labelSecondary).toBe('-0.007');

    expect(ticks[4].fraction).toBe(1);
    expect(ticks[4].labelKcal).toBe('+17.6');
    expect(ticks[4].labelSecondary).toBe('+0.028');
  });

  it('supports eV as secondary unit on symmetric range (-0.04 to +0.04 a.u.)', () => {
    const ticks = buildDualUnitTicks(-0.04, 0.04, 'eV', 5);
    expect(ticks[2].valueAu).toBeCloseTo(0, 8);
    expect(ticks[2].labelKcal).toBe('0.0');
    expect(ticks[2].labelSecondary).toBe('0.00');
    expect(ticks[4].labelSecondary).toBe('+1.09');
  });
});

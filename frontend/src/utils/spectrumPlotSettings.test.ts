import { describe, expect, it } from 'vitest';
import {
  buildLinearTicks,
  defaultPlotSettingsForType,
  effectiveReverseX,
  formatAxisTick,
  resolveLinearRange,
  sanitizeSettings,
} from './spectrumPlotSettings';

describe('spectrumPlotSettings', () => {
  it('applies per-type defaults (IR double-reversed, VCD/NMR reverseX, UV-Vis dual axis)', () => {
    const ir = defaultPlotSettingsForType('IR');
    expect(ir.reverseX).toBe(true);
    expect(ir.reverseY).toBe(true);
    expect(ir.showRightAxis).toBe(false);

    const vcd = defaultPlotSettingsForType('VCD');
    expect(vcd.reverseX).toBe(true);
    expect(vcd.reverseY).toBe(false);

    const raman = defaultPlotSettingsForType('RAMAN');
    expect(raman.reverseX).toBe(false);
    expect(raman.reverseY).toBe(false);

    const ecd = defaultPlotSettingsForType('ECD');
    expect(ecd.reverseX).toBe(false);
    expect(ecd.reverseY).toBe(false);

    const nmr = defaultPlotSettingsForType('NMR');
    expect(nmr.reverseX).toBe(true);
    expect(nmr.reverseY).toBe(false);

    const uv = defaultPlotSettingsForType('UV-Vis');
    expect(uv.reverseX).toBe(false);
    expect(uv.reverseY).toBe(false);
    expect(uv.showRightAxis).toBe(true);
    expect(effectiveReverseX({ ...uv, reverseX: null }, 'IR')).toBe(true);
    expect(effectiveReverseX({ ...uv, reverseX: null }, 'UV-VIS')).toBe(false);
  });

  it('sanitizes out-of-range and invalid values', () => {
    const base = defaultPlotSettingsForType('IR');
    const cleaned = sanitizeSettings({
      ...base,
      xTicks: 999,
      yTicks: -3,
      curveWidth: 100,
      curveOpacity: 0,
      annotationTopN: 0,
      annotationThresholdPct: 150,
      xMin: Number.NaN,
      xMax: '12.5' as unknown as number,
      annotationColor: '',
    });
    expect(cleaned.xTicks).toBe(12);
    expect(cleaned.yTicks).toBe(2);
    expect(cleaned.curveWidth).toBe(8);
    expect(cleaned.curveOpacity).toBe(0.05);
    expect(cleaned.annotationTopN).toBe(1);
    expect(cleaned.annotationThresholdPct).toBe(100);
    expect(cleaned.xMin).toBeNull();
    expect(cleaned.xMax).toBe(12.5);
    expect(cleaned.annotationColor).toBe('#dc2626');
  });

  it('resolves manual ranges and falls back on invalid min/max', () => {
    expect(resolveLinearRange(true, 1, 2, 0, 10).active).toBe(true);
    const manual = resolveLinearRange(false, 2, 6, 0, 10);
    expect(manual).toMatchObject({ min: 2, max: 6, active: true, invalid: false });
    const partial = resolveLinearRange(false, null, 5, 0, 10);
    expect(partial).toMatchObject({ min: 0, max: 5, active: true, invalid: false });
    const invalid = resolveLinearRange(false, 8, 2, 0, 10);
    expect(invalid).toMatchObject({ min: 0, max: 10, active: false, invalid: true });
  });

  it('builds bounded ticks and formats precision', () => {
    const ticks = buildLinearTicks(0, 10, 5);
    expect(ticks).toHaveLength(5);
    expect(ticks[0]).toBeCloseTo(0);
    expect(ticks[4]).toBeCloseTo(10);
    expect(buildLinearTicks(0, 10, 1)).toHaveLength(2);
    expect(buildLinearTicks(0, 0, 5)).toEqual([0]);
    expect(formatAxisTick(1234.5, -1)).toBe('1235');
    expect(formatAxisTick(0.0, 3)).toBe('0.000');
    expect(formatAxisTick(-0.0000001, 2)).toBe('0.00');
  });
});

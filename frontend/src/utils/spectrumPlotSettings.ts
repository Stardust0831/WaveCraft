import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * Per-spectrum-type publication plotting settings for IR / Raman / UV-Vis / ECD / VCD.
 * All values are purely presentational and are remembered in localStorage per
 * spectrum type so switching between UV-Vis and IR keeps independent layouts.
 */
export interface SpectrumPlotSettings {
  // X axis
  xAuto: boolean;
  xMin: number | null;
  xMax: number | null;
  xTicks: number;
  xPrecision: number; // -1 = auto
  xLabel: string; // '' = default label
  reverseX: boolean | null; // null = follow spectrum convention (IR/VCD descending)
  // Left Y axis
  yAuto: boolean;
  yMin: number | null;
  yMax: number | null;
  yTicks: number;
  yPrecision: number; // -1 = auto
  yLabel: string; // '' = default label
  reverseY: boolean; // true = top-to-bottom (e.g. IR transmittance %)
  // Right Y axis (UV-Vis oscillator strength f)
  showRightAxis: boolean;
  rightAuto: boolean;
  rightMin: number | null;
  rightMax: number | null;
  rightTicks: number;
  rightPrecision: number; // -1 = auto
  rightLabel: string; // '' = default label
  // Independent layer visibility
  showCurve: boolean;
  showFill: boolean;
  showSticks: boolean;
  showAnnotations: boolean;
  showLegend: boolean;
  showGrid: boolean;
  // Curve appearance ('' = follow global chart palette primary color)
  curveColor: string;
  curveWidth: number;
  curveOpacity: number; // 0..1
  fillOpacity: number; // 0..1
  // Stick appearance ('' = follow global chart palette secondary color)
  stickColor: string;
  stickWidth: number;
  stickOpacity: number; // 0..1
  // Peak annotations
  annotationColor: string; // '' = red default
  annotationTopN: number; // 1..20
  annotationThresholdPct: number; // 0..100 relative to strongest peak
  annotationPrecision: number; // 0..4
  annotationShowUnit: boolean;
}

export const DEFAULT_SPECTRUM_PLOT_SETTINGS: SpectrumPlotSettings = {
  xAuto: true,
  xMin: null,
  xMax: null,
  xTicks: 5,
  xPrecision: 0,
  xLabel: '',
  reverseX: null,
  yAuto: true,
  yMin: null,
  yMax: null,
  yTicks: 5,
  yPrecision: -1,
  yLabel: '',
  reverseY: false,
  showRightAxis: true,
  rightAuto: true,
  rightMin: null,
  rightMax: null,
  rightTicks: 5,
  rightPrecision: 2,
  rightLabel: '',
  showCurve: true,
  showFill: true,
  showSticks: false,
  showAnnotations: true,
  showLegend: false,
  showGrid: false,
  curveColor: '',
  curveWidth: 2.3,
  curveOpacity: 1,
  fillOpacity: 0.28,
  stickColor: '',
  stickWidth: 1.4,
  stickOpacity: 0.85,
  annotationColor: '#dc2626',
  annotationTopN: 3,
  annotationThresholdPct: 0,
  annotationPrecision: 0,
  annotationShowUnit: false,
};

export function defaultPlotSettingsForType(specUpper: string): SpectrumPlotSettings {
  const isVcd = specUpper.includes('VCD');
  const isIr = specUpper.includes('IR') && !isVcd;
  const isIrLike = isIr || isVcd;
  const isNmr = specUpper.includes('NMR');
  const isUvVis = specUpper.includes('UV');
  const isRaman = specUpper.includes('RAMAN');
  return {
    ...DEFAULT_SPECTRUM_PLOT_SETTINGS,
    xPrecision: isNmr ? 1 : 0,
    annotationTopN: isUvVis ? 4 : isRaman ? 4 : 3,
    annotationPrecision: isNmr ? 2 : 0,
    showRightAxis: isUvVis,
    // Literature axis conventions:
    // - IR: X high->low cm^-1 AND Y inverted (transmittance-style downward peaks)
    // - VCD / NMR: X high->low, Y standard
    // - UV-Vis / Raman / ECD: standard positive X and Y
    reverseX: isIrLike || isNmr,
    reverseY: isIr,
    yPrecision: -1,
    annotationShowUnit: isIrLike,
    xTicks: 5,
  };
}

function normalizeKey(specUpper: string): string {
  const t = (specUpper || 'SPEC').trim().toUpperCase();
  if (t.includes('UV')) return 'UV-Vis';
  if (t.includes('VCD')) return 'VCD';
  if (t.includes('ECD')) return 'ECD';
  if (t.includes('RAMAN')) return 'Raman';
  if (t.includes('IR')) return 'IR';
  return t || 'SPEC';
}

const STORAGE_PREFIX = 'wavecraft_spectrum_plot_v2_';

export function loadSpectrumPlotSettings(specUpper: string): SpectrumPlotSettings {
  const defaults = defaultPlotSettingsForType(specUpper);
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + normalizeKey(specUpper));
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<SpectrumPlotSettings>;
    return sanitizeSettings({ ...defaults, ...parsed });
  } catch {
    return defaults;
  }
}

export function saveSpectrumPlotSettings(specUpper: string, settings: SpectrumPlotSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      STORAGE_PREFIX + normalizeKey(specUpper),
      JSON.stringify(settings)
    );
  } catch {
    // ignore storage quota/private mode errors
  }
}

export function sanitizeSettings(s: SpectrumPlotSettings): SpectrumPlotSettings {
  const num = (v: unknown, fallback: number, min: number, max: number): number => {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  const nullable = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  return {
    ...s,
    xMin: nullable(s.xMin),
    xMax: nullable(s.xMax),
    xTicks: Math.round(num(s.xTicks, 5, 2, 12)),
    xPrecision: Math.round(num(s.xPrecision, 0, -1, 6)),
    yMin: nullable(s.yMin),
    yMax: nullable(s.yMax),
    yTicks: Math.round(num(s.yTicks, 5, 2, 12)),
    yPrecision: Math.round(num(s.yPrecision, -1, -1, 6)),
    rightMin: nullable(s.rightMin),
    rightMax: nullable(s.rightMax),
    rightTicks: Math.round(num(s.rightTicks, 5, 2, 12)),
    rightPrecision: Math.round(num(s.rightPrecision, 2, -1, 6)),
    curveWidth: num(s.curveWidth, 2.3, 0.4, 8),
    curveOpacity: num(s.curveOpacity, 1, 0.05, 1),
    fillOpacity: num(s.fillOpacity, 0.28, 0, 1),
    stickWidth: num(s.stickWidth, 1.4, 0.4, 8),
    stickOpacity: num(s.stickOpacity, 0.85, 0.05, 1),
    annotationTopN: Math.round(num(s.annotationTopN, 3, 1, 20)),
    annotationThresholdPct: num(s.annotationThresholdPct, 0, 0, 100),
    annotationPrecision: Math.round(num(s.annotationPrecision, 0, 0, 4)),
    xLabel: typeof s.xLabel === 'string' ? s.xLabel : '',
    yLabel: typeof s.yLabel === 'string' ? s.yLabel : '',
    rightLabel: typeof s.rightLabel === 'string' ? s.rightLabel : '',
    curveColor: typeof s.curveColor === 'string' ? s.curveColor : '',
    stickColor: typeof s.stickColor === 'string' ? s.stickColor : '',
    annotationColor:
      typeof s.annotationColor === 'string' && s.annotationColor
        ? s.annotationColor
        : '#dc2626',
  };
}

export function useSpectrumPlotSettings(specUpper: string) {
  const typeKey = normalizeKey(specUpper);
  const [settings, setSettings] = useState<SpectrumPlotSettings>(() =>
    loadSpectrumPlotSettings(specUpper)
  );
  const keyRef = useRef(typeKey);
  keyRef.current = typeKey;

  useEffect(() => {
    setSettings(loadSpectrumPlotSettings(specUpper));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeKey]);

  const update = (patch: Partial<SpectrumPlotSettings>) => {
    setSettings((prev) => {
      const next = sanitizeSettings({ ...prev, ...patch });
      saveSpectrumPlotSettings(keyRef.current, next);
      return next;
    });
  };

  const reset = () => {
    const defaults = defaultPlotSettingsForType(specUpper);
    setSettings(defaults);
    saveSpectrumPlotSettings(keyRef.current, defaults);
  };

  return { settings, update, reset, typeKey };
}

export function formatAxisTick(value: number, precision: number): string {
  if (!Number.isFinite(value)) return '';
  let digits = precision;
  if (digits < 0) {
    digits = Math.abs(value) >= 1000 ? 0 : Math.abs(value) >= 100 ? 1 : 2;
  }
  const rounded = Math.abs(value) < 1e-12 ? 0 : value;
  const out = rounded.toFixed(digits);
  // Avoid "-0" / "-0.00" axis labels after rounding tiny negative values.
  return /^-0(?:\.0+)?$/.test(out) ? out.slice(1) : out;
}

export function buildLinearTicks(min: number, max: number, count: number): number[] {
  const n = Math.max(2, Math.min(12, Math.round(count) || 5));
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [min];
  const ticks: number[] = [];
  for (let i = 0; i < n; i++) {
    ticks.push(min + ((max - min) * i) / (n - 1));
  }
  return ticks;
}

export interface ResolvedLinearRange {
  min: number;
  max: number;
  active: boolean;
  invalid: boolean;
}

/** Resolve effective axis ranges with graceful fallback when user ranges are invalid. */
export function resolveLinearRange(
  auto: boolean,
  userMin: number | null,
  userMax: number | null,
  dataMin: number,
  dataMax: number
): ResolvedLinearRange {
  let min = dataMin;
  let max = dataMax;
  if (!Number.isFinite(min)) min = 0;
  if (!Number.isFinite(max)) max = min + 1e-6;
  if (max <= min) max = min + 1e-6;
  if (auto) return { min, max, active: true, invalid: false };
  const hasMin = userMin !== null && userMin !== undefined && Number.isFinite(userMin);
  const hasMax = userMax !== null && userMax !== undefined && Number.isFinite(userMax);
  if (!hasMin && !hasMax) return { min, max, active: false, invalid: false };
  const lo = hasMin ? (userMin as number) : min;
  const hi = hasMax ? (userMax as number) : max;
  if (hi <= lo) {
    return { min, max, active: false, invalid: true };
  }
  return { min: lo, max: hi, active: true, invalid: false };
}

/** React hook variant kept for callers that resolve ranges declaratively. */
export function useResolvedLinearRange(
  auto: boolean,
  userMin: number | null,
  userMax: number | null,
  dataMin: number,
  dataMax: number
): ResolvedLinearRange {
  return useMemo(
    () => resolveLinearRange(auto, userMin, userMax, dataMin, dataMax),
    [auto, userMin, userMax, dataMin, dataMax]
  );
}

export function effectiveReverseX(
  settings: SpectrumPlotSettings,
  specUpper: string
): boolean {
  if (settings.reverseX !== null && settings.reverseX !== undefined) {
    return settings.reverseX;
  }
  return specUpper.includes('IR') || specUpper.includes('VCD');
}

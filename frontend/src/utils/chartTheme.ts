/**
 * Unified Publication Chart Theme & Preset System for WaveCraft.
 *
 * Shared across ALL 2D figure panels (NCI/IGMH scatter, DOS, IR/Raman/UV-Vis spectra,
 * atomic charges, bond orders, orbital energy ladder, 1D line profile, 2D real-space heatmap).
 */

export type ChartBgKind = 'solid' | 'transparent';
export type ChartFontWeight = '400' | '600' | '700';
export type ChartAxisFrame = 'box' | 'l-axes';

export interface ChartColorPalettePreset {
  id: string;
  name: string;
  primary: string;
  secondary: string;
  accent: string;
}

export const CHART_COLOR_PALETTES: ChartColorPalettePreset[] = [
  { id: 'classic-br', name: '经典蓝/红', primary: '#0284c7', secondary: '#e11d48', accent: '#10b981' },
  { id: 'okabe-ito', name: 'Nature 蓝/橙 (色盲友好)', primary: '#0072B2', secondary: '#D55E00', accent: '#009E73' },
  { id: 'teal-violet', name: '期刊青/紫', primary: '#0d9488', secondary: '#7c3aed', accent: '#f59e0b' },
  { id: 'origin-ink', name: 'Origin 墨黑/深红', primary: '#0f172a', secondary: '#dc2626', accent: '#2563eb' },
  { id: 'emerald-rose', name: '绿/玫红', primary: '#059669', secondary: '#e11d48', accent: '#0284c7' },
  { id: 'indigo-amber', name: '靛蓝/琥珀金', primary: '#4f46e5', secondary: '#d97706', accent: '#06b6d4' },
];

export interface ChartStyleConfig {
  presetId: string;
  bgKind: ChartBgKind;
  bgColor: string;
  textColor: string;
  subTextColor: string;
  borderColor: string;
  gridColor: string;
  fontFamily: string;
  fontScale: number; // 0.85 .. 1.45
  fontWeight: ChartFontWeight;
  showGrid: boolean;
  axisFrame: ChartAxisFrame;
  paletteId: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
}

export interface ChartStylePreset {
  id: string;
  name: string;
  shortName: string;
  desc: string;
  swatchBg: string;
  swatchText: string;
  config: Omit<ChartStyleConfig, 'presetId' | 'axisFrame' | 'paletteId' | 'primaryColor' | 'secondaryColor' | 'accentColor'>;
}

export const CHART_FONT_OPTIONS: Array<{ label: string; value: string; short: string }> = [
  { label: 'Arial / Helvetica (ACS/Nature 无衬线)', value: 'Arial, Helvetica, "PingFang SC", "Microsoft YaHei", sans-serif', short: 'Arial' },
  { label: 'Times New Roman (经典学术衬线)', value: '"Times New Roman", Times, Georgia, "SimSun", serif', short: 'Times' },
  { label: 'Calibri / Segoe UI (现代无衬线)', value: 'Calibri, "Segoe UI", "Microsoft YaHei", sans-serif', short: 'Calibri' },
  { label: '宋体 / 思源宋体 (中文硕博论文)', value: '"SimSun", "Songti SC", "Times New Roman", serif', short: '宋体' },
  { label: '微软雅黑 / 黑体 (汇报/PPT)', value: '"Microsoft YaHei", "PingFang SC", "Heiti SC", sans-serif', short: '微软雅黑' },
  { label: 'Consolas / 等宽字体 (数据对齐)', value: 'Consolas, "JetBrains Mono", "Courier New", monospace', short: '等宽' },
];

export const CHART_STYLE_PRESETS: ChartStylePreset[] = [
  {
    id: 'acs-bold',
    name: 'ACS / JPCL 期刊白底 (粗体)',
    shortName: 'ACS 粗体',
    desc: '纯白底 · Arial 粗体大字号 · 四面黑框（默认推荐）',
    swatchBg: '#ffffff',
    swatchText: '#000000',
    config: {
      bgKind: 'solid',
      bgColor: '#ffffff',
      textColor: '#000000',
      subTextColor: '#1e293b',
      borderColor: '#000000',
      gridColor: '#e2e8f0',
      fontFamily: CHART_FONT_OPTIONS[0].value,
      fontScale: 1.18,
      fontWeight: '700',
      showGrid: true,
    },
  },
  {
    id: 'nature-clean',
    name: 'Nature / Science 极简白底',
    shortName: 'Nature 极简',
    desc: '纯白底 · Helvetica 半粗 · 简洁无网格',
    swatchBg: '#ffffff',
    swatchText: '#0f172a',
    config: {
      bgKind: 'solid',
      bgColor: '#ffffff',
      textColor: '#0f172a',
      subTextColor: '#334155',
      borderColor: '#0f172a',
      gridColor: '#f1f5f9',
      fontFamily: CHART_FONT_OPTIONS[0].value,
      fontScale: 1.12,
      fontWeight: '600',
      showGrid: false,
    },
  },
  {
    id: 'transparent-pub',
    name: '透明无底出版 (黑字 · PPT/AI)',
    shortName: '透明黑字',
    desc: 'Alpha 透明无背景 · 粗体黑字，可直接叠放论文/PPT',
    swatchBg: 'transparent',
    swatchText: '#000000',
    config: {
      bgKind: 'transparent',
      bgColor: '#ffffff',
      textColor: '#000000',
      subTextColor: '#1e293b',
      borderColor: '#000000',
      gridColor: 'rgba(15, 23, 42, 0.14)',
      fontFamily: CHART_FONT_OPTIONS[0].value,
      fontScale: 1.18,
      fontWeight: '700',
      showGrid: false,
    },
  },
  {
    id: 'classic-serif',
    name: '经典 Times 衬线 (Origin/gnuplot 风)',
    shortName: 'Times 衬线',
    desc: '纯白底 · Times New Roman 粗体大字 · 经典出版风',
    swatchBg: '#ffffff',
    swatchText: '#000000',
    config: {
      bgKind: 'solid',
      bgColor: '#ffffff',
      textColor: '#000000',
      subTextColor: '#1e293b',
      borderColor: '#000000',
      gridColor: '#e2e8f0',
      fontFamily: CHART_FONT_OPTIONS[1].value,
      fontScale: 1.22,
      fontWeight: '700',
      showGrid: true,
    },
  },
  {
    id: 'cn-thesis',
    name: '中文硕博学位论文 (宋体粗体)',
    shortName: '硕博宋体',
    desc: '纯白底 · 宋体/Times 混排粗体 · 清晰印刷字号',
    swatchBg: '#ffffff',
    swatchText: '#000000',
    config: {
      bgKind: 'solid',
      bgColor: '#ffffff',
      textColor: '#000000',
      subTextColor: '#1e293b',
      borderColor: '#000000',
      gridColor: '#e2e8f0',
      fontFamily: CHART_FONT_OPTIONS[3].value,
      fontScale: 1.18,
      fontWeight: '700',
      showGrid: true,
    },
  },
  {
    id: 'dark-studio',
    name: '深空暗色模式 (屏显/暗底汇报)',
    shortName: '深空暗色',
    desc: '深蓝黑底 · 亮白粗体 · 适配大屏与深色主题',
    swatchBg: '#0b1220',
    swatchText: '#f8fafc',
    config: {
      bgKind: 'solid',
      bgColor: '#0b1220',
      textColor: '#f8fafc',
      subTextColor: '#cbd5e1',
      borderColor: '#64748b',
      gridColor: 'rgba(148, 163, 184, 0.16)',
      fontFamily: CHART_FONT_OPTIONS[0].value,
      fontScale: 1.12,
      fontWeight: '700',
      showGrid: true,
    },
  },
  {
    id: 'transparent-dark',
    name: '透明无底白字 (深色 PPT 叠图)',
    shortName: '透明白字',
    desc: 'Alpha 透明无背景 · 亮白粗体，适合深色背景幻灯片',
    swatchBg: 'transparent',
    swatchText: '#ffffff',
    config: {
      bgKind: 'transparent',
      bgColor: '#0b1220',
      textColor: '#ffffff',
      subTextColor: '#e2e8f0',
      borderColor: '#cbd5e1',
      gridColor: 'rgba(226, 232, 240, 0.18)',
      fontFamily: CHART_FONT_OPTIONS[0].value,
      fontScale: 1.15,
      fontWeight: '700',
      showGrid: false,
    },
  },
];

export const DEFAULT_CHART_STYLE: ChartStyleConfig = {
  presetId: CHART_STYLE_PRESETS[0].id,
  ...CHART_STYLE_PRESETS[0].config,
  axisFrame: 'box',
  paletteId: CHART_COLOR_PALETTES[0].id,
  primaryColor: CHART_COLOR_PALETTES[0].primary,
  secondaryColor: CHART_COLOR_PALETTES[0].secondary,
  accentColor: CHART_COLOR_PALETTES[0].accent,
};

const STORAGE_KEY = 'wavecraft_pub_chart_style_v1';

/** Compute relative luminance (0..1) of a #RRGGBB hex string. */
export function hexLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return 1;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function isDarkStyle(style: ChartStyleConfig): boolean {
  if (style.bgKind === 'transparent') {
    return hexLuminance(style.textColor) > 0.5;
  }
  return hexLuminance(style.bgColor) < 0.45;
}

export function applyPreset(presetId: string, current?: ChartStyleConfig): ChartStyleConfig {
  const found = CHART_STYLE_PRESETS.find((p) => p.id === presetId) ?? CHART_STYLE_PRESETS[0];
  return {
    presetId: found.id,
    ...found.config,
    axisFrame: current?.axisFrame ?? DEFAULT_CHART_STYLE.axisFrame,
    paletteId: current?.paletteId ?? DEFAULT_CHART_STYLE.paletteId,
    primaryColor: current?.primaryColor ?? DEFAULT_CHART_STYLE.primaryColor,
    secondaryColor: current?.secondaryColor ?? DEFAULT_CHART_STYLE.secondaryColor,
    accentColor: current?.accentColor ?? DEFAULT_CHART_STYLE.accentColor,
  };
}

export function loadGlobalChartStyle(): ChartStyleConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_CHART_STYLE;
    const parsed = JSON.parse(raw) as Partial<ChartStyleConfig>;
    return {
      ...DEFAULT_CHART_STYLE,
      ...parsed,
      fontScale: Math.min(1.5, Math.max(0.75, Number(parsed.fontScale) || DEFAULT_CHART_STYLE.fontScale)),
    };
  } catch {
    return DEFAULT_CHART_STYLE;
  }
}

export function saveGlobalChartStyle(style: ChartStyleConfig): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(style));
    window.dispatchEvent(new CustomEvent('wavecraft:chart-style-changed', { detail: style }));
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

/** React hook that keeps a chart synchronized with global publication style while allowing local tweaks. */
import { useEffect, useState } from 'react';

export function useChartStyle(initialOverride?: Partial<ChartStyleConfig>) {
  const [style, setStyle] = useState<ChartStyleConfig>(() => ({
    ...loadGlobalChartStyle(),
    ...(initialOverride ?? {}),
  }));

  useEffect(() => {
    const handler = (ev: Event) => {
      const custom = ev as CustomEvent<ChartStyleConfig>;
      if (custom.detail) {
        setStyle(custom.detail);
      }
    };
    window.addEventListener('wavecraft:chart-style-changed', handler);
    return () => window.removeEventListener('wavecraft:chart-style-changed', handler);
  }, []);

  const updateStyle = (patch: Partial<ChartStyleConfig>, syncAll = false) => {
    setStyle((prev) => {
      const next = { ...prev, ...patch };
      if (syncAll) {
        saveGlobalChartStyle(next);
      }
      return next;
    });
  };

  return { style, setStyle, updateStyle, applyToAll: () => saveGlobalChartStyle(style) };
}

import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Download, Palette } from 'lucide-react';
import {
  applyPreset,
  CHART_COLOR_PALETTES,
  CHART_FONT_OPTIONS,
  CHART_STYLE_PRESETS,
  type ChartAxisFrame,
  type ChartFontWeight,
  type ChartStyleConfig,
  hexLuminance,
} from '../utils/chartTheme';
import {
  EXPORT_FORMAT_OPTIONS,
  type ExportFigureFormat,
} from '../utils/figureExport';

interface ChartStyleToolbarProps {
  style: ChartStyleConfig;
  onChange: (patch: Partial<ChartStyleConfig>, syncAll?: boolean) => void;
  onApplyAll?: () => void;
  onExport: (format: ExportFigureFormat) => void;
  /** Optional: hide SVG option if caller only produces raster */
  disableSvg?: boolean;
}

const BG_SWATCHES: Array<{ label: string; kind: 'solid' | 'transparent'; color: string; darkText: boolean }> = [
  { label: '纯白', kind: 'solid', color: '#ffffff', darkText: true },
  { label: '透明无底', kind: 'transparent', color: '#ffffff', darkText: true },
  { label: '暗夜', kind: 'solid', color: '#0b1220', darkText: false },
  { label: '象牙纸', kind: 'solid', color: '#fdfbf7', darkText: true },
  { label: '浅灰', kind: 'solid', color: '#f8fafc', darkText: true },
];

export const ChartStyleToolbar: React.FC<ChartStyleToolbarProps> = ({
  style,
  onChange,
  onApplyAll,
  onExport,
  disableSvg = false,
}) => {
  const [openMenu, setOpenMenu] = useState<'none' | 'style' | 'export'>('none');
  const [appliedToast, setAppliedToast] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (openMenu === 'none') return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenMenu('none');
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [openMenu]);

  const activePreset = CHART_STYLE_PRESETS.find((p) => p.id === style.presetId);
  const exportOptions = disableSvg
    ? EXPORT_FORMAT_OPTIONS.filter((o) => o.id !== 'svg')
    : EXPORT_FORMAT_OPTIONS;

  return (
    <div ref={rootRef} className="relative inline-flex items-center gap-1.5">
      {/* Style / Font / Background Popover Trigger */}
      <button
        type="button"
        onClick={() => setOpenMenu((m) => (m === 'style' ? 'none' : 'style'))}
        className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md border font-semibold transition-colors ${
          openMenu === 'style'
            ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
            : 'bg-white/95 text-slate-900 border-slate-300 hover:bg-white'
        }`}
        title="自定义出版背景色（含透明无底）、字体、字号与粗体预设"
      >
        <Palette className="w-3 h-3" />
        <span>{activePreset ? activePreset.shortName : '自定义样式'}</span>
        <ChevronDown className="w-3 h-3 opacity-70" />
      </button>

      {/* Multi-Format Export Dropdown Trigger */}
      <button
        type="button"
        onClick={() => setOpenMenu((m) => (m === 'export' ? 'none' : 'export'))}
        className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md border font-semibold transition-colors ${
          openMenu === 'export'
            ? 'bg-emerald-500/25 text-emerald-200 border-emerald-400/50'
            : 'bg-slate-800/90 text-slate-100 border-slate-600/80 hover:border-cyan-400/50 hover:text-cyan-200'
        }`}
        title="多格式出版级图表导出 (PNG 600DPI / SVG / TIFF / PDF / JPEG / WebP)"
      >
        <Download className="w-3 h-3" />
        <span>导出</span>
        <ChevronDown className="w-3 h-3 opacity-70" />
      </button>

      {/* Floating Style Popover */}
      {openMenu === 'style' && (
        <div
          className="absolute right-0 top-full mt-1.5 z-50 w-[340px] rounded-xl bg-[#0a101e] border border-slate-700 shadow-2xl p-3 text-slate-100"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-slate-100">出版级画风与字体预设</span>
            <span className="text-[10px] text-slate-400">
              {style.bgKind === 'transparent' ? '透明无底 (Alpha)' : style.bgColor}
            </span>
          </div>

          {/* 7 Presets Grid */}
          <div className="grid grid-cols-2 gap-1.5 mb-3">
            {CHART_STYLE_PRESETS.map((p) => {
              const active = style.presetId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onChange(applyPreset(p.id, style))}
                  title={p.desc}
                  className={`flex items-center gap-2 px-2 py-1.5 rounded-lg border text-left transition-all ${
                    active
                      ? 'border-cyan-400 bg-cyan-500/15 text-cyan-100'
                      : 'border-slate-700/80 bg-slate-900/80 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <span
                    className="w-4 h-4 rounded shrink-0 border border-slate-500/70 flex items-center justify-center text-[9px] font-bold"
                    style={
                      p.swatchBg === 'transparent'
                        ? {
                            backgroundImage:
                              'linear-gradient(45deg, #cbd5e1 25%, transparent 25%), linear-gradient(-45deg, #cbd5e1 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #cbd5e1 75%), linear-gradient(-45deg, transparent 75%, #cbd5e1 75%)',
                            backgroundSize: '8px 8px',
                            backgroundPosition: '0 0, 0 4px, 4px -4px, -4px 0px',
                            backgroundColor: '#f8fafc',
                            color: p.swatchText,
                          }
                        : { backgroundColor: p.swatchBg, color: p.swatchText }
                    }
                  >
                    A
                  </span>
                  <span className="text-[11px] font-semibold truncate">{p.shortName}</span>
                </button>
              );
            })}
          </div>

          {/* Background Color + Transparent + Custom Picker */}
          <div className="mb-2.5">
            <div className="text-[10px] font-semibold text-slate-400 mb-1">背景底色与文字反色</div>
            <div className="flex flex-wrap items-center gap-1">
              {BG_SWATCHES.map((sw) => {
                const isSelected =
                  sw.kind === 'transparent'
                    ? style.bgKind === 'transparent'
                    : style.bgKind === 'solid' && style.bgColor.toLowerCase() === sw.color;
                return (
                  <button
                    key={sw.label}
                    type="button"
                    onClick={() =>
                      onChange({
                        presetId: 'custom',
                        bgKind: sw.kind,
                        bgColor: sw.color,
                        textColor: sw.darkText ? '#000000' : '#f8fafc',
                        subTextColor: sw.darkText ? '#1e293b' : '#cbd5e1',
                        borderColor: sw.darkText ? '#000000' : '#64748b',
                        gridColor: sw.darkText ? 'rgba(15, 23, 42, 0.14)' : 'rgba(148, 163, 184, 0.18)',
                      })
                    }
                    className={`text-[10px] px-2 py-0.5 rounded border transition-colors ${
                      isSelected
                        ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 font-semibold'
                        : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    {sw.label}
                  </button>
                );
              })}
              <label
                className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-300 cursor-pointer hover:border-slate-500"
                title="任意自定义底色"
              >
                <input
                  type="color"
                  value={style.bgColor.startsWith('#') ? style.bgColor : '#ffffff'}
                  onChange={(e) => {
                    const hex = e.target.value;
                    const dark = hexLuminance(hex) < 0.45;
                    onChange({
                      presetId: 'custom',
                      bgKind: 'solid',
                      bgColor: hex,
                      textColor: dark ? '#f8fafc' : '#000000',
                      subTextColor: dark ? '#cbd5e1' : '#1e293b',
                      borderColor: dark ? '#94a3b8' : '#000000',
                      gridColor: dark ? 'rgba(148, 163, 184, 0.18)' : 'rgba(15, 23, 42, 0.14)',
                    });
                  }}
                  className="w-3.5 h-3.5 bg-transparent border-0 p-0 cursor-pointer"
                />
                <span>自选</span>
              </label>
              <button
                type="button"
                onClick={() => {
                  const currentlyLightText = hexLuminance(style.textColor) > 0.5;
                  onChange({
                    presetId: 'custom',
                    textColor: currentlyLightText ? '#000000' : '#ffffff',
                    subTextColor: currentlyLightText ? '#1e293b' : '#e2e8f0',
                    borderColor: currentlyLightText ? '#000000' : '#cbd5e1',
                  });
                }}
                className="text-[10px] px-1.5 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-cyan-400/50"
                title="手动切换黑字/白字（透明底叠深浅 PPT 必备）"
              >
                {hexLuminance(style.textColor) > 0.5 ? '白字' : '黑字'}
              </button>
            </div>
          </div>

          {/* Font Family */}
          <div className="mb-2.5">
            <div className="text-[10px] font-semibold text-slate-400 mb-1">字体家族</div>
            <select
              value={style.fontFamily}
              onChange={(e) => onChange({ presetId: 'custom', fontFamily: e.target.value })}
              className="w-full text-[11px] bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-slate-100 outline-none focus:border-cyan-400"
            >
              {CHART_FONT_OPTIONS.map((f) => (
                <option key={f.short} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>

          {/* Font Size & Weight */}
          <div className="grid grid-cols-2 gap-2 mb-2.5">
            <div>
              <div className="flex items-center justify-between text-[10px] font-semibold text-slate-400 mb-1">
                <span>字号倍率</span>
                <span className="font-mono text-cyan-300">{Math.round(style.fontScale * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.85}
                max={1.45}
                step={0.05}
                value={style.fontScale}
                onChange={(e) => onChange({ presetId: 'custom', fontScale: parseFloat(e.target.value) })}
                className="w-full accent-cyan-400 cursor-pointer h-1.5"
              />
            </div>
            <div>
              <div className="text-[10px] font-semibold text-slate-400 mb-1">字体粗细</div>
              <div className="inline-flex w-full rounded-md border border-slate-700 overflow-hidden bg-slate-900">
                {(
                  [
                    ['400', '常规'],
                    ['600', '半粗'],
                    ['700', '粗体'],
                  ] as Array<[ChartFontWeight, string]>
                ).map(([w, lbl]) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => onChange({ presetId: 'custom', fontWeight: w })}
                    className={`flex-1 text-[10px] py-0.5 transition-colors ${
                      style.fontWeight === w
                        ? 'bg-cyan-500/25 text-cyan-200 font-bold'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Series Color Palette & Custom Colors */}
          <div className="mb-2.5">
            <div className="text-[10px] font-semibold text-slate-400 mb-1">数据曲线 / 柱状图配色方案</div>
            <div className="flex flex-wrap items-center gap-1 mb-1.5">
              {CHART_COLOR_PALETTES.map((pal) => {
                const active = style.paletteId === pal.id;
                return (
                  <button
                    key={pal.id}
                    type="button"
                    onClick={() =>
                      onChange({
                        paletteId: pal.id,
                        primaryColor: pal.primary,
                        secondaryColor: pal.secondary,
                        accentColor: pal.accent,
                      })
                    }
                    className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border transition-colors ${
                      active
                        ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 font-semibold'
                        : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: pal.primary }} />
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: pal.secondary }} />
                    <span>{pal.name}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2 text-[10px] text-slate-300">
              <label className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-700 bg-slate-900 cursor-pointer">
                <input
                  type="color"
                  value={style.primaryColor}
                  onChange={(e) => onChange({ paletteId: 'custom', primaryColor: e.target.value })}
                  className="w-3.5 h-3.5 bg-transparent border-0 p-0 cursor-pointer"
                />
                <span>主色/正值</span>
              </label>
              <label className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-700 bg-slate-900 cursor-pointer">
                <input
                  type="color"
                  value={style.secondaryColor}
                  onChange={(e) => onChange({ paletteId: 'custom', secondaryColor: e.target.value })}
                  className="w-3.5 h-3.5 bg-transparent border-0 p-0 cursor-pointer"
                />
                <span>辅色/负值</span>
              </label>
              <label className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-700 bg-slate-900 cursor-pointer">
                <input
                  type="color"
                  value={style.accentColor}
                  onChange={(e) => onChange({ paletteId: 'custom', accentColor: e.target.value })}
                  className="w-3.5 h-3.5 bg-transparent border-0 p-0 cursor-pointer"
                />
                <span>强调色</span>
              </label>
            </div>
          </div>

          {/* Axis Frame Style (Full Box vs L-Axes) */}
          <div className="mb-2.5">
            <div className="text-[10px] font-semibold text-slate-400 mb-1">坐标轴边框样式</div>
            <div className="inline-flex w-full rounded-md border border-slate-700 overflow-hidden bg-slate-900">
              {(
                [
                  ['box', '全轴封闭框 (四面框 · ACS/Origin)'],
                  ['l-axes', '左下双轴 (半开放 · Nature/简洁)'],
                ] as Array<[ChartAxisFrame, string]>
              ).map(([frame, lbl]) => (
                <button
                  key={frame}
                  type="button"
                  onClick={() => onChange({ axisFrame: frame })}
                  className={`flex-1 text-[10px] py-1 px-1.5 transition-colors ${
                    style.axisFrame === frame
                      ? 'bg-cyan-500/25 text-cyan-200 font-bold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {/* Grid toggle & Sync all */}
          <div className="flex items-center justify-between pt-2 border-t border-slate-800">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={style.showGrid}
                onChange={(e) => onChange({ presetId: 'custom', showGrid: e.target.checked })}
                className="accent-cyan-400"
              />
              <span>辅助网格线</span>
            </label>
            {onApplyAll && (
              <button
                type="button"
                onClick={() => {
                  onApplyAll();
                  setAppliedToast(true);
                  window.setTimeout(() => setAppliedToast(false), 1600);
                }}
                className="inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded-md bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/35 font-semibold"
              >
                {appliedToast ? <Check className="w-3 h-3 text-emerald-400" /> : null}
                <span>{appliedToast ? '已同步全部图表' : '应用到全站图表'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Floating Multi-Format Export Dropdown */}
      {openMenu === 'export' && (
        <div
          className="absolute right-0 top-full mt-1.5 z-50 w-[260px] rounded-xl bg-[#0a101e] border border-slate-700 shadow-2xl p-1.5 text-slate-100"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-2 py-1 text-[10px] font-semibold text-slate-400 border-b border-slate-800 mb-1">
            选择出版导出格式（保留当前底色/透明与字体）
          </div>
          {exportOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                setOpenMenu('none');
                onExport(opt.id);
              }}
              className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-800/90 text-left transition-colors"
            >
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-slate-100 truncate">{opt.label}</div>
                <div className="text-[10px] text-slate-400 truncate">{opt.desc}</div>
              </div>
              <span className="shrink-0 text-[9px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/25 font-mono">
                {opt.badge}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

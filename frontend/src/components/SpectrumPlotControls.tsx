import React, { useState } from 'react';
import { ChevronDown, ChevronRight, RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { SpectrumPlotSettings } from '../utils/spectrumPlotSettings';

interface SpectrumPlotControlsProps {
  settings: SpectrumPlotSettings;
  onChange: (patch: Partial<SpectrumPlotSettings>) => void;
  onReset: () => void;
  isUvVis: boolean;
  isIrLike: boolean;
  xDataRange: [number, number];
  yDataRange: [number, number];
  rightDataRange: [number, number];
  xInvalid?: boolean;
  yInvalid?: boolean;
  rightInvalid?: boolean;
  /** When true, renders expanded without outer card/header (e.g. inside FloatingPlotCard). */
  embedded?: boolean;
}

const inputCls =
  'w-full bg-slate-950 border border-slate-800 rounded-md px-2 py-1 text-[11px] font-mono text-slate-200 focus:outline-none focus:border-sky-500/70 disabled:opacity-40';

const Toggle: React.FC<{
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  title?: string;
}> = ({ checked, onChange, label, title }) => (
  <label
    title={title}
    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-slate-950/70 border border-slate-800 hover:border-slate-700 cursor-pointer select-none text-[11px] text-slate-300"
  >
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="accent-sky-500 w-3 h-3"
    />
    <span>{label}</span>
  </label>
);

const PrecisionSelect: React.FC<{
  value: number;
  onChange: (v: number) => void;
  allowAuto?: boolean;
}> = ({ value, onChange, allowAuto = true }) => (
  <select
    value={value}
    onChange={(e) => onChange(Number(e.target.value))}
    className={inputCls}
    title="坐标刻度的小数位数"
  >
    {allowAuto && <option value={-1}>自动</option>}
    {[0, 1, 2, 3, 4, 5, 6].map((n) => (
      <option key={n} value={n}>
        {n} 位小数
      </option>
    ))}
  </select>
);

const ColorField: React.FC<{
  value: string;
  paletteColor: string;
  onChange: (v: string) => void;
  label: string;
}> = ({ value, paletteColor, onChange, label }) => {
  const isTheme = !value;
  return (
    <div className="space-y-1">
      <div className="text-[10px] text-slate-400">{label}</div>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          value={value || paletteColor}
          onChange={(e) => onChange(e.target.value)}
          className="w-8 h-6 rounded border border-slate-700 bg-slate-950 cursor-pointer"
          title={label}
        />
        <span className="font-mono text-[10px] text-slate-300 flex-1 truncate">
          {isTheme ? `跟随主题 (${paletteColor})` : value}
        </span>
        <button
          type="button"
          onClick={() => onChange('')}
          disabled={isTheme}
          className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 disabled:opacity-35 cursor-pointer"
          title="恢复跟随全局样式配色"
        >
          主题
        </button>
      </div>
    </div>
  );
};

export const SpectrumPlotControls: React.FC<SpectrumPlotControlsProps> = ({
  settings,
  onChange,
  onReset,
  isUvVis,
  isIrLike,
  xDataRange,
  yDataRange,
  rightDataRange,
  xInvalid,
  yInvalid,
  rightInvalid,
  embedded = false,
}) => {
  const [open, setOpen] = useState(true);
  const effectiveOpen = embedded ? true : open;

  const parseNum = (raw: string): number | null => {
    const t = raw.trim();
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };

  return (
    <div
      className={
        embedded
          ? 'text-[11px] text-slate-300'
          : 'rounded-xl border border-slate-700/80 bg-[#080e1a] text-[11px] text-slate-300'
      }
    >
      {!embedded && (
        <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 text-[11.5px] font-semibold text-slate-200 cursor-pointer"
        >
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 text-sky-400" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-sky-400" />
          )}
          <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
          <span>光谱绘图控制（坐标轴 / 图层 / 颜色线宽 / 峰位标注）</span>
          <span className="text-[10px] font-normal text-slate-500">
            按谱类型独立记忆
          </span>
        </button>
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-500 hidden sm:inline">
            所有控件实时作用于屏幕与导出文件
          </span>
          <button
            type="button"
            onClick={onReset}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[10px] text-slate-300 cursor-pointer"
            title="恢复该谱类型的默认绘图参数"
          >
            <RotateCcw className="w-3 h-3" />
            <span>恢复默认</span>
          </button>
        </div>
      </div>
      )}

      {effectiveOpen && (
        <div className="px-3 pb-5 space-y-3 border-t border-slate-800/80 pt-2.5">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3">
            {/* X Axis */}
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-2 space-y-2">
              <div className="text-[11px] font-semibold text-sky-300">X 轴（{isIrLike ? '波数 cm⁻¹' : isUvVis ? '波长 nm' : '坐标'}）</div>
              <Toggle
                checked={settings.xAuto}
                onChange={(v) => onChange({ xAuto: v })}
                label={`自动范围 (${xDataRange[0].toPrecision(5)} ~ ${xDataRange[1].toPrecision(5)})`}
              />
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">X 最小值</label>
                  <input
                    type="number"
                    disabled={settings.xAuto}
                    value={settings.xMin ?? ''}
                    placeholder={xDataRange[0].toPrecision(5)}
                    onChange={(e) => onChange({ xMin: parseNum(e.target.value) })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">X 最大值</label>
                  <input
                    type="number"
                    disabled={settings.xAuto}
                    value={settings.xMax ?? ''}
                    placeholder={xDataRange[1].toPrecision(5)}
                    onChange={(e) => onChange({ xMax: parseNum(e.target.value) })}
                    className={inputCls}
                  />
                </div>
              </div>
              {xInvalid && (
                <div className="text-[10px] text-amber-300">
                  X 范围无效（最大值须大于最小值），已回退到自动范围。
                </div>
              )}
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">主刻度数</label>
                  <input
                    type="number"
                    min={2}
                    max={12}
                    value={settings.xTicks}
                    onChange={(e) =>
                      onChange({ xTicks: Number(e.target.value) || 5 })
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">刻度小数位</label>
                  <PrecisionSelect
                    value={settings.xPrecision}
                    onChange={(v) => onChange({ xPrecision: v })}
                    allowAuto={false}
                  />
                </div>
              </div>
              <div>
                <label className="text-[10px] text-slate-400 block mb-0.5">X 轴标题（留空用默认）</label>
                <input
                  type="text"
                  value={settings.xLabel}
                  placeholder={isIrLike ? 'Wavenumber (cm⁻¹)' : isUvVis ? 'Wavelength (nm)' : '默认轴标题'}
                  onChange={(e) => onChange({ xLabel: e.target.value })}
                  className={inputCls}
                />
              </div>
              <Toggle
                checked={settings.reverseX === null ? isIrLike : settings.reverseX}
                onChange={(v) => onChange({ reverseX: v })}
                label={settings.reverseX === null ? '反向 X 轴（按类型默认）' : '反向 X 轴（高 → 低）'}
              />
            </div>

            {/* Left Y Axis */}
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-2 space-y-2">
              <div className="text-[11px] font-semibold text-violet-300">左侧 Y 轴（强度 / ε）</div>
              <Toggle
                checked={settings.yAuto}
                onChange={(v) => onChange({ yAuto: v })}
                label={`自动范围 (${yDataRange[0].toPrecision(5)} ~ ${yDataRange[1].toPrecision(5)})`}
              />
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">Y 最小值</label>
                  <input
                    type="number"
                    disabled={settings.yAuto}
                    value={settings.yMin ?? ''}
                    placeholder={yDataRange[0].toPrecision(5)}
                    onChange={(e) => onChange({ yMin: parseNum(e.target.value) })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">Y 最大值</label>
                  <input
                    type="number"
                    disabled={settings.yAuto}
                    value={settings.yMax ?? ''}
                    placeholder={yDataRange[1].toPrecision(5)}
                    onChange={(e) => onChange({ yMax: parseNum(e.target.value) })}
                    className={inputCls}
                  />
                </div>
              </div>
              {yInvalid && (
                <div className="text-[10px] text-amber-300">
                  Y 范围无效（最大值须大于最小值），已回退到自动范围。
                </div>
              )}
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">主刻度数</label>
                  <input
                    type="number"
                    min={2}
                    max={12}
                    value={settings.yTicks}
                    onChange={(e) =>
                      onChange({ yTicks: Number(e.target.value) || 5 })
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">刻度小数位</label>
                  <PrecisionSelect
                    value={settings.yPrecision}
                    onChange={(v) => onChange({ yPrecision: v })}
                  />
                </div>
              </div>
              <div>
                <label className="text-[10px] text-slate-400 block mb-0.5">Y 轴标题（留空用默认）</label>
                <input
                  type="text"
                  value={settings.yLabel}
                  placeholder={isUvVis ? 'ε (L mol⁻¹ cm⁻¹)' : 'Intensity'}
                  onChange={(e) => onChange({ yLabel: e.target.value })}
                  className={inputCls}
                />
              </div>
              <Toggle
                checked={Boolean(settings.reverseY)}
                onChange={(v) => onChange({ reverseY: v })}
                label="反向 Y 轴（倒置 / 透射谱）"
                title="开启后 Y 轴最大值在下方、0 在上方，适合红外透过率 (%T) 风格"
              />
            </div>

            {/* Right Axis (UV-Vis oscillator strength f) */}
            <div
              className={`rounded-lg border border-slate-800 bg-slate-950/50 p-2 space-y-2 ${
                isUvVis ? '' : 'opacity-50'
              }`}
            >
              <div className="text-[11px] font-semibold text-rose-300">
                右侧 Y 轴（振子强度 f {isUvVis ? '· UV-Vis 双轴' : '· 当前谱类型不适用'}）
              </div>
              <Toggle
                checked={isUvVis && settings.showRightAxis}
                onChange={(v) => {
                  if (isUvVis) onChange({ showRightAxis: v });
                }}
                label="显示右侧 f 轴与右轴刻度"
                title="仅 UV-Vis 谱使用右侧振子强度 f 轴"
              />
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">f 最小值</label>
                  <input
                    type="number"
                    disabled={!isUvVis || !settings.showRightAxis || settings.rightAuto}
                    value={settings.rightMin ?? ''}
                    placeholder={rightDataRange[0].toPrecision(4)}
                    onChange={(e) => onChange({ rightMin: parseNum(e.target.value) })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">f 最大值</label>
                  <input
                    type="number"
                    disabled={!isUvVis || !settings.showRightAxis || settings.rightAuto}
                    value={settings.rightMax ?? ''}
                    placeholder={rightDataRange[1].toPrecision(4)}
                    onChange={(e) => onChange({ rightMax: parseNum(e.target.value) })}
                    className={inputCls}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Toggle
                  checked={settings.rightAuto}
                  onChange={(v) => onChange({ rightAuto: v })}
                  label="自动 f 范围"
                />
              </div>
              {isUvVis && settings.showRightAxis && rightInvalid && (
                <div className="text-[10px] text-amber-300">
                  右侧 f 范围无效，已回退到自动范围。
                </div>
              )}
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">右侧刻度数</label>
                  <input
                    type="number"
                    min={2}
                    max={12}
                    disabled={!isUvVis || !settings.showRightAxis}
                    value={settings.rightTicks}
                    onChange={(e) =>
                      onChange({ rightTicks: Number(e.target.value) || 5 })
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">刻度小数位</label>
                  <PrecisionSelect
                    value={settings.rightPrecision}
                    onChange={(v) => onChange({ rightPrecision: v })}
                    allowAuto={false}
                  />
                </div>
              </div>
              <div>
                <label className="text-[10px] text-slate-400 block mb-0.5">右轴标题（留空用默认）</label>
                <input
                  type="text"
                  disabled={!isUvVis}
                  value={settings.rightLabel}
                  placeholder="Oscillator Strength (f)"
                  onChange={(e) => onChange({ rightLabel: e.target.value })}
                  className={inputCls}
                />
              </div>
            </div>

            {/* Layer Visibility */}
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-2 space-y-2">
              <div className="text-[11px] font-semibold text-emerald-300">图层显示开关</div>
              <div className="flex flex-wrap gap-1.5">
                <Toggle
                  checked={settings.showCurve}
                  onChange={(v) => onChange({ showCurve: v })}
                  label="展宽包络曲线"
                />
                <Toggle
                  checked={settings.showFill}
                  onChange={(v) => onChange({ showFill: v })}
                  label="曲线下面积填充"
                />
                <Toggle
                  checked={settings.showSticks}
                  onChange={(v) => onChange({ showSticks: v })}
                  label="棒状跃迁 / 振动峰"
                />
                <Toggle
                  checked={settings.showAnnotations}
                  onChange={(v) => onChange({ showAnnotations: v })}
                  label="峰位数值标注"
                />
                <Toggle
                  checked={settings.showLegend}
                  onChange={(v) => onChange({ showLegend: v })}
                  label="图例"
                />
                <Toggle
                  checked={settings.showGrid}
                  onChange={(v) => onChange({ showGrid: v })}
                  label="网格线"
                />
              </div>
              <div className="text-[10px] text-slate-500 leading-relaxed">
                关闭棒状峰与峰位标注可得到干净的单曲线图；关闭面积填充与网格后适合叠加实验谱对比。
              </div>
            </div>
          </div>

          <div className="grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3">
            {/* Curve Style */}
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-2 space-y-2">
              <div className="text-[11px] font-semibold text-sky-300">包络曲线与填充样式</div>
              <ColorField
                label="曲线颜色"
                value={settings.curveColor}
                paletteColor="#0284c7"
                onChange={(v) => onChange({ curveColor: v })}
              />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">
                    线宽 ({settings.curveWidth.toFixed(1)} px)
                  </label>
                  <input
                    type="range"
                    min={0.4}
                    max={8}
                    step={0.1}
                    value={settings.curveWidth}
                    onChange={(e) => onChange({ curveWidth: Number(e.target.value) })}
                    className="w-full accent-sky-500 cursor-pointer"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">
                    不透明度 {Math.round(settings.curveOpacity * 100)}%
                  </label>
                  <input
                    type="range"
                    min={0.05}
                    max={1}
                    step={0.05}
                    value={settings.curveOpacity}
                    onChange={(e) => onChange({ curveOpacity: Number(e.target.value) })}
                    className="w-full accent-sky-500 cursor-pointer"
                  />
                </div>
              </div>
              <div>
                <label className="text-[10px] text-slate-400 block mb-0.5">
                  面积填充不透明度 {Math.round(settings.fillOpacity * 100)}%
                </label>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={settings.fillOpacity}
                  onChange={(e) => onChange({ fillOpacity: Number(e.target.value) })}
                  className="w-full accent-sky-500 cursor-pointer"
                />
              </div>
            </div>

            {/* Stick Style */}
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-2 space-y-2">
              <div className="text-[11px] font-semibold text-rose-300">棒状峰样式</div>
              <ColorField
                label="峰棒颜色"
                value={settings.stickColor}
                paletteColor="#e11d48"
                onChange={(v) => onChange({ stickColor: v })}
              />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">
                    线宽 ({settings.stickWidth.toFixed(1)} px)
                  </label>
                  <input
                    type="range"
                    min={0.4}
                    max={8}
                    step={0.1}
                    value={settings.stickWidth}
                    onChange={(e) => onChange({ stickWidth: Number(e.target.value) })}
                    className="w-full accent-rose-500 cursor-pointer"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">
                    不透明度 {Math.round(settings.stickOpacity * 100)}%
                  </label>
                  <input
                    type="range"
                    min={0.05}
                    max={1}
                    step={0.05}
                    value={settings.stickOpacity}
                    onChange={(e) => onChange({ stickOpacity: Number(e.target.value) })}
                    className="w-full accent-rose-500 cursor-pointer"
                  />
                </div>
              </div>
              <div className="text-[10px] text-slate-500">
                悬停峰棒会加粗并高亮，便于核对位置与强度。
              </div>
            </div>

            {/* Annotations */}
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-2 space-y-2">
              <div className="text-[11px] font-semibold text-amber-300">峰位标注</div>
              <ColorField
                label="标注文字颜色"
                value={settings.annotationColor}
                paletteColor="#dc2626"
                onChange={(v) => onChange({ annotationColor: v || '#dc2626' })}
              />
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">
                    最多标注峰数 (Top-N)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={settings.annotationTopN}
                    onChange={(e) =>
                      onChange({ annotationTopN: Number(e.target.value) || 1 })
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-0.5">
                    小数位
                  </label>
                  <select
                    value={settings.annotationPrecision}
                    onChange={(e) =>
                      onChange({ annotationPrecision: Number(e.target.value) })
                    }
                    className={inputCls}
                  >
                    {[0, 1, 2, 3, 4].map((n) => (
                      <option key={n} value={n}>
                        {n} 位
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="text-[10px] text-slate-400 block mb-0.5">
                  相对强度阈值 {settings.annotationThresholdPct}%（相对当前最强峰，0 = 不筛选）
                </label>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={settings.annotationThresholdPct}
                  onChange={(e) =>
                    onChange({ annotationThresholdPct: Number(e.target.value) })
                  }
                  className="w-full accent-amber-500 cursor-pointer"
                />
              </div>
              <Toggle
                checked={settings.annotationShowUnit}
                onChange={(v) => onChange({ annotationShowUnit: v })}
                label={isIrLike ? '标注附带 cm⁻¹ 单位' : '标注附带 nm 单位'}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SpectrumPlotControls;

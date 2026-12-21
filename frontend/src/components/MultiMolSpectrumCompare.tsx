import React, { useMemo, useRef, useState } from 'react';
import {
  Download,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../api/client';
import type { MoleculeInspection, SpectrumCurve } from '../types/quantum';
import { FloatingPlotCard } from './FloatingPlotCard';
import { niceStep, normalizeCurveValues } from '../utils/plotMath';

export interface SpectrumSeriesItem {
  id: string;
  filePath: string;
  label: string;
  color: string;
  visible: boolean;
  lineWidth: number;
  curve: SpectrumCurve;
}

const SERIES_PALETTE = [
  '#0ea5e9', // sky blue (like O1-Br in Nat. Commun.)
  '#10b981', // green (like Y6)
  '#1e293b', // charcoal black (like BTPSV-4F)
  '#ef4444', // red (like BTPSeV-4F)
  '#8b5cf6', // violet
  '#f97316', // orange
  '#ec4899', // pink
  '#eab308', // amber
];

export const MultiMolSpectrumCompare: React.FC<{
  currentInspection: MoleculeInspection | null;
  defaultSpecType: string;
  defaultBroadening: 'Gaussian' | 'Lorentzian';
  defaultFwhm: number;
}> = ({ currentInspection, defaultSpecType, defaultBroadening, defaultFwhm }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [series, setSeries] = useState<SpectrumSeriesItem[]>([]);
  const [specType, setSpecType] = useState(defaultSpecType || 'UV-Vis');
  const [broadening, setBroadening] = useState<'Gaussian' | 'Lorentzian'>(defaultBroadening);
  const [fwhm, setFwhm] = useState(defaultFwhm);
  const [normalize, setNormalize] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Floating plot customization state
  const [xAuto, setXAuto] = useState(true);
  const [xMinManual, setXMinManual] = useState(300);
  const [xMaxManual, setXMaxManual] = useState(1100);
  const [yAuto, setYAuto] = useState(true);
  const [yMinManual, setYMinManual] = useState(0);
  const [yMaxManual, setYMaxManual] = useState(1.05);
  const [reverseX, setReverseX] = useState(defaultSpecType === 'IR' || defaultSpecType === 'VCD');
  const [reverseY, setReverseY] = useState(defaultSpecType === 'IR');
  const [showLegend, setShowLegend] = useState(true);
  const [showGrid, setShowGrid] = useState(false);
  const [globalLineWidth, setGlobalLineWidth] = useState(2.2);
  const [fontSize, setFontSize] = useState(13);
  const [exportBg, setExportBg] = useState<'#ffffff' | 'transparent'>('#ffffff');

  const addFile = async (filePath: string, fileName: string) => {
    setError(null);
    if (series.some((s) => s.filePath === filePath && s.curve.spectrum_type === specType)) {
      setError(`已添加过 ${fileName} 的 ${specType} 光谱（已自动去重）。`);
      return;
    }
    setBusy(true);
    try {
      const res = await api.calculateSpectrum({
        file_path: filePath,
        spec_type: specType,
        fwhm,
        broadening,
      });
      if (!res.curve || res.curve.x_values.length === 0) {
        setError(`文件 ${fileName} 未解析出有效的 ${specType} 光谱曲线。`);
        return;
      }
      const cleanName = fileName.replace(/\.[^.]+$/, '');
      setSeries((prev) => [
        ...prev,
        {
          id: `${filePath}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          filePath,
          label: cleanName,
          color: SERIES_PALETTE[prev.length % SERIES_PALETTE.length],
          visible: true,
          lineWidth: globalLineWidth,
          curve: res.curve,
        },
      ]);
    } catch (e: any) {
      setError(e?.message || `加载光谱失败: ${fileName}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAddFromDisk = async () => {
    try {
      const dlg = await api.openNativeFileDialog();
      if (dlg.cancelled || !dlg.file_path) return;
      const name = dlg.file_path.split(/[\\/]/).pop() || dlg.file_path;
      await addFile(dlg.file_path, name);
    } catch (e: any) {
      setError(e?.message || '打开文件选择框失败');
    }
  };

  const visibleSeries = useMemo(() => series.filter((s) => s.visible), [series]);

  const svgW = 780;
  const svgH = 420;
  const padL = 78;
  const padR = 28;
  const legendRows = showLegend && visibleSeries.length > 0 ? Math.ceil(visibleSeries.length / 3) : 0;
  const padT = legendRows > 0 ? 26 + legendRows * 18 : 24;
  const padB = 56;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const { xMin, xMax, yMin, yMax, xTicks, yTicks } = useMemo(() => {
    let loX = Infinity;
    let hiX = -Infinity;
    let loY = Infinity;
    let hiY = -Infinity;

    for (const s of visibleSeries) {
      const xs = s.curve.x_values;
      const ys = s.curve.y_values;
      const normYs = normalizeCurveValues(ys, normalize);
      for (let i = 0; i < xs.length; i++) {
        const xv = xs[i];
        const yv = normYs[i];
        if (Number.isFinite(xv) && Number.isFinite(yv)) {
          if (xv < loX) loX = xv;
          if (xv > hiX) hiX = xv;
          if (yv < loY) loY = yv;
          if (yv > hiY) hiY = yv;
        }
      }
    }

    if (!Number.isFinite(loX)) {
      loX = 300;
      hiX = 1100;
      loY = 0;
      hiY = 1;
    }

    const effXMin = !xAuto && xMaxManual > xMinManual ? xMinManual : loX;
    const effXMax = !xAuto && xMaxManual > xMinManual ? xMaxManual : hiX;
    const effYMin = !yAuto && yMaxManual > yMinManual ? yMinManual : normalize ? Math.min(0, loY) : loY;
    const effYMax = !yAuto && yMaxManual > yMinManual ? yMaxManual : hiY * 1.06;

    const sx = niceStep(Math.max(1e-6, effXMax - effXMin), 7);
    const sy = niceStep(Math.max(1e-6, effYMax - effYMin), 5);
    const xt: number[] = [];
    for (let v = Math.ceil(effXMin / sx) * sx; v <= effXMax + sx * 0.001; v += sx) xt.push(Number(v.toFixed(6)));
    const yt: number[] = [];
    for (let v = Math.ceil(effYMin / sy) * sy; v <= effYMax + sy * 0.001; v += sy) yt.push(Number(v.toFixed(6)));

    return { xMin: effXMin, xMax: effXMax, yMin: effYMin, yMax: effYMax, xTicks: xt, yTicks: yt };
  }, [visibleSeries, normalize, xAuto, xMinManual, xMaxManual, yAuto, yMinManual, yMaxManual]);

  const mapX = (x: number) => {
    const t = (x - xMin) / Math.max(1e-9, xMax - xMin);
    return padL + (reverseX ? 1 - t : t) * plotW;
  };
  const mapY = (y: number) => {
    const t = (y - yMin) / Math.max(1e-9, yMax - yMin);
    return padT + (reverseY ? t : 1 - t) * plotH;
  };

  const xLabel =
    specType === 'UV-Vis' || specType === 'ECD'
      ? 'Wavelength (nm)'
      : specType === 'IR' || specType === 'Raman' || specType === 'VCD'
        ? 'Wavenumber (cm⁻¹)'
        : visibleSeries[0]?.curve.x_label || 'X';
  const yLabel = normalize
    ? 'Normalized Absorption'
    : visibleSeries[0]?.curve.y_label || 'Intensity';

  const downloadSvg = () => {
    if (!svgRef.current) return;
    const str = new XMLSerializer().serializeToString(svgRef.current);
    const url = URL.createObjectURL(new Blob([str], { type: 'image/svg+xml;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `wavecraft_spectrum_overlay_${specType}_${series.length}mols.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadPng = () => {
    if (!svgRef.current) return;
    const str = new XMLSerializer().serializeToString(svgRef.current);
    const url = URL.createObjectURL(new Blob([str], { type: 'image/svg+xml;charset=utf-8' }));
    const img = new Image();
    const scale = 4;
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = svgW * scale;
      canvas.height = svgH * scale;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        if (exportBg !== 'transparent') {
          ctx.fillStyle = exportBg;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = `wavecraft_spectrum_overlay_${specType}_${series.length}mols.png`;
        a.click();
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  return (
    <div className="space-y-4">
      <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={specType}
            onChange={(e) => {
              const t = e.target.value;
              setSpecType(t);
              setReverseX(t === 'IR' || t === 'VCD');
              setReverseY(t === 'IR');
            }}
            className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="UV-Vis">UV-Vis</option>
            <option value="IR">IR</option>
            <option value="Raman">Raman</option>
            <option value="ECD">ECD</option>
            <option value="VCD">VCD</option>
          </select>
          <select
            value={broadening}
            onChange={(e) => setBroadening(e.target.value as 'Gaussian' | 'Lorentzian')}
            className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="Gaussian">高斯展宽</option>
            <option value="Lorentzian">洛伦兹展宽</option>
          </select>
          <label className="flex items-center gap-1 text-xs text-slate-400">
            <span>FWHM</span>
            <input
              type="number"
              min={1}
              max={200}
              value={fwhm}
              onChange={(e) => setFwhm(Number(e.target.value))}
              className="w-14 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 font-mono text-slate-100"
            />
          </label>

          <button
            type="button"
            disabled={busy || !currentInspection}
            onClick={() => currentInspection && addFile(currentInspection.file_path, currentInspection.file_name)}
            className="px-3 py-1.5 rounded-xl bg-sky-500/20 border border-sky-400/40 text-sky-200 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加当前</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleAddFromDisk}
            className="px-3 py-1.5 rounded-xl bg-violet-500/20 border border-violet-400/40 text-violet-200 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
            <span>从磁盘叠加</span>
          </button>

          <label className="flex items-center gap-1.5 text-xs text-emerald-200 bg-emerald-500/10 border border-emerald-400/30 rounded-xl px-2.5 py-1.5 cursor-pointer">
            <input type="checkbox" checked={normalize} onChange={(e) => setNormalize(e.target.checked)} className="accent-emerald-400" />
            <span>归一化 (0–1)</span>
          </label>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-400/35 text-amber-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>绘图参数</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={series.length === 0}
            onClick={downloadPng}
            className="px-3 py-1.5 rounded-xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>PNG</span>
          </button>
          <button
            type="button"
            disabled={series.length === 0}
            onClick={downloadSvg}
            className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>SVG</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-1.5">
          {error}
        </div>
      )}

      <FloatingPlotCard
        open={settingsOpen}
        title={`多分子光谱叠加对比 · ${specType} 绘图参数`}
        subtitle="拖动移动与右下角缩放 · 实时生效"
        storageKey="multimol_spectrum_plot_card"
        onClose={() => setSettingsOpen(false)}
        onReset={() => {
          setXAuto(true);
          setYAuto(true);
          setReverseX(specType === 'IR' || specType === 'VCD');
          setReverseY(specType === 'IR');
          setShowLegend(true);
          setShowGrid(false);
          setGlobalLineWidth(2.2);
          setFontSize(13);
          setExportBg('#ffffff');
        }}
      >
        <div className="grid grid-cols-[repeat(auto-fit,minmax(175px,1fr))] gap-3 text-xs">
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 space-y-2">
            <div className="font-semibold text-sky-300">X 轴范围与方向</div>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={xAuto} onChange={(e) => setXAuto(e.target.checked)} className="accent-sky-400" />
              <span>自动 X 范围</span>
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <input type="number" disabled={xAuto} value={xAuto ? Math.round(xMin) : xMinManual} onChange={(e) => setXMinManual(Number(e.target.value))} className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 font-mono disabled:opacity-40" />
              <input type="number" disabled={xAuto} value={xAuto ? Math.round(xMax) : xMaxManual} onChange={(e) => setXMaxManual(Number(e.target.value))} className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 font-mono disabled:opacity-40" />
            </div>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={reverseX} onChange={(e) => setReverseX(e.target.checked)} className="accent-sky-400" />
              <span>反向 X 轴</span>
            </label>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 space-y-2">
            <div className="font-semibold text-violet-300">Y 轴范围与方向</div>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={yAuto} onChange={(e) => setYAuto(e.target.checked)} className="accent-violet-400" />
              <span>自动 Y 范围</span>
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <input type="number" step={0.1} disabled={yAuto} value={yAuto ? Number(yMin.toFixed(2)) : yMinManual} onChange={(e) => setYMinManual(Number(e.target.value))} className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 font-mono disabled:opacity-40" />
              <input type="number" step={0.1} disabled={yAuto} value={yAuto ? Number(yMax.toFixed(2)) : yMaxManual} onChange={(e) => setYMaxManual(Number(e.target.value))} className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 font-mono disabled:opacity-40" />
            </div>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={reverseY} onChange={(e) => setReverseY(e.target.checked)} className="accent-violet-400" />
              <span>反向 Y 轴</span>
            </label>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 space-y-2">
            <div className="font-semibold text-emerald-300">曲线与图例</div>
            <label className="block space-y-0.5">
              <span className="text-[10px] text-slate-400">全局线宽 ({globalLineWidth.toFixed(1)} px)</span>
              <input type="range" min={1.0} max={5.0} step={0.2} value={globalLineWidth} onChange={(e) => setGlobalLineWidth(Number(e.target.value))} className="w-full accent-emerald-400" />
            </label>
            <label className="block space-y-0.5">
              <span className="text-[10px] text-slate-400">字号 ({fontSize} px)</span>
              <input type="range" min={10} max={18} step={1} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} className="w-full accent-emerald-400" />
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={showLegend} onChange={(e) => setShowLegend(e.target.checked)} className="accent-emerald-400" />
              <span>显示图例</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} className="accent-emerald-400" />
              <span>显示网格线</span>
            </label>
            <select value={exportBg} onChange={(e) => setExportBg(e.target.value as '#ffffff' | 'transparent')} className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200">
              <option value="#ffffff">纯白底导出</option>
              <option value="transparent">透明底导出</option>
            </select>
          </div>
        </div>
      </FloatingPlotCard>

      {/* Publication Overlay SVG */}
      <div
        className="glass-panel rounded-2xl p-4 overflow-x-auto"
        onContextMenu={(e) => {
          e.preventDefault();
          setSettingsOpen(true);
        }}
      >
        {visibleSeries.length === 0 ? (
          <div className="h-[300px] flex flex-col items-center justify-center text-xs text-slate-400 gap-2">
            <span>选择光谱类型（如 UV-Vis），点击「添加当前」或「从磁盘叠加」载入 2 个及以上分子的输出文件（.out/.log/.txt/.csv）。</span>
            <span className="text-[11px] text-slate-500">默认开启 0–1 归一化对比，可像 Nature Communications 论文一样直接叠加比较红移/蓝移趋势。</span>
          </div>
        ) : (
          <div className="w-full max-w-full rounded-xl border border-slate-300/80 shadow-lg overflow-hidden" style={{ backgroundColor: exportBg === 'transparent' ? 'transparent' : '#ffffff' }}>
            <svg ref={svgRef} width={svgW} height={svgH} viewBox={`0 0 ${svgW} ${svgH}`} className="w-full max-h-[62vh] h-auto block" xmlns="http://www.w3.org/2000/svg" style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}>
              <defs>
                <clipPath id="wc-multi-spec-clip">
                  <rect x={padL} y={padT} width={plotW} height={plotH} />
                </clipPath>
              </defs>
              {exportBg !== 'transparent' && <rect x={0} y={0} width={svgW} height={svgH} fill={exportBg} />}

              {showGrid &&
                yTicks.map((t) => (
                  <line key={`gy-${t}`} x1={padL} y1={mapY(t)} x2={padL + plotW} y2={mapY(t)} stroke="#e2e8f0" strokeWidth={1} />
                ))}
              {showGrid &&
                xTicks.map((t) => (
                  <line key={`gx-${t}`} x1={mapX(t)} y1={padT} x2={mapX(t)} y2={padT + plotH} stroke="#e2e8f0" strokeWidth={1} />
                ))}

              {/* Curves */}
              <g clipPath="url(#wc-multi-spec-clip)">
                {visibleSeries.map((s) => {
                  const xs = s.curve.x_values;
                  const ys = s.curve.y_values;
                  const normYs = normalizeCurveValues(ys, normalize);
                  const pts: string[] = [];
                  for (let i = 0; i < xs.length; i++) {
                    const xv = xs[i];
                    const yv = normYs[i];
                    if (Number.isFinite(xv) && Number.isFinite(yv)) {
                      pts.push(`${mapX(xv).toFixed(2)},${mapY(yv).toFixed(2)}`);
                    }
                  }
                  return (
                    <polyline
                      key={s.id}
                      fill="none"
                      stroke={s.color}
                      strokeWidth={s.lineWidth || globalLineWidth}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      points={pts.join(' ')}
                    />
                  );
                })}
              </g>

              {/* Journal box frame */}
              <rect x={padL} y={padT} width={plotW} height={plotH} fill="none" stroke="#0f172a" strokeWidth={2} />

              {/* X ticks */}
              {xTicks.map((t) => {
                const x = mapX(t);
                return (
                  <g key={`xt-${t}`}>
                    <line x1={x} y1={padT + plotH} x2={x} y2={padT + plotH + 6} stroke="#0f172a" strokeWidth={1.6} />
                    <text x={x} y={padT + plotH + 22} textAnchor="middle" fontSize={fontSize} fontWeight="bold" fill="#0f172a">
                      {Math.abs(t) >= 10 ? Math.round(t) : t.toFixed(1)}
                    </text>
                  </g>
                );
              })}

              {/* Y ticks */}
              {yTicks.map((t) => {
                const y = mapY(t);
                return (
                  <g key={`yt-${t}`}>
                    <line x1={padL - 6} y1={y} x2={padL} y2={y} stroke="#0f172a" strokeWidth={1.6} />
                    <text x={padL - 10} y={y + 4.5} textAnchor="end" fontSize={fontSize} fontWeight="bold" fill="#0f172a">
                      {normalize ? t.toFixed(1) : Math.abs(t) >= 100 ? Math.round(t) : t.toFixed(1)}
                    </text>
                  </g>
                );
              })}

              {/* Axis Titles */}
              <text x={padL + plotW / 2} y={svgH - 12} textAnchor="middle" fontSize={fontSize + 1} fontWeight="bold" fill="#0f172a">
                {xLabel}
              </text>
              <text
                x={22}
                y={padT + plotH / 2}
                textAnchor="middle"
                fontSize={fontSize + 1}
                fontWeight="bold"
                fill="#0f172a"
                transform={`rotate(-90 22 ${padT + plotH / 2})`}
              >
                {yLabel}
              </text>

              {/* Legend anchored cleanly above plot area (never occludes peaks) */}
              {showLegend && visibleSeries.length > 0 && (
                <g transform={`translate(${padL}, 18)`}>
                  {visibleSeries.map((s, i) => {
                    const colCount = Math.max(1, Math.min(visibleSeries.length, 3));
                    const colW = plotW / colCount;
                    const cx = (i % colCount) * colW;
                    const cy = Math.floor(i / colCount) * 16;
                    return (
                      <g key={`leg-${s.id}`} transform={`translate(${cx}, ${cy})`}>
                        <line x1={0} y1={0} x2={22} y2={0} stroke={s.color} strokeWidth={2.6} />
                        <text x={28} y={4} fontSize={Math.max(10, fontSize - 1)} fontWeight="bold" fill="#0f172a">
                          {s.label.length > 26 ? `${s.label.slice(0, 25)}…` : s.label}
                        </text>
                      </g>
                    );
                  })}
                </g>
              )}
            </svg>
          </div>
        )}
      </div>

      {/* Curve List */}
      {series.length > 0 && (
        <div className="glass-panel rounded-2xl p-4 space-y-2">
          <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
            已叠加光谱曲线 ({series.length}) — 可独立调色、改图例名、显隐
          </h3>
          <div className="space-y-1.5">
            {series.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-950/70 border border-slate-800 px-3 py-1.5 text-xs">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setSeries((prev) => prev.map((x) => (x.id === s.id ? { ...x, visible: !x.visible } : x)))
                    }
                    className="text-slate-300 hover:text-white cursor-pointer"
                  >
                    {s.visible ? <Eye className="w-4 h-4 text-sky-400" /> : <EyeOff className="w-4 h-4 text-slate-600" />}
                  </button>
                  <input
                    type="color"
                    value={s.color}
                    onChange={(e) =>
                      setSeries((prev) => prev.map((x) => (x.id === s.id ? { ...x, color: e.target.value } : x)))
                    }
                    className="w-6 h-5 rounded bg-transparent border border-slate-700 cursor-pointer"
                  />
                  <input
                    value={s.label}
                    onChange={(e) =>
                      setSeries((prev) => prev.map((x) => (x.id === s.id ? { ...x, label: e.target.value } : x)))
                    }
                    className="w-40 bg-slate-900 border border-slate-700 rounded-lg px-2 py-0.5 font-semibold text-slate-100"
                  />
                  <span className="font-mono text-[11px] text-slate-500">{s.curve.spectrum_type} · {s.curve.peaks.length} 峰</span>
                </div>
                <button
                  type="button"
                  onClick={() => setSeries((prev) => prev.filter((x) => x.id !== s.id))}
                  className="p-1 rounded bg-rose-500/10 border border-rose-500/30 text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

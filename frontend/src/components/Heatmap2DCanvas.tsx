import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2 } from 'lucide-react';
import { Tooltip } from './Tooltip';
import { ChartStyleToolbar } from './ChartStyleToolbar';
import { useChartStyle } from '../utils/chartTheme';
import { exportCanvasFigure, type ExportFigureFormat } from '../utils/figureExport';
import type { BondLink, Slice2DData } from '../types/quantum';

export type ColormapName =
  | 'viridis'
  | 'plasma'
  | 'inferno'
  | 'magma'
  | 'multiwfn-rainbow'
  | 'coolwarm'
  | 'rdbu'
  | 'bwr'
  | 'custom';

export type SliceScaleMode = 'auto' | 'log' | 'linear';

interface Heatmap2DCanvasProps {
  slice: Slice2DData | null;
  colormap: ColormapName;
  bonds?: BondLink[];
  showAtoms?: boolean;
  showContours?: boolean;
  funcName?: string;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [128, 128, 128];
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function sampleStops(stops: [number, number, number][], t: number): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (stops.length - 1);
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const c0 = stops[idx];
  const c1 = stops[Math.min(stops.length - 1, idx + 1)];
  return [
    Math.round(lerp(c0[0], c1[0], frac)),
    Math.round(lerp(c0[1], c1[1], frac)),
    Math.round(lerp(c0[2], c1[2], frac)),
  ];
}

const PALETTES: Record<Exclude<ColormapName, 'custom'>, [number, number, number][]> = {
  viridis: [
    [68, 1, 84],
    [59, 82, 139],
    [33, 145, 140],
    [94, 201, 98],
    [253, 231, 37],
  ],
  plasma: [
    [13, 8, 135],
    [126, 3, 168],
    [204, 71, 120],
    [248, 149, 64],
    [240, 249, 33],
  ],
  inferno: [
    [0, 0, 4],
    [87, 16, 110],
    [188, 55, 84],
    [249, 142, 9],
    [252, 255, 164],
  ],
  magma: [
    [0, 0, 4],
    [81, 18, 124],
    [183, 55, 121],
    [252, 137, 97],
    [252, 253, 191],
  ],
  // Classic Multiwfn Blue -> Cyan -> Green -> Yellow -> Red publication palette (ELF / LOL / log-rho)
  'multiwfn-rainbow': [
    [12, 24, 140],
    [0, 122, 224],
    [0, 206, 209],
    [40, 205, 65],
    [250, 224, 30],
    [235, 72, 36],
    [165, 10, 25],
  ],
  coolwarm: [
    [59, 76, 192],
    [141, 176, 254],
    [240, 240, 240],
    [244, 154, 123],
    [180, 4, 38],
  ],
  rdbu: [
    [103, 0, 31],
    [214, 96, 77],
    [247, 247, 247],
    [67, 147, 195],
    [5, 48, 97],
  ],
  bwr: [
    [15, 65, 225],
    [120, 175, 252],
    [252, 252, 252],
    [250, 132, 122],
    [215, 20, 38],
  ],
};

function formatTickValue(v: number, isLog: boolean): string {
  if (isLog) {
    return `10^${v.toFixed(1)}`;
  }
  const abs = Math.abs(v);
  if (abs === 0) return '0';
  if (abs >= 0.01 && abs < 100) return v.toFixed(2);
  return v.toExponential(1);
}

export const Heatmap2DCanvas: React.FC<Heatmap2DCanvasProps> = ({
  slice,
  colormap,
  bonds = [],
  showAtoms = true,
  showContours = true,
  funcName,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    u: number;
    v: number;
    value: number;
  } | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [scaleMode, setScaleMode] = useState<SliceScaleMode>('auto');
  const [showAtomLabels, setShowAtomLabels] = useState<boolean>(false);
  const [planeNearOnly, setPlaneNearOnly] = useState<boolean>(true);
  const [planeCutoff, setPlaneCutoff] = useState<number>(1.2);
  const [customLow, setCustomLow] = useState<string>('#0f172a');
  const [customMid, setCustomMid] = useState<string>('#22d3ee');
  const [customHigh, setCustomHigh] = useState<string>('#facc15');
  const { style, updateStyle, applyToAll } = useChartStyle();

  // Auto-enable atom labels only for small molecules (<= 24 atoms)
  useEffect(() => {
    if (slice) {
      setShowAtomLabels(slice.projected_atoms.length <= 24);
      setPlaneNearOnly(slice.projected_atoms.length > 24);
    }
  }, [slice?.projected_atoms.length]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isMaximized) {
        setIsMaximized(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMaximized]);

  // Compute robust statistical bounds (eliminating nuclear cusp washout on rho(r) & ESP!)
  const fieldStats = useMemo(() => {
    if (!slice || slice.values.length === 0) {
      return { useLog: false, vmin: 0, vmax: 1, modeLabel: '线性' };
    }
    const vals = slice.values;
    const rawMin = slice.slice_min;
    const rawMax = slice.slice_max;
    const sorted = Array.from(vals).filter(Number.isFinite).sort((a, b) => a - b);
    const pct = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))] ?? 0;

    const p02 = pct(0.02);
    const p95 = pct(0.95);
    const p98 = pct(0.98);
    const p995 = pct(0.995);

    const isNonNegative = rawMin >= -1e-7;
    const isHeavyTailedPositive = isNonNegative && rawMax > Math.max(p95 * 6, 0.8);
    const wantsLog = scaleMode === 'log' || (scaleMode === 'auto' && isHeavyTailedPositive);

    if (wantsLog) {
      // Multiwfn publication log10 scale (e.g. rho(r) from 1e-3 to 1.0 a.u.)
      const posVals = sorted.filter((v) => v > 1e-6);
      const hi = posVals.length ? Math.min(Math.max(p995, 0.25), Math.max(rawMax, 1.0)) : 1.0;
      const lo = posVals.length ? Math.max(1e-4, Math.min(1e-3, hi * 1e-3)) : 1e-3;
      return {
        useLog: true,
        vmin: Math.log10(lo),
        vmax: Math.log10(Math.max(hi, lo * 10)),
        modeLabel: scaleMode === 'auto' ? '自动对数 log₁₀ (Multiwfn 出版级)' : '对数刻度 log₁₀',
      };
    }

    if (scaleMode === 'auto') {
      if (rawMin < -1e-6 && rawMax > 1e-6) {
        // Signed diverging field (ESP / Laplacian / Orbital): clip nuclear spikes via P98 symmetric bound
        const symBound = Math.max(Math.abs(p02), Math.abs(p98), 1e-4);
        return {
          useLog: false,
          vmin: -symBound,
          vmax: symBound,
          modeLabel: '自动对称 P98 抗尖峰',
        };
      }
      // Bounded positive field like ELF / LOL ([0, 1])
      if (rawMin >= -1e-4 && rawMax <= 1.05) {
        return { useLog: false, vmin: 0, vmax: 1, modeLabel: '标准 [0, 1] 刻度' };
      }
      const lo = p02;
      const hi = Math.max(p98, lo + 1e-6);
      return { useLog: false, vmin: lo, vmax: hi, modeLabel: '自动 P2-P98 缩放' };
    }

    // Strict linear raw range
    let vmin = rawMin;
    let vmax = rawMax <= rawMin ? rawMin + 1e-6 : rawMax;
    if ((colormap === 'coolwarm' || colormap === 'rdbu' || colormap === 'bwr') && vmin < 0 && vmax > 0) {
      const m = Math.max(Math.abs(vmin), Math.abs(vmax));
      vmin = -m;
      vmax = m;
    }
    return { useLog: false, vmin, vmax, modeLabel: '原始线性' };
  }, [slice, scaleMode, colormap]);

  const activeStops: [number, number, number][] = useMemo(() => {
    if (colormap === 'custom') {
      return [hexToRgb(customLow), hexToRgb(customMid), hexToRgb(customHigh)];
    }
    return PALETTES[colormap] ?? PALETTES.viridis;
  }, [colormap, customLow, customMid, customHigh]);

  const handleExport = (format: ExportFigureFormat) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    exportCanvasFigure(canvas, `wavecraft_2d_slice_${colormap}`, format, style.bgKind === 'transparent');
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !slice || slice.width < 2 || slice.height < 2) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    const padL = 62;
    const padR = 104;
    const padT = 24;
    const padB = 48;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    ctx.clearRect(0, 0, W, H);
    if (style.bgKind === 'solid') {
      ctx.fillStyle = style.bgColor;
      ctx.fillRect(0, 0, W, H);
    }

    const { useLog, vmin, vmax } = fieldStats;
    const invSpan = 1 / Math.max(1e-9, vmax - vmin);
    const mapValue = (v: number) => {
      if (useLog) {
        const lv = Math.log10(Math.max(1e-8, Math.abs(v)));
        return (lv - vmin) * invSpan;
      }
      return (v - vmin) * invSpan;
    };

    // High-resolution smooth bilinear heatmap image
    const imgData = ctx.createImageData(plotW, plotH);
    const sw = slice.width;
    const sh = slice.height;
    const vals = slice.values;
    const normGrid = new Float32Array(plotW * plotH);

    for (let py = 0; py < plotH; py++) {
      const fy = ((plotH - 1 - py) / Math.max(1, plotH - 1)) * (sh - 1);
      const y0 = Math.floor(fy);
      const y1 = Math.min(sh - 1, y0 + 1);
      const ty = fy - y0;

      for (let px = 0; px < plotW; px++) {
        const fx = (px / Math.max(1, plotW - 1)) * (sw - 1);
        const x0 = Math.floor(fx);
        const x1 = Math.min(sw - 1, x0 + 1);
        const tx = fx - x0;

        const v00 = vals[y0 * sw + x0] ?? 0;
        const v10 = vals[y0 * sw + x1] ?? 0;
        const v01 = vals[y1 * sw + x0] ?? 0;
        const v11 = vals[y1 * sw + x1] ?? 0;
        const v = lerp(lerp(v00, v10, tx), lerp(v01, v11, tx), ty);
        const norm = Math.max(0, Math.min(1, mapValue(v)));
        normGrid[py * plotW + px] = norm;

        const [r, g, b] = sampleStops(activeStops, norm);
        const off = (py * plotW + px) * 4;
        imgData.data[off] = r;
        imgData.data[off + 1] = g;
        imgData.data[off + 2] = b;
        imgData.data[off + 3] = 255;
      }
    }
    ctx.putImageData(imgData, padL, padT);

    // Strictly clip contours & molecular overlay inside plot viewport so NOTHING leaks over axes
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // Smooth contour lines computed in scaled space (Multiwfn publication style)
    if (showContours) {
      const levels = 10;
      ctx.fillStyle = colormap === 'bwr' || colormap === 'rdbu' || colormap === 'coolwarm'
        ? 'rgba(15,23,42,0.34)'
        : 'rgba(255,255,255,0.34)';
      for (let py = 1; py < plotH - 1; py++) {
        const rowOff = py * plotW;
        for (let px = 1; px < plotW - 1; px++) {
          const b0 = Math.floor(normGrid[rowOff + px] * levels);
          const b1 = Math.floor(normGrid[rowOff + px + 1] * levels);
          const b2 = Math.floor(normGrid[rowOff + plotW + px] * levels);
          if (b0 !== b1 || b0 !== b2) {
            ctx.fillRect(padL + px, padT + py, 1, 1);
          }
        }
      }
    }

    // Projected Molecular Skeleton + Atoms
    const [uMin, uMax, vMin, vMax] = slice.extent;
    if (showAtoms && uMax > uMin && vMax > vMin) {
      const atomMap = new Map<number, { px: number; py: number; dist: number; symbol: string; index: number }>();
      for (const a of slice.projected_atoms) {
        if (planeNearOnly && a.dist_to_plane > planeCutoff) continue;
        const px = padL + ((a.u - uMin) / (uMax - uMin)) * plotW;
        const py = padT + (1 - (a.v - vMin) / (vMax - vMin)) * plotH;
        atomMap.set(a.index, { px, py, dist: a.dist_to_plane, symbol: a.symbol, index: a.index });
      }

      // Draw molecular covalent bonds first (clean publication skeleton!)
      if (bonds.length > 0) {
        ctx.lineCap = 'round';
        for (const b of bonds) {
          const a1 = atomMap.get(b.atom1);
          const a2 = atomMap.get(b.atom2);
          if (!a1 || !a2) continue;
          const close = a1.dist < 0.7 && a2.dist < 0.7;
          ctx.beginPath();
          ctx.moveTo(a1.px, a1.py);
          ctx.lineTo(a2.px, a2.py);
          ctx.strokeStyle = close ? 'rgba(248,250,252,0.85)' : 'rgba(203,213,225,0.42)';
          ctx.lineWidth = close ? 1.8 : 1.1;
          ctx.stroke();
        }
      }

      // Draw clean atom markers
      const placedLabels: { x: number; y: number }[] = [];
      for (const a of atomMap.values()) {
        const close = a.dist < 0.7;
        const isH = a.symbol === 'H';
        const r = close ? (isH ? 2.6 : 4.0) : (isH ? 1.8 : 2.6);
        ctx.beginPath();
        ctx.arc(a.px, a.py, r, 0, Math.PI * 2);
        ctx.fillStyle = close ? 'rgba(255,255,255,0.95)' : 'rgba(203,213,225,0.55)';
        ctx.fill();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.0;
        ctx.stroke();

        // Optional collision-avoided atom labels (auto-off on large molecules)
        if (showAtomLabels && (!isH || atomMap.size <= 24)) {
          const lx = a.px + 6;
          const ly = a.py - 4;
          const collides = placedLabels.some((p) => Math.abs(lx - p.x) < 34 && Math.abs(ly - p.y) < 13);
          if (!collides && lx < padL + plotW - 26 && ly > padT + 12) {
            placedLabels.push({ x: lx, y: ly });
            ctx.font = 'bold 10.5px ui-monospace, SFMono-Regular, monospace';
            ctx.strokeStyle = 'rgba(15,23,42,0.85)';
            ctx.lineWidth = 2.6;
            ctx.strokeText(`${a.symbol}${a.index}`, lx, ly);
            ctx.fillStyle = close ? '#ffffff' : '#e2e8f0';
            ctx.fillText(`${a.symbol}${a.index}`, lx, ly);
          }
        }
      }
    }
    ctx.restore();

    // Plot border (supports Full Box vs L-Axes!)
    ctx.strokeStyle = style.borderColor;
    ctx.lineWidth = 1.6;
    if (style.axisFrame === 'l-axes') {
      ctx.beginPath();
      ctx.moveTo(padL, padT);
      ctx.lineTo(padL, padT + plotH);
      ctx.lineTo(padL + plotW, padT + plotH);
      ctx.stroke();
    } else {
      ctx.strokeRect(padL, padT, plotW, plotH);
    }

    // Axes ticks & titles
    const tickFs = Math.round(12 * style.fontScale);
    const titleFs = Math.round(13.5 * style.fontScale);
    ctx.fillStyle = style.textColor;
    ctx.font = `${style.fontWeight} ${tickFs}px ${style.fontFamily}`;
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const uVal = lerp(uMin, uMax, f);
      const px = padL + f * plotW;
      ctx.beginPath();
      ctx.moveTo(px, padT + plotH);
      ctx.lineTo(px, padT + plotH - 5);
      ctx.strokeStyle = style.borderColor;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillText(uVal.toFixed(1), px, padT + plotH + 18);
    }
    ctx.font = `${style.fontWeight} ${titleFs}px ${style.fontFamily}`;
    ctx.fillText(slice.u_label, padL + plotW / 2, padT + plotH + 39);

    ctx.textAlign = 'right';
    ctx.font = `${style.fontWeight} ${tickFs}px ${style.fontFamily}`;
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const vVal = lerp(vMin, vMax, f);
      const py = padT + (1 - f) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + 5, py);
      ctx.strokeStyle = style.borderColor;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillText(vVal.toFixed(1), padL - 8, py + 4);
    }
    ctx.save();
    ctx.translate(16, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.font = `${style.fontWeight} ${titleFs}px ${style.fontFamily}`;
    ctx.fillText(slice.v_label, 0, 0);
    ctx.restore();

    // Colorbar with ample right margin (zero label truncation!)
    const cbX = padL + plotW + 16;
    const cbW = 16;
    for (let py = 0; py < plotH; py++) {
      const norm = 1 - py / Math.max(1, plotH - 1);
      const [r, g, b] = sampleStops(activeStops, norm);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, padT + py, cbW, 1);
    }
    ctx.strokeStyle = style.borderColor;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(cbX, padT, cbW, plotH);

    ctx.textAlign = 'left';
    ctx.fillStyle = style.subTextColor;
    const cbFs = Math.round(10.5 * style.fontScale);
    ctx.font = `${style.fontWeight} ${cbFs}px ${style.fontFamily}`;
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const val = lerp(vmin, vmax, f);
      const py = padT + (1 - f) * plotH;
      ctx.fillText(formatTickValue(val, useLog), cbX + cbW + 6, py + 4);
    }
  }, [
    slice,
    colormap,
    activeStops,
    bonds,
    showAtoms,
    showAtomLabels,
    planeNearOnly,
    planeCutoff,
    showContours,
    isMaximized,
    style,
    fieldStats,
  ]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !slice) return;
    const rect = canvas.getBoundingClientRect();
    const sx = (e.clientX - rect.left) * (canvas.width / rect.width);
    const sy = (e.clientY - rect.top) * (canvas.height / rect.height);
    const padL = 62;
    const padR = 104;
    const padT = 24;
    const padB = 48;
    const plotW = canvas.width - padL - padR;
    const plotH = canvas.height - padT - padB;
    if (sx < padL || sx > padL + plotW || sy < padT || sy > padT + plotH) {
      setHoverInfo(null);
      return;
    }
    const fx = (sx - padL) / plotW;
    const fy = 1 - (sy - padT) / plotH;
    const [uMin, uMax, vMin, vMax] = slice.extent;
    const u = lerp(uMin, uMax, fx);
    const v = lerp(vMin, vMax, fy);
    const ix = Math.min(slice.width - 1, Math.max(0, Math.round(fx * (slice.width - 1))));
    const iy = Math.min(slice.height - 1, Math.max(0, Math.round(fy * (slice.height - 1))));
    const val = slice.values[iy * slice.width + ix] ?? 0;
    setHoverInfo({ u, v, value: val });
  };

  const content = (
    <div
      className={
        isMaximized
          ? 'fixed inset-0 z-[9999] bg-[#06090f] p-6 flex flex-col gap-3 overflow-auto'
          : 'relative w-full space-y-2'
      }
    >
      <div className="w-full flex items-center justify-between gap-2 flex-wrap px-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-bold text-slate-200">
            2D 实空间切面图{funcName ? ` · ${funcName}` : ''}
          </span>
          {slice && (
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-sky-300">
              {slice.width} × {slice.height} · {fieldStats.modeLabel}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <select
            value={scaleMode}
            onChange={(e) => setScaleMode(e.target.value as SliceScaleMode)}
            title="电子密度等跨数量级场建议使用对数或自动出版缩放，避免核尖峰压缩全部对比度"
            className="text-[11px] bg-slate-900 border border-slate-700 rounded-md px-2 py-0.5 text-slate-200"
          >
            <option value="auto">智能出版刻度 (推荐)</option>
            <option value="log">对数刻度 log₁₀ (ρ 必备)</option>
            <option value="linear">原始线性刻度</option>
          </select>

          <ChartStyleToolbar
            style={style}
            onChange={updateStyle}
            onApplyAll={applyToAll}
            onExport={handleExport}
          />

          <Tooltip
            content={isMaximized ? '退出全屏模式 (Esc)' : '全屏沉浸高分辨率查看 2D 切面图'}
            title="视口模式"
          >
            <button
              onClick={() => setIsMaximized((v) => !v)}
              className={`p-1 rounded-lg border transition cursor-pointer ${
                isMaximized
                  ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-sky-300'
              }`}
            >
              {isMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Publication Projection & Custom Colorbar Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-slate-300">
        <div className="flex flex-wrap items-center gap-3">
          {showAtoms && (
            <>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={planeNearOnly}
                  onChange={(e) => setPlaneNearOnly(e.target.checked)}
                  className="accent-cyan-400"
                />
                <span>仅切面附近 (≤{planeCutoff.toFixed(1)} Å)</span>
              </label>
              {planeNearOnly && (
                <input
                  type="range"
                  min={0.3}
                  max={3.0}
                  step={0.1}
                  value={planeCutoff}
                  onChange={(e) => setPlaneCutoff(parseFloat(e.target.value))}
                  className="w-20 accent-cyan-400 cursor-pointer"
                />
              )}
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showAtomLabels}
                  onChange={(e) => setShowAtomLabels(e.target.checked)}
                  className="accent-cyan-400"
                />
                <span>原子标签</span>
              </label>
            </>
          )}
        </div>

        {colormap === 'custom' && (
          <div className="flex items-center gap-2 text-[10px]">
            <span className="text-slate-400">自选三段色带:</span>
            <input type="color" value={customLow} onChange={(e) => setCustomLow(e.target.value)} className="w-4 h-4 cursor-pointer" title="低值颜色" />
            <input type="color" value={customMid} onChange={(e) => setCustomMid(e.target.value)} className="w-4 h-4 cursor-pointer" title="中值颜色" />
            <input type="color" value={customHigh} onChange={(e) => setCustomHigh(e.target.value)} className="w-4 h-4 cursor-pointer" title="高值颜色" />
          </div>
        )}
      </div>

      <div className={`relative w-full flex flex-col items-center justify-center ${isMaximized ? 'flex-1 min-h-0' : ''}`}>
        <canvas
          ref={canvasRef}
          width={isMaximized ? 1160 : 720}
          height={isMaximized ? 700 : 480}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverInfo(null)}
          style={
            style.bgKind === 'transparent'
              ? {
                  backgroundImage:
                    'linear-gradient(45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.22) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.22) 75%)',
                  backgroundSize: '14px 14px',
                  backgroundPosition: '0 0, 0 7px, 7px -7px, -7px 0px',
                  backgroundColor: '#f8fafc',
                }
              : { backgroundColor: style.bgColor }
          }
          className={`${isMaximized ? 'max-h-[78vh] w-auto max-w-full' : 'w-full h-auto'} rounded-xl border border-slate-300/60`}
        />
        {hoverInfo && (
          <div className="mt-2 w-full max-w-3xl px-3 py-1.5 rounded-lg bg-slate-900/90 border border-slate-700/80 text-xs font-mono text-slate-200 flex items-center justify-between">
            <span>
              坐标: ({hoverInfo.u.toFixed(3)}, {hoverInfo.v.toFixed(3)}) Å
            </span>
            <span className="text-sky-300 font-semibold">
              f(r) = {hoverInfo.value.toExponential(4)} a.u.
            </span>
          </div>
        )}
      </div>
    </div>
  );

  return isMaximized ? createPortal(content, document.body) : content;
};

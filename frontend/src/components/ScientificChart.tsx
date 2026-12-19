import React, { useMemo, useRef, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, SlidersHorizontal, Sparkles } from 'lucide-react';
import { Tooltip } from './Tooltip';
import { ChartStyleToolbar } from './ChartStyleToolbar';
import { SpectrumPlotControls } from './SpectrumPlotControls';
import { FloatingPlotCard } from './FloatingPlotCard';
import { api } from '../api/client';
import { isDarkStyle, useChartStyle, type ChartStyleConfig } from '../utils/chartTheme';
import {
  buildLinearTicks,
  effectiveReverseX,
  formatAxisTick,
  resolveLinearRange,
  sanitizeSettings,
  useSpectrumPlotSettings,
} from '../utils/spectrumPlotSettings';
import {
  exportCanvasFigure,
  exportSvgFigure,
  type ExportFigureFormat,
} from '../utils/figureExport';
import type {
  BondOrderEntry,
  ChargeEntry,
  DosCurve,
  LinePoint,
  NciPoint,
  OrbitalInfo,
  SpectrumCurve,
} from '../types/quantum';

const TRANSPARENT_CHECKER_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.22) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.22) 75%)',
  backgroundSize: '14px 14px',
  backgroundPosition: '0 0, 0 7px, 7px -7px, -7px 0px',
  backgroundColor: '#f8fafc',
};

function chartContainerCss(style: ChartStyleConfig): React.CSSProperties {
  if (style.bgKind === 'transparent') {
    return TRANSPARENT_CHECKER_STYLE;
  }
  return { backgroundColor: style.bgColor };
}

/** Injects live publication font/color/grid overrides into any SVG chart for WYSIWYG preview. */
const SvgThemeScope: React.FC<{ style: ChartStyleConfig; scopeId: string }> = ({ style, scopeId }) => {
  const dark = isDarkStyle(style);
  const css = `
    #${scopeId} text {
      font-family: ${style.fontFamily} !important;
      font-weight: ${style.fontWeight} !important;
    }
    #${scopeId} text:not([data-keep-fill="true"]) {
      fill: ${style.textColor};
    }
    ${
      !dark
        ? `#${scopeId} line[data-axis="true"], #${scopeId} rect[data-axis="true"] { stroke: ${style.borderColor}; }
           #${scopeId} line[data-grid="true"] { stroke: ${style.showGrid ? style.gridColor : 'transparent'}; }`
        : `#${scopeId} line[data-axis="true"], #${scopeId} rect[data-axis="true"] { stroke: ${style.borderColor}; }
           #${scopeId} line[data-grid="true"] { stroke: ${style.showGrid ? style.gridColor : 'transparent'}; }`
    }
  `;
  return <style>{css}</style>;
};

const SvgAxisFrame: React.FC<{
  axisFrame: ChartStyleConfig['axisFrame'];
  padL: number;
  padT: number;
  plotW: number;
  plotH: number;
  borderColor: string;
}> = ({ axisFrame, padL, padT, plotW, plotH, borderColor }) =>
  axisFrame === 'l-axes' ? (
    <g>
      <line data-axis="true" x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke={borderColor} strokeWidth="1.5" />
      <line data-axis="true" x1={padL} y1={padT + plotH} x2={padL + plotW} y2={padT + plotH} stroke={borderColor} strokeWidth="1.5" />
    </g>
  ) : (
    <rect data-axis="true" x={padL} y={padT} width={plotW} height={plotH} fill="none" stroke={borderColor} strokeWidth="1.5" />
  );

// 1. ChargeBarChart: Atom Net Charge Distribution (Smart Large-Molecule Filtering & Zero-Overlap Labels)
type ChargeFilterMode = 'top-extrema' | 'heavy-only' | 'by-element' | 'all';

export const ChargeBarChart: React.FC<{ charges: ChargeEntry[]; method: string }> = ({
  charges,
  method,
}) => {
  if (charges.length === 0) return null;
  const [isMaximized, setIsMaximized] = useState(false);
  const [filterMode, setFilterMode] = useState<ChargeFilterMode>(
    charges.length > 36 ? 'top-extrema' : 'all'
  );
  const [showValues, setShowValues] = useState<boolean>(charges.length <= 28);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { style, updateStyle, applyToAll } = useChartStyle();

  useEffect(() => {
    setFilterMode(charges.length > 36 ? 'top-extrema' : 'all');
    setShowValues(charges.length <= 28);
  }, [charges.length]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isMaximized) setIsMaximized(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMaximized]);

  const displayedItems = useMemo(() => {
    if (filterMode === 'by-element') {
      const groups = new Map<string, number[]>();
      for (const c of charges) {
        const arr = groups.get(c.element) || [];
        arr.push(c.charge);
        groups.set(c.element, arr);
      }
      return Array.from(groups.entries()).map(([el, vals], idx) => {
        const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
        const minV = Math.min(...vals);
        const maxV = Math.max(...vals);
        return {
          key: `el-${el}`,
          label: `${el} (n=${vals.length})`,
          charge: mean,
          detail: `${el} 共 ${vals.length} 原子 · 均值 ${mean.toFixed(4)} e (范围 ${minV.toFixed(3)} ~ ${maxV.toFixed(3)} e)`,
          index: idx + 1,
        };
      });
    }
    let subset = charges;
    if (filterMode === 'heavy-only') {
      const heavy = charges.filter((c) => c.element !== 'H');
      subset = heavy.length > 0 ? heavy : charges;
    } else if (filterMode === 'top-extrema' && charges.length > 24) {
      const pos = [...charges].filter((c) => c.charge >= 0).sort((a, b) => b.charge - a.charge).slice(0, 12);
      const neg = [...charges].filter((c) => c.charge < 0).sort((a, b) => a.charge - b.charge).slice(0, 12);
      subset = [...pos, ...neg].sort((a, b) => a.index - b.index);
    }
    return subset.map((c) => ({
      key: `atom-${c.index}`,
      label: `${c.element}${c.index}`,
      charge: c.charge,
      detail: `${c.element}${c.index}: ${c.charge >= 0 ? '+' : ''}${c.charge.toFixed(5)} e`,
      index: c.index,
    }));
  }, [charges, filterMode]);

  const maxAbs = Math.max(0.15, ...displayedItems.map((c) => Math.abs(c.charge))) * 1.12;
  const w = isMaximized ? 1160 : 720;
  const h = isMaximized ? 560 : 330;
  const padL = 58;
  const padR = 22;
  const padT = 32;
  const padB = 56;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const zeroY = padT + plotH / 2;
  const barSlot = plotW / Math.max(1, displayedItems.length);
  const barW = Math.max(2, Math.min(44, barSlot * 0.7));
  const canShowNumbers = showValues && displayedItems.length <= 32;
  const xLabelStep = Math.max(1, Math.ceil(displayedItems.length / (isMaximized ? 34 : 20)));
  const rotateXLabels = displayedItems.length > 14;

  const content = (
    <div
      className={`glass-panel rounded-2xl p-4 transition-all duration-300 ${
        isMaximized
          ? 'fixed inset-0 z-[9999] bg-[#06090f] p-6 flex flex-col justify-between overflow-auto'
          : 'space-y-2.5'
      }`}
    >
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-bold text-slate-200">
            {method} 原子净电荷分布 (e)
          </span>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-sky-300">
            显示 {displayedItems.length} / {charges.length} 原子 · 极值: ±{(maxAbs / 1.12).toFixed(3)} e
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <select
            value={filterMode}
            onChange={(e) => {
              const m = e.target.value as ChargeFilterMode;
              setFilterMode(m);
              if (m === 'top-extrema' || m === 'by-element') setShowValues(true);
              else if (m === 'all' && charges.length > 32) setShowValues(false);
            }}
            className="text-[11px] bg-slate-900 border border-slate-700 rounded-md px-2 py-0.5 text-slate-200"
            title="大分子推荐切换为「极值 Top 24」或「按元素均值」避免柱条与数字重叠"
          >
            <option value="top-extrema">极值 Top 24 (大分子推荐)</option>
            <option value="heavy-only">仅重原子 (非H)</option>
            <option value="by-element">按元素统计均值</option>
            <option value="all">全部原子 ({charges.length})</option>
          </select>

          <label className="inline-flex items-center gap-1 text-[10px] text-slate-300 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={showValues}
              onChange={(e) => setShowValues(e.target.checked)}
              className="accent-cyan-400"
            />
            <span>数值</span>
          </label>

          <ChartStyleToolbar
            style={style}
            onChange={updateStyle}
            onApplyAll={applyToAll}
            onExport={(fmt) => exportSvgFigure(svgRef.current, `wavecraft_charges_${method}`, fmt, style, w, h)}
          />
          <Tooltip content={isMaximized ? '退出全屏 (Esc)' : '全屏放大图表'}>
            <button
              onClick={() => setIsMaximized(!isMaximized)}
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

      <div className="relative w-full flex flex-col items-center justify-center overflow-hidden">
        <svg
          id="wc-svg-charges"
          ref={svgRef}
          viewBox={`0 0 ${w} ${h}`}
          style={chartContainerCss(style)}
          className={`${isMaximized ? 'max-h-[78vh] w-auto max-w-full' : 'w-full h-auto'} rounded-xl border border-slate-300/60`}
        >
          <SvgThemeScope style={style} scopeId="wc-svg-charges" />
          <line x1={padL} y1={zeroY} x2={padL + plotW} y2={zeroY} stroke={style.borderColor} strokeWidth="1" strokeDasharray="4 3" opacity="0.65" />
          {[-maxAbs, -maxAbs / 2, 0, maxAbs / 2, maxAbs].map((val, i) => {
            const y = zeroY - (val / maxAbs) * (plotH / 2);
            return (
              <g key={i}>
                {i > 0 && i < 4 && (
                  <line data-grid="true" x1={padL} y1={y} x2={padL + plotW} y2={y} stroke={style.gridColor} strokeDasharray="3 3" />
                )}
                <line data-axis="true" x1={padL} y1={y} x2={padL + 5} y2={y} stroke={style.borderColor} strokeWidth="1.1" />
                <text x={padL - 8} y={y + 4} textAnchor="end" fontSize={10.5 * style.fontScale}>
                  {val.toFixed(2)}
                </text>
              </g>
            );
          })}

          {displayedItems.map((c, idx) => {
            const cx = padL + idx * barSlot + barSlot / 2;
            const bh = (Math.abs(c.charge) / maxAbs) * (plotH / 2);
            const y = c.charge >= 0 ? zeroY - bh : zeroY;
            const fill = c.charge >= 0 ? style.primaryColor : style.secondaryColor;
            const isHov = hoveredIdx === idx;
            return (
              <g
                key={c.key}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="cursor-pointer"
              >
                <rect
                  x={cx - barW / 2}
                  y={y}
                  width={barW}
                  height={Math.max(1.5, bh)}
                  rx={barW > 8 ? 3 : 1}
                  fill={fill}
                  fillOpacity={isHov ? 1 : 0.88}
                />
                {canShowNumbers && (
                  <text
                    x={cx}
                    y={c.charge >= 0 ? Math.max(padT + 10, y - 4) : Math.min(padT + plotH - 4, y + bh + 11)}
                    textAnchor="middle"
                    fontSize={Math.min(10.5, Math.max(8, barSlot * 0.38)) * style.fontScale}
                  >
                    {c.charge.toFixed(2)}
                  </text>
                )}
                {idx % xLabelStep === 0 && (
                  <text
                    x={cx}
                    y={padT + plotH + (rotateXLabels ? 16 : 18)}
                    textAnchor={rotateXLabels ? 'end' : 'middle'}
                    fontSize={10 * style.fontScale}
                    transform={rotateXLabels ? `rotate(-38 ${cx} ${padT + plotH + 16})` : undefined}
                  >
                    {c.label}
                  </text>
                )}
              </g>
            );
          })}

          <SvgAxisFrame
            axisFrame={style.axisFrame}
            padL={padL}
            padT={padT}
            plotW={plotW}
            plotH={plotH}
            borderColor={style.borderColor}
          />

          <text
            x={16}
            y={padT + plotH / 2}
            textAnchor="middle"
            fontSize={11.5 * style.fontScale}
            transform={`rotate(-90 16 ${padT + plotH / 2})`}
          >
            Net Charge (e)
          </text>
        </svg>

        {hoveredIdx !== null && displayedItems[hoveredIdx] && (
          <div className="mt-2 w-full px-3 py-1 rounded-lg bg-slate-900/90 border border-slate-700 text-[11px] font-mono text-sky-200 text-center">
            {displayedItems[hoveredIdx].detail}
          </div>
        )}
      </div>
    </div>
  );

  return isMaximized ? createPortal(content, document.body) : content;
};

// 2. BondOrderBarChart: Covalent Bond Order Strengths
export const BondOrderBarChart: React.FC<{ bonds: BondOrderEntry[]; method: string }> = ({
  bonds,
  method,
}) => {
  const top = bonds.slice(0, 16);
  if (top.length === 0) return null;
  const [isMaximized, setIsMaximized] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { style, updateStyle, applyToAll } = useChartStyle();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isMaximized) setIsMaximized(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMaximized]);

  const maxBo = Math.max(1.2, ...top.map((b) => Math.abs(b.bond_order)));
  const w = isMaximized ? 1100 : 680;
  const h = isMaximized ? Math.max(450, top.length * 32 + 60) : Math.max(240, top.length * 26 + 56);
  const padL = 128;
  const padR = 65;
  const padT = 32;
  const plotW = w - padL - padR;

  return (
    <div
      className={`glass-panel rounded-2xl p-4 transition-all duration-300 ${
        isMaximized
          ? 'fixed inset-4 z-50 bg-[#070b12] flex flex-col justify-between shadow-2xl border border-sky-500/40 overflow-y-auto'
          : 'space-y-3'
      }`}
    >
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-slate-200">
            {method} 键级强度分布 (Top {top.length})
          </span>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-sky-300">
            最大键级: {maxBo.toFixed(3)}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <ChartStyleToolbar
            style={style}
            onChange={updateStyle}
            onApplyAll={applyToAll}
            onExport={(fmt) => exportSvgFigure(svgRef.current, `wavecraft_bond_orders_${method}`, fmt, style, w, h)}
          />
          <Tooltip content={isMaximized ? '退出全屏 (Esc)' : '全屏放大图表'}>
            <button
              onClick={() => setIsMaximized(!isMaximized)}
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

      <div className="relative w-full flex items-center justify-center overflow-hidden">
        <svg
          id="wc-svg-bonds"
          ref={svgRef}
          viewBox={`0 0 ${w} ${h}`}
          style={chartContainerCss(style)}
          className="w-full h-auto rounded-xl border border-slate-300/60"
        >
          <SvgThemeScope style={style} scopeId="wc-svg-bonds" />
          {top.map((b, i) => {
            const stepY = isMaximized ? 32 : 26;
            const y = padT + i * stepY;
            const bw = (Math.max(0, b.bond_order) / maxBo) * plotW;
            const color = b.bond_order > 1.75 ? style.secondaryColor : b.bond_order > 1.2 ? style.primaryColor : style.accentColor;
            return (
              <g key={`${b.atom1}-${b.atom2}-${i}`}>
                <text x={padL - 10} y={y + 13} textAnchor="end" fill="#cbd5e1" fontSize={isMaximized ? '12' : '11'} fontFamily="monospace">
                  {b.atom1} — {b.atom2}
                </text>
                <rect x={padL} y={y + 2} width={plotW} height={isMaximized ? 18 : 15} rx={4} fill="rgba(30,41,59,0.5)" />
                <rect x={padL} y={y + 2} width={Math.max(3, bw)} height={isMaximized ? 18 : 15} rx={4} fill={color} fillOpacity={0.88} />
                <text x={padL + bw + 8} y={y + 13} fill="#e2e8f0" fontSize={isMaximized ? '11.5' : '10.5'} fontFamily="monospace">
                  {b.bond_order.toFixed(4)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

// 3. OrbitalLadderChart: Frontier MO Energy Ladder
export const OrbitalLadderChart: React.FC<{
  orbitals: OrbitalInfo[];
  selectedOrbital?: number;
  onSelectOrbital?: (idx: number) => void;
}> = ({ orbitals, selectedOrbital, onSelectOrbital }) => {
  if (orbitals.length === 0) return null;
  const [isMaximized, setIsMaximized] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { style, updateStyle, applyToAll } = useChartStyle();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isMaximized) setIsMaximized(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMaximized]);

  const homoIdx = orbitals.reduce((acc, o) => (o.occupancy > 0.01 ? Math.max(acc, o.index) : acc), 0);
  const windowCount = isMaximized ? 12 : 7;
  const windowOrbs = orbitals
    .filter((o) => Math.abs(o.index - homoIdx) <= windowCount && o.energy_ev > -45 && o.energy_ev < 45)
    .sort((a, b) => b.energy_ev - a.energy_ev || b.index - a.index);
  if (windowOrbs.length === 0) return null;

  const w = isMaximized ? 900 : 540;
  const padT = 36;
  const padB = 22;
  const rowStep = isMaximized ? 30 : 24;
  const h = Math.max(340, padT + padB + windowOrbs.length * rowStep);

  return (
    <div
      className={`glass-panel rounded-2xl p-4 transition-all duration-300 ${
        isMaximized
          ? 'fixed inset-4 z-50 bg-[#070b12] flex flex-col justify-between shadow-2xl border border-sky-500/40 overflow-y-auto'
          : 'space-y-3'
      }`}
    >
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-slate-200">
            前线分子轨道能级阶梯 (点击任意轨道剖析成分)
          </span>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
            HOMO: #{homoIdx}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <ChartStyleToolbar
            style={style}
            onChange={updateStyle}
            onApplyAll={applyToAll}
            onExport={(fmt) => exportSvgFigure(svgRef.current, 'wavecraft_mo_ladder', fmt, style, w, h)}
          />
          <Tooltip content={isMaximized ? '退出全屏 (Esc)' : '全屏放大图表'}>
            <button
              onClick={() => setIsMaximized(!isMaximized)}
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

      <div className="relative w-full flex items-center justify-center overflow-hidden">
        <svg
          id="wc-svg-mo-ladder"
          ref={svgRef}
          viewBox={`0 0 ${w} ${h}`}
          style={chartContainerCss(style)}
          className="w-full h-auto rounded-xl border border-slate-300/60"
        >
          <SvgThemeScope style={style} scopeId="wc-svg-mo-ladder" />
          {windowOrbs.map((orb, rowIdx) => {
            const y = padT + rowIdx * rowStep + 10;
            const isOcc = orb.occupancy > 0.01;
            const isSel = selectedOrbital === orb.index;
            const stroke = isSel ? '#facc15' : isOcc ? '#38bdf8' : '#a78bfa';
            const midX1 = isMaximized ? 200 : 130;
            const midX2 = isMaximized ? 560 : 335;
            return (
              <g
                key={`${orb.index}-${orb.spin_type}`}
                onClick={() => onSelectOrbital?.(orb.index)}
                className="cursor-pointer"
              >
                {orb.label === 'LUMO' && (
                  <line
                    x1={24}
                    y1={y + rowStep * 0.5}
                    x2={w - 24}
                    y2={y + rowStep * 0.5}
                    stroke="rgba(148,163,184,0.22)"
                    strokeDasharray="4 4"
                  />
                )}
                <line
                  x1={midX1}
                  y1={y}
                  x2={midX2}
                  y2={y}
                  stroke={stroke}
                  strokeWidth={isSel || orb.label === 'HOMO' || orb.label === 'LUMO' ? 3.2 : 1.8}
                />
                <text x={midX1 - 10} y={y + 4} textAnchor="end" fill="#cbd5e1" fontSize={isMaximized ? '12' : '10.5'} fontFamily="monospace">
                  MO {orb.index} {orb.label ? `(${orb.label})` : ''}
                </text>
                <text x={midX2 + 10} y={y + 4} fill={stroke} fontSize={isMaximized ? '12' : '10.5'} fontFamily="monospace">
                  {orb.energy_ev.toFixed(2)} eV · 电子占据数 {orb.occupancy.toFixed(1)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

// 4. DosChart: Total Density of States (TDOS) with Frontier Window, Clear HOMO/LUMO Callouts, and Box/L-Axes Toggle
export const DosChart: React.FC<{ curve: DosCurve }> = ({ curve }) => {
  if (!curve.points.length) return null;
  const [isMaximized, setIsMaximized] = useState(false);
  const [energyWindow, setEnergyWindow] = useState<'frontier' | 'valence' | 'full'>('frontier');
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isMaximized) {
        setIsMaximized(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMaximized]);

  const { style, updateStyle, applyToAll } = useChartStyle();

  const handleExport = (fmt: ExportFigureFormat) => {
    exportSvgFigure(svgRef.current, `wavecraft_tdos_${curve.broadening}`, fmt, style, w, h);
  };

  const homoE = curve.homo_energy_ev ?? null;
  const lumoE = curve.lumo_energy_ev ?? null;
  const gapEv = homoE !== null && lumoE !== null ? lumoE - homoE : null;

  const visiblePoints = useMemo(() => {
    if (energyWindow === 'full') return curve.points;
    let lo = -20;
    let hi = 10;
    if (energyWindow === 'frontier' && homoE !== null && lumoE !== null) {
      lo = Math.floor(homoE - 8);
      hi = Math.ceil(lumoE + 8);
    }
    const filtered = curve.points.filter((p) => p.energy_ev >= lo && p.energy_ev <= hi);
    return filtered.length >= 10 ? filtered : curve.points;
  }, [curve.points, energyWindow, homoE, lumoE]);

  const w = isMaximized ? 1160 : 740;
  const h = isMaximized ? 580 : 370;
  const padL = 68;
  const padR = 26;
  const padT = 36;
  const padB = 52;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const minE = visiblePoints[0].energy_ev;
  const maxE = visiblePoints[visiblePoints.length - 1].energy_ev;
  const maxD = Math.max(0.1, ...visiblePoints.map((p) => p.tdos)) * 1.12;

  const xOf = (e: number) => padL + ((e - minE) / Math.max(1e-6, maxE - minE)) * plotW;
  const yOf = (d: number) => padT + (1 - Math.max(0, d) / maxD) * plotH;

  const pathD = visiblePoints
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.energy_ev).toFixed(1)},${yOf(p.tdos).toFixed(1)}`)
    .join(' ');

  const areaD = `${pathD} L${xOf(maxE).toFixed(1)},${padT + plotH} L${xOf(minE).toFixed(1)},${padT + plotH} Z`;
  const occPts = homoE !== null ? visiblePoints.filter((p) => p.energy_ev <= homoE) : [];
  const occAreaD =
    occPts.length >= 2
      ? occPts
          .map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.energy_ev).toFixed(1)},${yOf(p.tdos).toFixed(1)}`)
          .join(' ') +
        ` L${xOf(occPts[occPts.length - 1].energy_ev).toFixed(1)},${padT + plotH} L${xOf(occPts[0].energy_ev).toFixed(1)},${padT + plotH} Z`
      : '';
  const xTicks = [0, 0.2, 0.4, 0.6, 0.8, 1].map((f) => minE + (maxE - minE) * f);
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => maxD * f);
  const showHomo = homoE !== null && homoE >= minE && homoE <= maxE;
  const showLumo = lumoE !== null && lumoE >= minE && lumoE <= maxE;

  const content = (
    <div
      className={`glass-panel rounded-2xl p-4 transition-all duration-300 ${
        isMaximized
          ? 'fixed inset-0 z-[9999] bg-[#06090f] p-6 flex flex-col justify-between overflow-auto'
          : 'space-y-2.5'
      }`}
    >
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-bold text-slate-200">
            态密度谱图 TDOS ({curve.broadening})
          </span>
          <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800/80 text-sky-300">
            FWHM = {curve.fwhm_ev.toFixed(2)} eV
          </span>
          {homoE !== null && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
              HOMO: {homoE.toFixed(2)} eV
            </span>
          )}
          {lumoE !== null && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
              LUMO: {lumoE.toFixed(2)} eV
            </span>
          )}
          {gapEv !== null && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
              Eg = {gapEv.toFixed(2)} eV
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <select
            value={energyWindow}
            onChange={(e) => setEnergyWindow(e.target.value as 'frontier' | 'valence' | 'full')}
            className="text-[11px] bg-slate-900 border border-slate-700 rounded-md px-2 py-0.5 text-slate-200"
            title="切换能量窗口：前线窗口聚焦 HOMO/LUMO 带隙附近，最易读懂"
          >
            <option value="frontier">前线窗口 (HOMO-8 ~ LUMO+8 eV)</option>
            <option value="valence">价带/导带 (-20 ~ +10 eV)</option>
            <option value="full">完整能量范围</option>
          </select>

          <ChartStyleToolbar
            style={style}
            onChange={updateStyle}
            onApplyAll={applyToAll}
            onExport={handleExport}
          />

          <Tooltip
            content={isMaximized ? '退出全屏模式 (Esc)' : '全屏沉浸高分辨率查看态密度谱图'}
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

      {/* Physical explanation legend so users immediately understand the two vertical dashed lines */}
      <div className="px-3 py-1.5 rounded-lg bg-slate-900/75 border border-slate-800 text-[11px] text-slate-300 flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-3.5 h-0.5 border-t-2 border-dashed border-emerald-400" />
          <span><b className="text-emerald-300">左虚线 HOMO</b>：最高占据轨道（左侧阴影为电子占据态）</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-3.5 h-0.5 border-t-2 border-dashed border-rose-400" />
          <span><b className="text-rose-300">右虚线 LUMO</b>：最低未占轨道（右侧为空轨道虚态，中间空白为带隙 Eg）</span>
        </span>
      </div>

      <div className="relative w-full flex items-center justify-center overflow-hidden">
        <svg
          id="wc-svg-tdos"
          ref={svgRef}
          viewBox={`0 0 ${w} ${h}`}
          style={chartContainerCss(style)}
          className={`${isMaximized ? 'max-h-[74vh] w-auto max-w-full' : 'w-full h-auto'} rounded-xl border border-slate-300/60`}
        >
          <SvgThemeScope style={style} scopeId="wc-svg-tdos" />
          <defs>
            <linearGradient id="tdosFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={style.primaryColor} stopOpacity="0.34" />
              <stop offset="100%" stopColor={style.primaryColor} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Optional subtle background grid */}
          {xTicks.slice(1, -1).map((ev, i) => (
            <line
              key={`xg-${i}`}
              data-grid="true"
              x1={xOf(ev)}
              y1={padT}
              x2={xOf(ev)}
              y2={padT + plotH}
              stroke={style.gridColor}
              strokeDasharray="3 3"
            />
          ))}
          {yTicks.slice(1, -1).map((yv, i) => (
            <line
              key={`yg-${i}`}
              data-grid="true"
              x1={padL}
              y1={yOf(yv)}
              x2={padL + plotW}
              y2={yOf(yv)}
              stroke={style.gridColor}
              strokeDasharray="3 3"
            />
          ))}

          {/* Shaded HOMO-LUMO Band Gap */}
          {showHomo && showLumo && lumoE! > homoE! && (
            <g>
              <rect
                x={xOf(homoE!)}
                y={padT}
                width={Math.max(2, xOf(lumoE!) - xOf(homoE!))}
                height={plotH}
                fill="rgba(245,158,11,0.12)"
              />
              {gapEv !== null && (
                <text
                  data-keep-fill="true"
                  x={(xOf(homoE!) + xOf(lumoE!)) / 2}
                  y={padT + 18}
                  textAnchor="middle"
                  fill="#d97706"
                  fontSize={11.5 * style.fontScale}
                >
                  Eg = {gapEv.toFixed(2)} eV
                </text>
              )}
            </g>
          )}

          {/* Occupied & Total TDOS fill + curve */}
          <path d={areaD} fill="url(#tdosFill)" />
          {occAreaD && <path d={occAreaD} fill={style.accentColor} fillOpacity="0.22" />}
          <path d={pathD} fill="none" stroke={style.primaryColor} strokeWidth="2.3" />

          {/* Crisp HOMO & LUMO Vertical Dashed Lines (NEVER overridden by grid CSS!) */}
          {showHomo && (
            <g>
              <line
                x1={xOf(homoE!)}
                y1={padT}
                x2={xOf(homoE!)}
                y2={padT + plotH}
                stroke={style.accentColor}
                strokeWidth="2.0"
                strokeDasharray="6 4"
              />
              <text
                data-keep-fill="true"
                x={xOf(homoE!) - 6}
                y={padT + 34}
                textAnchor="end"
                fill={style.accentColor}
                fontSize={11 * style.fontScale}
              >
                HOMO ({homoE!.toFixed(2)})
              </text>
            </g>
          )}
          {showLumo && (
            <g>
              <line
                x1={xOf(lumoE!)}
                y1={padT}
                x2={xOf(lumoE!)}
                y2={padT + plotH}
                stroke={style.secondaryColor}
                strokeWidth="2.0"
                strokeDasharray="6 4"
              />
              <text
                data-keep-fill="true"
                x={xOf(lumoE!) + 6}
                y={padT + 34}
                textAnchor="start"
                fill={style.secondaryColor}
                fontSize={11 * style.fontScale}
              >
                LUMO ({lumoE!.toFixed(2)})
              </text>
            </g>
          )}

          {/* Ticks (X + Y) */}
          {xTicks.map((ev, i) => {
            const x = xOf(ev);
            return (
              <g key={`xt-${i}`}>
                <line data-axis="true" x1={x} y1={padT + plotH} x2={x} y2={padT + plotH - 5} stroke={style.borderColor} strokeWidth="1.3" />
                <text x={x} y={padT + plotH + 18} textAnchor="middle" fontSize={11 * style.fontScale}>
                  {ev.toFixed(1)}
                </text>
              </g>
            );
          })}
          {yTicks.map((yv, i) => {
            const y = yOf(yv);
            return (
              <g key={`yt-${i}`}>
                <line data-axis="true" x1={padL} y1={y} x2={padL + 5} y2={y} stroke={style.borderColor} strokeWidth="1.3" />
                <text x={padL - 8} y={y + 4} textAnchor="end" fontSize={11 * style.fontScale}>
                  {yv.toFixed(1)}
                </text>
              </g>
            );
          })}

          {/* Axis Frame (4-sided Box OR Bottom-Left L-Axes) */}
          <SvgAxisFrame
            axisFrame={style.axisFrame}
            padL={padL}
            padT={padT}
            plotW={plotW}
            plotH={plotH}
            borderColor={style.borderColor}
          />

          <text x={padL + plotW / 2} y={h - 9} textAnchor="middle" fontSize={12.5 * style.fontScale}>
            Energy (eV)
          </text>
          <text
            x={18}
            y={padT + plotH / 2}
            textAnchor="middle"
            fontSize={12.5 * style.fontScale}
            transform={`rotate(-90 18 ${padT + plotH / 2})`}
          >
            TDOS (states/eV)
          </text>
        </svg>
      </div>
    </div>
  );

  return isMaximized ? createPortal(content, document.body) : content;
};

// 5. SpectrumChart: Publication-Grade UV-Vis (Dual-Y) / IR (Descending cm^-1) / Raman / ECD / VCD
export const SpectrumChart: React.FC<{ curve: SpectrumCurve }> = ({ curve }) => {
  const [hovered, setHovered] = useState<number | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [plotCardOpen, setPlotCardOpen] = useState(false);
  const specUpper = (curve?.spectrum_type || '').toUpperCase();
  const isIrLike = specUpper.includes('IR') || specUpper.includes('VCD');
  const isUvVis = specUpper.includes('UV');
  const isSignedChiral = specUpper.includes('ECD') || specUpper.includes('VCD');
  const { settings, update, reset, typeKey } = useSpectrumPlotSettings(specUpper);
  const reverseX = effectiveReverseX(settings, specUpper);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { style, updateStyle, applyToAll } = useChartStyle();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isMaximized) {
        setIsMaximized(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMaximized]);

  if (!curve || curve.x_values.length === 0) return null;

  const w = isMaximized ? 1100 : 740;
  const h = isMaximized ? 560 : 366;
  const padT = 38;
  const padB = 48;
  const showRightAxis = isUvVis && settings.showRightAxis;
  const padL = 68;
  const padR = showRightAxis ? 68 : 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const handleExport = (fmt: ExportFigureFormat) => {
    exportSvgFigure(
      svgRef.current,
      `wavecraft_spectrum_${(curve.spectrum_type || 'spec').replace(/[^a-zA-Z0-9_-]+/g, '_')}`,
      fmt,
      style,
      w,
      h
    );
  };

  // ---- Data extents ----
  let xDataMin = curve.x_values[0];
  let xDataMax = curve.x_values[0];
  for (const xv of curve.x_values) {
    if (xv < xDataMin) xDataMin = xv;
    if (xv > xDataMax) xDataMax = xv;
  }

  // Dual-Y for UV-Vis: Left Y = broadened epsilon curve, Right Y = oscillator strength f sticks
  // Signed Y for ECD/VCD: preserves negative Cotton-effect bands cleanly!
  const rawMinY = isSignedChiral
    ? Math.min(0, ...curve.y_values, ...curve.peaks.map((p) => p.intensity))
    : 0;
  const rawMaxY = Math.max(
    1e-5,
    ...curve.y_values,
    ...(isUvVis ? [] : curve.peaks.map((p) => p.intensity))
  );
  const autoYMin = isSignedChiral ? rawMinY * 1.12 : 0;
  const autoYMax = rawMaxY * 1.12;

  const rawRightMax = Math.max(
    1e-5,
    ...curve.peaks.map((p) => Math.abs(p.intensity))
  );
  const autoRightMax = rawRightMax * 1.15;

  const xRange = resolveLinearRange(
    settings.xAuto,
    settings.xMin,
    settings.xMax,
    xDataMin,
    xDataMax
  );
  const yRange = resolveLinearRange(
    settings.yAuto,
    settings.yMin,
    settings.yMax,
    autoYMin,
    autoYMax
  );
  const rightRange = resolveLinearRange(
    settings.rightAuto,
    settings.rightMin,
    settings.rightMax,
    0,
    autoRightMax
  );

  const minX = xRange.min;
  const maxX = xRange.max;
  const minY = yRange.min;
  const maxY = yRange.max;
  const rightMin = rightRange.min;
  const rightMax = rightRange.max;

  const xTicks = buildLinearTicks(minX, maxX, settings.xTicks);
  const yTicks = buildLinearTicks(minY, maxY, settings.yTicks);
  const rTicks = buildLinearTicks(rightMin, rightMax, settings.rightTicks);

  const xOf = (x: number) => {
    const frac = (x - minX) / Math.max(1e-9, maxX - minX);
    return padL + (reverseX ? 1 - frac : frac) * plotW;
  };
  const revY = Boolean(settings.reverseY);
  const yOf = (y: number) => {
    const frac = (y - minY) / Math.max(1e-9, maxY - minY);
    return revY ? padT + frac * plotH : padT + (1 - frac) * plotH;
  };
  const yOfStick = (f: number) => {
    if (!isUvVis) return yOf(f);
    const frac = (f - rightMin) / Math.max(1e-9, rightMax - rightMin);
    return revY ? padT + frac * plotH : padT + (1 - frac) * plotH;
  };
  const yZeroRaw = yOf(0);
  const yZero = Math.min(padT + plotH, Math.max(padT, yZeroRaw));

  const curveColor = settings.curveColor || style.primaryColor;
  const stickColor = settings.stickColor || style.secondaryColor;
  const rightColor = settings.stickColor || style.secondaryColor || '#e11d48';
  const annotationColor = settings.annotationColor || '#dc2626';
  const gridColor = style.gridColor || 'rgba(148,163,184,0.25)';

  const linePath = curve.x_values
    .map(
      (x, i) =>
        `${i === 0 ? 'M' : 'L'}${xOf(x).toFixed(2)},${yOf(curve.y_values[i]).toFixed(2)}`
    )
    .join(' ');
  const areaPath = `${linePath} L${xOf(curve.x_values[curve.x_values.length - 1]).toFixed(2)},${yZero.toFixed(2)} L${xOf(curve.x_values[0]).toFixed(2)},${yZero.toFixed(2)} Z`;

  // Pick strongest peaks, filtered by relative intensity threshold, for crisp callouts
  const maxPeakAbs = Math.max(1e-9, ...curve.peaks.map((p) => Math.abs(p.intensity)));
  const minPeakAbs = (maxPeakAbs * sanitizeSettings(settings).annotationThresholdPct) / 100;
  const topPeaks = settings.showAnnotations
    ? [...curve.peaks]
        .filter((p) => Math.abs(p.intensity) >= minPeakAbs && Math.abs(p.intensity) > 0)
        .sort((a, b) => Math.abs(b.intensity) - Math.abs(a.intensity))
        .slice(0, settings.annotationTopN)
    : [];

  const annotationUnit = settings.annotationShowUnit
    ? isIrLike || specUpper.includes('RAMAN')
      ? ' cm⁻¹'
      : isUvVis
        ? ' nm'
        : ''
    : '';

  const legendItems: Array<{ color: string; label: string; kind: 'line' | 'stick' }> = [];
  if (settings.showCurve) {
    legendItems.push({ color: curveColor, label: '展宽包络曲线', kind: 'line' });
  }
  if (settings.showSticks) {
    legendItems.push({
      color: stickColor,
      label: isUvVis ? '振子强度 f' : '峰位棒',
      kind: 'stick',
    });
  }
  if (settings.showAnnotations && topPeaks.length > 0) {
    legendItems.push({ color: annotationColor, label: '最强峰位标注', kind: 'line' });
  }
  const legendW = 118;
  const legendH = legendItems.length * 15 + 12;
  const legendX = padL + plotW - legendW - 8;
  const legendY = padT + 8;

  const content = (
    <div
      className={`glass-panel rounded-2xl p-4 transition-all duration-300 ${
        isMaximized
          ? 'fixed inset-4 z-50 bg-[#070b12] flex flex-col justify-between gap-3 shadow-2xl border border-sky-500/40 overflow-y-auto'
          : 'space-y-3'
      }`}
    >
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-bold text-slate-200">
            {curve.spectrum_type || '模拟展宽'} 光谱曲线
          </span>
          <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800/80 text-violet-300">
            {curve.peaks.length} 个特征峰
            {isIrLike ? ' · 高→低波数' : isUvVis ? ' · 双Y轴 (ε / f)' : ''}
          </span>
          <button
            type="button"
            onClick={() => update({ reverseX: !reverseX })}
            className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700 text-[10px] text-slate-300 hover:text-sky-300 cursor-pointer"
            title="切换 X 轴方向"
          >
            {reverseX ? 'X轴: 降序 (高→低)' : 'X轴: 升序 (低→高)'}
          </button>
          <button
            type="button"
            onClick={() => setPlotCardOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10.5px] font-medium cursor-pointer transition ${
              plotCardOpen
                ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-sky-300'
            }`}
            title="打开可拖动绘图参数浮窗（也可直接右键光谱图弹出）"
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span>绘图参数</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <ChartStyleToolbar
            style={style}
            onChange={updateStyle}
            onApplyAll={applyToAll}
            onExport={handleExport}
          />

          <Tooltip
            content={isMaximized ? '退出全屏模式 (Esc)' : '全屏沉浸高分辨率查看光谱图与跃迁棒'}
            title="视口模式"
            shortcut="[F]"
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

      <div
        className="relative w-full flex items-center justify-center overflow-hidden"
        onContextMenu={(e) => {
          e.preventDefault();
          setPlotCardOpen(true);
        }}
        title="右键可弹出可拖动绘图参数卡片"
      >
        <svg
          id="wc-svg-spectrum"
          ref={svgRef}
          viewBox={`0 0 ${w} ${h}`}
          style={chartContainerCss(style)}
          className="w-full h-auto rounded-xl border border-slate-300/60"
        >
          <SvgThemeScope style={style} scopeId="wc-svg-spectrum" />
          <defs>
            <linearGradient id="spectFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={curveColor} stopOpacity="1" />
              <stop offset="100%" stopColor={curveColor} stopOpacity="0.06" />
            </linearGradient>
            <clipPath id="wc-spec-plot-clip">
              <rect x={padL} y={padT} width={plotW} height={plotH} />
            </clipPath>
          </defs>

          {/* Optional Grid: honors BOTH global ChartStyleToolbar showGrid and spectrum showGrid */}
          {style.showGrid && settings.showGrid && (
            <g>
              {xTicks.map((xv, i) => (
                <line
                  key={`gx-${i}`}
                  data-grid="true"
                  x1={xOf(xv)}
                  y1={padT}
                  x2={xOf(xv)}
                  y2={padT + plotH}
                  stroke={gridColor}
                  strokeWidth="1"
                  opacity="0.75"
                />
              ))}
              {yTicks.map((yv, i) => (
                <line
                  key={`gy-${i}`}
                  data-grid="true"
                  x1={padL}
                  y1={yOf(yv)}
                  x2={padL + plotW}
                  y2={yOf(yv)}
                  stroke={gridColor}
                  strokeWidth="1"
                  opacity="0.75"
                />
              ))}
            </g>
          )}

          {/* Zero baseline for signed ECD/VCD */}
          {isSignedChiral && (
            <line
              x1={padL}
              y1={yZero}
              x2={padL + plotW}
              y2={yZero}
              stroke="#64748b"
              strokeWidth="1"
              strokeDasharray="4 3"
            />
          )}

          <g clipPath="url(#wc-spec-plot-clip)">
            {/* Area fill under curve */}
            {settings.showFill && (
              <path d={areaPath} fill="url(#spectFill)" fillOpacity={settings.fillOpacity} />
            )}

            {/* Stick peaks */}
            {settings.showSticks &&
              curve.peaks.map((p, idx) => {
                const sx = xOf(p.x_value);
                const rawSy = yOfStick(p.intensity);
                const sy = Math.min(padT + plotH, Math.max(padT, rawSy));
                const isHov = hovered === idx;
                if (sx < padL - 1 || sx > padL + plotW + 1) return null;
                return (
                  <g
                    key={p.index || idx}
                    onMouseEnter={() => setHovered(idx)}
                    onMouseLeave={() => setHovered(null)}
                    className="cursor-pointer"
                  >
                    <title>
                      {`#${p.index}: ${p.x_value.toFixed(3)}${annotationUnit} · 强度 ${p.intensity.toFixed(4)}`}
                    </title>
                    <line
                      x1={sx}
                      y1={yZero}
                      x2={sx}
                      y2={sy}
                      stroke={stickColor}
                      strokeWidth={isHov ? settings.stickWidth * 1.7 : settings.stickWidth}
                      opacity={isHov ? 1 : settings.stickOpacity}
                    />
                    <circle
                      cx={sx}
                      cy={sy}
                      r={isHov ? 3.8 : Math.min(3.2, 1.7 + settings.stickWidth * 0.35)}
                      fill={stickColor}
                      opacity={isHov ? 1 : Math.max(0.75, settings.stickOpacity)}
                    />
                  </g>
                );
              })}

            {/* Broadened envelope curve */}
            {settings.showCurve && (
              <path
                d={linePath}
                fill="none"
                stroke={curveColor}
                strokeWidth={settings.curveWidth}
                strokeOpacity={settings.curveOpacity}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}

            {/* Peak callouts (top-N filtered by relative intensity threshold) */}
            {topPeaks.map((pk, i) => {
              const sx = xOf(pk.x_value);
              if (sx < padL || sx > padL + plotW) return null;
              let nearestIdx = 0;
              let bestDx = Infinity;
              for (let j = 0; j < curve.x_values.length; j++) {
                const dx = Math.abs(curve.x_values[j] - pk.x_value);
                if (dx < bestDx) {
                  bestDx = dx;
                  nearestIdx = j;
                }
              }
              const envY = yOf(curve.y_values[nearestIdx] ?? 0);
              const stickY = yOfStick(pk.intensity);
              const anchorY =
                (pk.intensity >= 0) !== revY
                  ? Math.min(stickY, envY) - 8
                  : Math.max(stickY, envY) + 14;
              const sy = Math.max(padT + 14, Math.min(padT + plotH - 8, anchorY));
              return (
                <text
                  key={`pk-${i}`}
                  x={sx}
                  y={sy}
                  textAnchor="middle"
                  fill={annotationColor}
                  data-keep-fill="true"
                  fontSize="10"
                  fontWeight="700"
                  fontFamily="monospace"
                >
                  {`${pk.x_value.toFixed(settings.annotationPrecision)}${annotationUnit}`}
                </text>
              );
            })}
          </g>

          {/* Axis Frame (4-sided Box OR Bottom-Left L-Axes) */}
          <SvgAxisFrame
            axisFrame={style.axisFrame}
            padL={padL}
            padT={padT}
            plotW={plotW}
            plotH={plotH}
            borderColor={style.borderColor}
          />

          {/* X ticks */}
          {xTicks.map((xv, i) => (
            <g key={`sxt-${i}`}>
              <line
                x1={xOf(xv)}
                y1={padT + plotH}
                x2={xOf(xv)}
                y2={padT + plotH - 5}
                stroke={style.borderColor || '#475569'}
                strokeWidth="1.2"
              />
              <text
                x={xOf(xv)}
                y={padT + plotH + 17}
                textAnchor="middle"
                fill={style.textColor || '#94a3b8'}
                fontSize="11"
                fontFamily="monospace"
              >
                {formatAxisTick(xv, settings.xPrecision)}
              </text>
            </g>
          ))}

          {/* Left Y ticks */}
          {yTicks.map((yv, i) => (
            <g key={`syt-${i}`}>
              <line
                x1={padL}
                y1={yOf(yv)}
                x2={padL + 5}
                y2={yOf(yv)}
                stroke={style.borderColor || '#475569'}
                strokeWidth="1.2"
              />
              <text
                x={padL - 7}
                y={yOf(yv) + 4}
                textAnchor="end"
                fill={style.textColor || '#94a3b8'}
                fontSize="10.5"
                fontFamily="monospace"
              >
                {formatAxisTick(yv, settings.yPrecision)}
              </text>
            </g>
          ))}

          {/* Right Y ticks (Oscillator Strength f for UV-Vis) */}
          {showRightAxis &&
            rTicks.map((fv, i) => {
              const ry = padT + (1 - (fv - rightMin) / Math.max(1e-9, rightMax - rightMin)) * plotH;
              return (
                <g key={`ryt-${i}`}>
                  <line
                    x1={padL + plotW}
                    y1={ry}
                    x2={padL + plotW - 5}
                    y2={ry}
                    stroke={rightColor}
                    strokeWidth="1.2"
                  />
                  <text
                    x={padL + plotW + 7}
                    y={ry + 4}
                    textAnchor="start"
                    fill={rightColor}
                    data-keep-fill="true"
                    fontSize="10.5"
                    fontFamily="monospace"
                  >
                    {formatAxisTick(fv, settings.rightPrecision)}
                  </text>
                </g>
              );
            })}

          {/* Legend */}
          {settings.showLegend && legendItems.length > 0 && (
            <g>
              <rect
                x={legendX}
                y={legendY}
                width={legendW}
                height={legendH}
                rx="6"
                fill={style.bgKind === 'transparent' ? 'rgba(255,255,255,0.78)' : style.bgColor}
                fillOpacity={style.bgKind === 'transparent' ? 0.85 : 0.88}
                stroke={style.borderColor}
                strokeWidth="0.8"
              />
              {legendItems.map((it, idx) => {
                const ly = legendY + 14 + idx * 15;
                return (
                  <g key={idx}>
                    {it.kind === 'stick' ? (
                      <>
                        <line
                          x1={legendX + 8}
                          y1={ly}
                          x2={legendX + 22}
                          y2={ly}
                          stroke={it.color}
                          strokeWidth="1.8"
                        />
                        <circle cx={legendX + 15} cy={ly} r="2.2" fill={it.color} />
                      </>
                    ) : (
                      <line
                        x1={legendX + 8}
                        y1={ly}
                        x2={legendX + 22}
                        y2={ly}
                        stroke={it.color}
                        strokeWidth="2.2"
                      />
                    )}
                    <text x={legendX + 28} y={ly + 3.5} fontSize="9.5">
                      {it.label}
                    </text>
                  </g>
                );
              })}
            </g>
          )}

          <text
            x={padL + plotW / 2}
            y={h - 8}
            textAnchor="middle"
            fill={style.textColor || '#cbd5e1'}
            fontSize="12"
            fontWeight="700"
          >
            {settings.xLabel ||
              curve.x_label ||
              (isIrLike ? 'Wavenumber (cm⁻¹)' : 'Wavelength (nm)')}
          </text>
          <text
            x={18}
            y={padT + plotH / 2}
            textAnchor="middle"
            fill={style.textColor || '#cbd5e1'}
            fontSize="12"
            fontWeight="700"
            transform={`rotate(-90 18 ${padT + plotH / 2})`}
          >
            {settings.yLabel ||
              curve.y_label ||
              (isUvVis ? 'ε (L mol⁻¹ cm⁻¹)' : 'Intensity')}
          </text>
          {showRightAxis && (
            <text
              x={w - 12}
              y={padT + plotH / 2}
              textAnchor="middle"
              fill={rightColor}
              data-keep-fill="true"
              fontSize="11.5"
              fontWeight="700"
              transform={`rotate(90 ${w - 12} ${padT + plotH / 2})`}
            >
              {settings.rightLabel || 'Oscillator Strength (f)'}
            </text>
          )}
        </svg>
      </div>
      <div className="text-[10.5px] text-slate-500">
        提示：点击上方「绘图参数」或直接<span className="text-sky-400">右键光谱图</span>可弹出可拖动参数卡片（当前谱类型：{typeKey}，修改实时生效且不遮挡曲线）。
      </div>
      {createPortal(
        <FloatingPlotCard
          open={plotCardOpen}
          onClose={() => setPlotCardOpen(false)}
          title={`光谱绘图参数 · ${typeKey}`}
          subtitle="按谱类型独立记忆 · 拖动标题栏移动"
          storageKey={`spectrum_plot_${typeKey}`}
          onReset={reset}
        >
          <SpectrumPlotControls
            embedded={true}
            settings={settings}
            onChange={update}
            onReset={reset}
            isUvVis={isUvVis}
            isIrLike={isIrLike}
            xDataRange={[xDataMin, xDataMax]}
            yDataRange={[rawMinY, rawMaxY]}
            rightDataRange={[0, rawRightMax]}
            xInvalid={xRange.invalid}
            yInvalid={yRange.invalid}
            rightInvalid={rightRange.invalid}
          />
        </FloatingPlotCard>,
        document.body
      )}
    </div>
  );

  return isMaximized ? createPortal(content, document.body) : content;
};

// Official Multiwfn BGR palette presets matching IGMscatter.gnu / RDGscatter.gnu / IRIscatter.gnu
function bgrPaletteRange(method: string, xBound: number): [number, number, number] {
  const m = method.toUpperCase();
  if (m.includes('IGM')) return [-xBound, 0, xBound];
  if (m.includes('IRI') || m.includes('DORI')) return [-0.04, 0, 0.02];
  return [-0.035, -0.0075, 0.02]; // NCI / RDG
}

function bgrScatterRgb(val: number, cMin: number, cMid: number, cMax: number, darkMode: boolean): [number, number, number] {
  const blue: [number, number, number] = darkMode ? [28, 108, 255] : [0, 32, 235];
  const green: [number, number, number] = darkMode ? [16, 224, 96] : [0, 196, 48];
  const red: [number, number, number] = darkMode ? [245, 52, 64] : [230, 16, 16];
  if (val <= cMin) return blue;
  if (val >= cMax) return red;
  if (val < cMid) {
    const u = (val - cMin) / Math.max(1e-6, cMid - cMin);
    return [
      Math.round(blue[0] * (1 - u) + green[0] * u),
      Math.round(blue[1] * (1 - u) + green[1] * u),
      Math.round(blue[2] * (1 - u) + green[2] * u),
    ];
  }
  const u = (val - cMid) / Math.max(1e-6, cMax - cMid);
  return [
    Math.round(green[0] * (1 - u) + red[0] * u),
    Math.round(green[1] * (1 - u) + red[1] * u),
    Math.round(green[2] * (1 - u) + red[2] * u),
  ];
}

function decodePackedXy(b64?: string): Float32Array | null {
  if (!b64) return null;
  try {
    const bin = atob(b64);
    const len = bin.length;
    if (len < 8 || len % 8 !== 0) return null;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return new Float32Array(bytes.buffer);
  } catch {
    return null;
  }
}

// 6. NciScatterChart: Publication-Grade HiDPI GPU Canvas IGMH/RDG/IRI 2D Scatter Chart
function hexToRgbTuple(hex: string): [number, number, number] {
  const c = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(c)) return [0, 0, 255];
  return [
    parseInt(c.slice(0, 2), 16),
    parseInt(c.slice(2, 4), 16),
    parseInt(c.slice(4, 6), 16),
  ];
}

function customThreeStopRgb(
  val: number,
  cMin: number,
  cMax: number,
  lowHex: string,
  midHex: string,
  highHex: string
): [number, number, number] {
  const span = Math.max(1e-9, cMax - cMin);
  const t = Math.max(0, Math.min(1, (val - cMin) / span));
  const c0 = hexToRgbTuple(lowHex);
  const c1 = hexToRgbTuple(midHex);
  const c2 = hexToRgbTuple(highHex);
  const [a, b, u] = t < 0.5 ? [c0, c1, t * 2] : [c1, c2, (t - 0.5) * 2];
  return [
    Math.round(a[0] * (1 - u) + b[0] * u),
    Math.round(a[1] * (1 - u) + b[1] * u),
    Math.round(a[2] * (1 - u) + b[2] * u),
  ];
}

export const NciScatterChart: React.FC<{
  points: NciPoint[];
  method: string;
  packedXyB64?: string;
  rawCount?: number;
  isIntra?: boolean;
  taskId?: string;
  colorScale?: { min: number; max: number; low: string; mid: string; high: string };
}> = ({ points, method, packedXyB64, rawCount, isIntra, taskId, colorScale }) => {
  const [customMinY, setCustomMinY] = useState<number>(0);
  const [customMaxY, setCustomMaxY] = useState<number | 'auto'>('auto');
  const [xMinCustom, setXMinCustom] = useState<number>(-0.05);
  const [xMaxCustom, setXMaxCustom] = useState<number>(0.05);
  const [axisPanelOpen, setAxisPanelOpen] = useState(false);
  const [pointSize, setPointSize] = useState<'fine' | 'std' | 'bold'>('std');
  const [isMaximized, setIsMaximized] = useState(false);
  const [hoverCoord, setHoverCoord] = useState<{ x: number; y: number } | null>(null);
  const [useFullRaw, setUseFullRaw] = useState(false);
  const [fullRawXy, setFullRawXy] = useState<Float32Array | null>(null);
  const [loadingFullRaw, setLoadingFullRaw] = useState(false);
  const [fullRawError, setFullRawError] = useState<string>('');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { style, updateStyle, applyToAll } = useChartStyle();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isMaximized) setIsMaximized(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMaximized]);

  useEffect(() => {
    setCustomMaxY('auto');
  }, [method]);

  // Reset cached full-raw buffer whenever a new calculation finishes
  useEffect(() => {
    setUseFullRaw(false);
    setFullRawXy(null);
    setFullRawError('');
  }, [taskId, packedXyB64]);

  const toggleFullRawMode = async () => {
    if (useFullRaw) {
      setUseFullRaw(false);
      return;
    }
    if (fullRawXy && fullRawXy.length > 0) {
      setUseFullRaw(true);
      return;
    }
    if (!taskId) return;
    setLoadingFullRaw(true);
    setFullRawError('');
    try {
      const res = await api.fetchWeakInteractionRawScatter(taskId);
      setFullRawXy(res.xy);
      setUseFullRaw(true);
    } catch (e: any) {
      setFullRawError(e?.message || '全量原始点加载失败');
    } finally {
      setLoadingFullRaw(false);
    }
  };

  const isIgm =
    method.toUpperCase().includes('IGM') ||
    points.some((p) => p.dg_intra !== undefined && p.dg_intra !== null);
  const isIri = method.toUpperCase().includes('IRI');
  const isIntraIgm =
    Boolean(isIntra) ||
    (isIgm &&
      points.length > 0 &&
      points.every((p) => p.dg_intra != null && Math.abs(p.rdg - p.dg_intra) < 1e-9));

  // Decode ultra-HD Float32Array (up to 120,000 points); fallback cleanly to JSON points
  const packedXyData = useMemo(() => {
    const decoded = decodePackedXy(packedXyB64);
    if (decoded && decoded.length >= 2) return decoded;
    const arr = new Float32Array(points.length * 2);
    for (let i = 0; i < points.length; i++) {
      arr[i * 2] = points[i].sign_lambda2_rho;
      arr[i * 2 + 1] = points[i].rdg;
    }
    return arr;
  }, [packedXyB64, points]);

  const xyData = useFullRaw && fullRawXy && fullRawXy.length >= 2 ? fullRawXy : packedXyData;
  const renderedPts = xyData.length / 2;

  const minX = xMinCustom;
  const maxX = xMaxCustom > xMinCustom ? xMaxCustom : xMinCustom + 0.02;
  const xSpan = Math.max(1e-6, maxX - minX);

  const rawMaxY = useMemo(() => {
    let m = 0;
    for (let i = 0; i < xyData.length; i += 2) {
      const x = xyData[i];
      const y = xyData[i + 1];
      if (x >= minX && x <= maxX && y > m) m = y;
    }
    return m;
  }, [xyData, minX, maxX]);

  const autoMaxY = isIgm
    ? Math.max(0.02, rawMaxY * 1.15)
    : isIri
    ? Math.min(5.0, Math.max(1.0, rawMaxY * 1.05))
    : Math.min(2.0, Math.max(0.5, rawMaxY * 1.05));
  const minY = Math.max(0, Number.isFinite(customMinY) ? customMinY : 0);
  const maxY =
    customMaxY === 'auto'
      ? Math.max(minY + 1e-4, autoMaxY)
      : Math.max(minY + 1e-4, customMaxY);
  const ySpan = Math.max(1e-6, maxY - minY);

  const w = isMaximized ? 1140 : 780;
  const h = isMaximized ? 640 : 465;
  const padL = Math.round(78 + (style.fontScale - 1) * 34);
  const padR = Math.round(98 + (style.fontScale - 1) * 36);
  const padT = 24;
  const padB = Math.round(62 + (style.fontScale - 1) * 28);
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const yAxisLabel = isIntraIgm
    ? 'δg_intra (a.u.)'
    : isIgm
    ? 'δg_inter (a.u.)'
    : isIri
    ? 'IRI (a.u.)'
    : 'RDG';

  const drawChartToCanvas = (canvas: HTMLCanvasElement, scale: number) => {
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(scale, scale);

    const dark = isDarkStyle(style);
    const fg = style.textColor;
    const muted = style.subTextColor;
    const borderCol = style.borderColor;
    const gridCol = style.gridColor;
    const zeroCol = dark ? 'rgba(148,163,184,0.36)' : 'rgba(15,23,42,0.26)';
    const fw = style.fontWeight;
    const ff = style.fontFamily;
    const tickFs = Math.round(13.5 * style.fontScale * 10) / 10;
    const titleFs = Math.round(16 * style.fontScale * 10) / 10;
    const cbFs = Math.round(12.5 * style.fontScale * 10) / 10;

    // Background (clear for true Alpha transparent mode)
    ctx.clearRect(0, 0, w, h);
    if (style.bgKind === 'solid') {
      ctx.fillStyle = style.bgColor;
      ctx.fillRect(0, 0, w, h);
    }

    // Optional subtle gridlines inside plot area
    const xTicks = [minX, minX + xSpan * 0.25, minX + xSpan * 0.5, minX + xSpan * 0.75, maxX];
    const yTicks = [minY, minY + 0.25 * ySpan, minY + 0.5 * ySpan, minY + 0.75 * ySpan, maxY];

    if (style.showGrid) {
      ctx.lineWidth = 0.85;
      for (const xt of xTicks) {
        const px = padL + ((xt - minX) / xSpan) * plotW;
        ctx.strokeStyle = Math.abs(xt) < 1e-9 ? zeroCol : gridCol;
        ctx.setLineDash(Math.abs(xt) < 1e-9 ? [4, 3] : [2, 3]);
        ctx.beginPath();
        ctx.moveTo(px, padT);
        ctx.lineTo(px, padT + plotH);
        ctx.stroke();
      }
      for (const yt of yTicks) {
        const py = padT + (1 - (yt - minY) / ySpan) * plotH;
        ctx.strokeStyle = gridCol;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(padL, py);
        ctx.lineTo(padL + plotW, py);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    // Clip to plot box & render ALL active points (sub-pixel 120k OR lossless 100% raw) via 65 BGR buckets
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    const defaultRange = bgrPaletteRange(method, Math.max(Math.abs(minX), Math.abs(maxX)));
    const cMin = colorScale ? colorScale.min : defaultRange[0];
    const cMax = colorScale ? colorScale.max : defaultRange[2];
    const cMid = colorScale ? (colorScale.min + colorScale.max) * 0.5 : defaultRange[1];
    const evalScatterRgb = (val: number): [number, number, number] =>
      colorScale
        ? customThreeStopRgb(val, cMin, cMax, colorScale.low, colorScale.mid, colorScale.high)
        : bgrScatterRgb(val, cMin, cMid, cMax, dark);
    const numBuckets = 65;
    const bucketColors: string[] = new Array(numBuckets);
    const buckets: number[][] = Array.from({ length: numBuckets }, () => []);
    for (let b = 0; b < numBuckets; b++) {
      const val = cMin + (b / (numBuckets - 1)) * (cMax - cMin);
      const [r, g, bl] = evalScatterRgb(val);
      bucketColors[b] = `rgb(${r},${g},${bl})`;
    }

    const invX = plotW / xSpan;
    const invY = plotH / ySpan;
    const baseR = pointSize === 'fine' ? 0.95 : pointSize === 'bold' ? 1.85 : 1.35;
    const radius = isMaximized ? baseR * 1.2 : baseR;
    const diam = radius * 2;
    const fastRectMode = radius <= 1.1 || renderedPts > 200_000;

    for (let i = 0; i < xyData.length; i += 2) {
      const x = xyData[i];
      const y = xyData[i + 1];
      if (x < minX || x > maxX || y < minY || y > maxY) continue;
      const px = padL + (x - minX) * invX;
      const py = padT + plotH - (y - minY) * invY;
      const t = Math.max(0, Math.min(1, (x - cMin) / Math.max(1e-6, cMax - cMin)));
      const bIdx = Math.round(t * (numBuckets - 1));
      buckets[bIdx].push(px, py);
    }

    // Draw filled pixel-crisp squares/circles per bucket (fast GPU batching, solid continuous density)
    for (let b = 0; b < numBuckets; b++) {
      const arr = buckets[b];
      if (arr.length === 0) continue;
      ctx.fillStyle = bucketColors[b];
      if (fastRectMode) {
        for (let k = 0; k < arr.length; k += 2) {
          ctx.fillRect(arr[k] - radius, arr[k + 1] - radius, diam, diam);
        }
      } else {
        ctx.beginPath();
        for (let k = 0; k < arr.length; k += 2) {
          const cx = arr[k];
          const cy = arr[k + 1];
          ctx.moveTo(cx + radius, cy);
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        }
        ctx.fill();
      }
    }
    ctx.restore();

    // Publication frame border (supports 4-sided Box vs Bottom-Left L-Axes!) + inward tick marks
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 2.0;
    if (style.axisFrame === 'l-axes') {
      ctx.beginPath();
      ctx.moveTo(padL, padT);
      ctx.lineTo(padL, padT + plotH);
      ctx.lineTo(padL + plotW, padT + plotH);
      ctx.stroke();
    } else {
      ctx.strokeRect(padL, padT, plotW, plotH);
    }

    ctx.font = `${fw} ${tickFs}px ${ff}`;
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const xt of xTicks) {
      const px = padL + ((xt - minX) / (maxX - minX)) * plotW;
      ctx.beginPath();
      ctx.moveTo(px, padT + plotH);
      ctx.lineTo(px, padT + plotH - 7);
      if (style.axisFrame !== 'l-axes') {
        ctx.moveTo(px, padT);
        ctx.lineTo(px, padT + 7);
      }
      ctx.stroke();
      ctx.fillText(xt === 0 ? '0.00' : xt.toFixed(3).replace(/0$/, ''), px, padT + plotH + 8);
    }

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yt of yTicks) {
      const py = padT + (1 - (yt - minY) / ySpan) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + 7, py);
      if (style.axisFrame !== 'l-axes') {
        ctx.moveTo(padL + plotW, py);
        ctx.lineTo(padL + plotW - 7, py);
      }
      ctx.stroke();
      const label = maxY < 0.1 ? yt.toFixed(3) : maxY < 1.0 ? yt.toFixed(2) : yt.toFixed(1);
      ctx.fillText(label, padL - 9, py);
    }

    // Axis Titles (larger & bold by default for publication clarity)
    ctx.font = `${fw} ${titleFs}px ${ff}`;
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('sign(λ₂)ρ (a.u.)', padL + plotW / 2, h - 8);

    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(yAxisLabel, 0, 0);
    ctx.restore();

    // Right-hand framed BGR Colorbar (matching gnuplot IGMscatter.gnu / RDGscatter.gnu & synced with custom colorScale)
    const cbX = padL + plotW + 18;
    const cbW = 16;
    const grad = ctx.createLinearGradient(0, padT + plotH, 0, padT);
    const [r0, g0, b0] = evalScatterRgb(cMin);
    const [r1, g1, b1] = evalScatterRgb(cMid);
    const [r2, g2, b2] = evalScatterRgb(cMax);
    const midStop = Math.max(0.05, Math.min(0.95, (cMid - cMin) / Math.max(1e-6, cMax - cMin)));
    grad.addColorStop(0, `rgb(${r0},${g0},${b0})`);
    grad.addColorStop(midStop, `rgb(${r1},${g1},${b1})`);
    grad.addColorStop(1, `rgb(${r2},${g2},${b2})`);
    ctx.fillStyle = grad;
    ctx.fillRect(cbX, padT, cbW, plotH);
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(cbX, padT, cbW, plotH);

    ctx.font = `${fw} ${cbFs}px ${ff}`;
    ctx.fillStyle = muted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const cbVals = [cMax, (cMax + cMid) / 2, cMid, (cMid + cMin) / 2, cMin];
    for (const cv of cbVals) {
      const frac = 1 - (cv - cMin) / Math.max(1e-6, cMax - cMin);
      const cy = padT + frac * plotH;
      ctx.beginPath();
      ctx.moveTo(cbX + cbW, cy);
      ctx.lineTo(cbX + cbW + 5, cy);
      ctx.stroke();
      const txt = cv >= 0 ? `+${cv.toFixed(3)}` : cv.toFixed(3);
      ctx.fillText(txt, cbX + cbW + 8, Math.min(padT + plotH - 6, Math.max(padT + 7, cy)));
    }

    ctx.restore();
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.max(2, window.devicePixelRatio || 2);
    drawChartToCanvas(canvas, dpr);
  });

  const handleExport = (format: ExportFigureFormat) => {
    const scale = format === 'png-600' || format === 'tiff-600' || format === 'pdf' ? 3.5 : 2.0;
    const off = document.createElement('canvas');
    drawChartToCanvas(off, scale);
    const suffix = useFullRaw ? 'fullraw' : 'hd';
    exportCanvasFigure(
      off,
      `wavecraft_${method.toLowerCase()}_scatter_${suffix}`,
      format,
      style.bgKind === 'transparent'
    );
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * w;
    const my = ((e.clientY - rect.top) / rect.height) * h;
    if (mx >= padL && mx <= padL + plotW && my >= padT && my <= padT + plotH) {
      const x = minX + ((mx - padL) / plotW) * (maxX - minX);
      const y = (1 - (my - padT) / plotH) * maxY;
      setHoverCoord({ x, y });
    } else {
      setHoverCoord(null);
    }
  };

  return (
    <div
      className={`glass-panel rounded-2xl p-4 transition-all duration-300 ${
        isMaximized
          ? 'fixed inset-4 z-50 bg-[#070b12] flex flex-col justify-between shadow-2xl border border-sky-500/40'
          : 'space-y-3'
      }`}
    >
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-bold text-slate-200">
            {method} 弱相互作用二维散点图
          </span>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-sky-300">
            {useFullRaw
              ? `全量无损 ${renderedPts.toLocaleString()} / ${(rawCount || renderedPts).toLocaleString()} 点 (100%)`
              : rawCount && rawCount > renderedPts
              ? `原始 ${rawCount.toLocaleString()} 点 · 亚像素 ${renderedPts.toLocaleString()} 点`
              : `GPU 渲染 ${renderedPts.toLocaleString()} 点`}
          </span>
          {taskId && rawCount && rawCount > packedXyData.length / 2 && (
            <button
              type="button"
              disabled={loadingFullRaw}
              onClick={toggleFullRawMode}
              className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded border font-semibold transition cursor-pointer ${
                useFullRaw
                  ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50'
                  : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-emerald-400/50 hover:text-emerald-200'
              }`}
              title="一键直读 Multiwfn output.txt 全部原始网格点（0 降采样，与 gnuplot 100% 完全一致）"
            >
              <Sparkles className="w-3 h-3" />
              <span>{loadingFullRaw ? '加载全量点...' : useFullRaw ? '已启用全量 100%' : '全量 100%'}</span>
            </button>
          )}
          {fullRawError && (
            <span className="text-[10px] text-rose-400">{fullRawError}</span>
          )}
          {hoverCoord && (
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">
              sign(λ₂)ρ = {hoverCoord.x.toFixed(4)} · {yAxisLabel.split(' ')[0]} = {hoverCoord.y.toFixed(4)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="flex items-center rounded-lg bg-slate-900 border border-slate-800 p-0.5 text-[10px]">
            {([['fine', '细'], ['std', '标准'], ['bold', '饱满']] as const).map(([k, lbl]) => (
              <button
                key={k}
                onClick={() => setPointSize(k)}
                className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                  pointSize === k ? 'bg-sky-500/25 text-sky-300 font-semibold' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setAxisPanelOpen((v) => !v)}
            className={`px-2 py-0.5 rounded-lg border text-[10px] font-mono cursor-pointer transition ${
              axisPanelOpen
                ? 'bg-sky-500/20 border-sky-400/50 text-sky-200 font-semibold'
                : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-sky-400'
            }`}
            title="自定义 X / Y 坐标轴上下限（默认可一键复位）"
          >
            XY 轴: [{minX.toFixed(2)}, {maxX >= 0 ? `+${maxX.toFixed(2)}` : maxX.toFixed(2)}] · Y≤{maxY.toFixed(isIgm ? 3 : 2)}
          </button>

          <ChartStyleToolbar
            style={style}
            onChange={updateStyle}
            onApplyAll={applyToAll}
            onExport={handleExport}
          />

          <Tooltip
            content={isMaximized ? '退出全屏模式 (Esc)' : '全屏放大散点图'}
            title="视口模式"
            shortcut="[F]"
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

      {axisPanelOpen && (
        <div className="p-2.5 rounded-xl bg-slate-950/90 border border-slate-800 flex flex-wrap items-center gap-2.5 text-[11px] font-mono">
          <label className="flex items-center gap-1 text-slate-300">
            <span>X下限:</span>
            <input
              type="number"
              step="0.005"
              value={xMinCustom}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                if (Number.isFinite(v)) setXMinCustom(v);
              }}
              className="w-20 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-sky-200"
            />
          </label>
          <label className="flex items-center gap-1 text-slate-300">
            <span>X上限:</span>
            <input
              type="number"
              step="0.005"
              value={xMaxCustom}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                if (Number.isFinite(v)) setXMaxCustom(v);
              }}
              className="w-20 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-sky-200"
            />
          </label>
          <label className="flex items-center gap-1 text-slate-300">
            <span>Y下限:</span>
            <input
              type="number"
              step="0.005"
              min={0}
              value={customMinY}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                if (Number.isFinite(v) && v >= 0) setCustomMinY(v);
              }}
              className="w-20 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-emerald-200"
            />
          </label>
          <label className="flex items-center gap-1 text-slate-300">
            <span>Y上限:</span>
            <input
              type="number"
              step="0.005"
              min={0.001}
              value={customMaxY === 'auto' ? Number(autoMaxY.toFixed(4)) : customMaxY}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                if (Number.isFinite(v) && v > 0) setCustomMaxY(v);
              }}
              className="w-20 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-emerald-200"
            />
          </label>
          <div className="flex items-center gap-1 flex-wrap">
            {([
              ['±0.05 (VMD默认)', -0.05, 0.05],
              ['±0.03', -0.03, 0.03],
              ['±0.02', -0.02, 0.02],
              ['±0.08', -0.08, 0.08],
            ] as const).map(([lbl, lo, hi]) => (
              <button
                key={lbl}
                type="button"
                onClick={() => {
                  setXMinCustom(lo);
                  setXMaxCustom(hi);
                }}
                className="px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[10px] text-slate-300 cursor-pointer"
              >
                {lbl}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setCustomMinY(0);
                setCustomMaxY('auto');
              }}
              className="px-1.5 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/40 text-[10px] text-emerald-200 cursor-pointer"
            >
              Y自动
            </button>
          </div>
        </div>
      )}

      <div className="relative w-full flex items-center justify-center overflow-hidden">
        <canvas
          ref={canvasRef}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverCoord(null)}
          style={{ aspectRatio: `${w} / ${h}`, ...chartContainerCss(style) }}
          className="w-full h-auto rounded-xl border border-slate-300/80 cursor-crosshair"
        />
      </div>
    </div>
  );
};

// 7. LineProfileChart: 1D Real Space Density Line Profile
export const LineProfileChart: React.FC<{
  points: LinePoint[];
  title: string;
}> = ({ points, title }) => {
  if (points.length === 0) return null;
  const [isMaximized, setIsMaximized] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { style, updateStyle, applyToAll } = useChartStyle();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isMaximized) setIsMaximized(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMaximized]);

  const w = isMaximized ? 1100 : 720;
  const h = isMaximized ? 560 : 250;
  const padL = 62;
  const padR = 24;
  const padT = 30;
  const padB = 38;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const minX = points[0].dist_angstrom;
  const maxX = points[points.length - 1].dist_angstrom;
  const minY = Math.min(...points.map((p) => p.value));
  const maxY = Math.max(...points.map((p) => p.value));
  const spanY = Math.max(1e-9, maxY - minY);

  const xOf = (x: number) => padL + ((x - minX) / Math.max(1e-6, maxX - minX)) * plotW;
  const yOf = (y: number) => padT + (1 - (y - minY) / spanY) * plotH;

  const linePath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.dist_angstrom).toFixed(1)},${yOf(p.value).toFixed(1)}`)
    .join(' ');

  return (
    <div
      className={`glass-panel rounded-2xl p-4 transition-all duration-300 ${
        isMaximized
          ? 'fixed inset-4 z-50 bg-[#070b12] flex flex-col justify-between shadow-2xl border border-sky-500/40'
          : 'space-y-3'
      }`}
    >
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-slate-200">
            {title} ({points.length} 采样点)
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <ChartStyleToolbar
            style={style}
            onChange={updateStyle}
            onApplyAll={applyToAll}
            onExport={(fmt) => exportSvgFigure(svgRef.current, 'wavecraft_line_profile', fmt, style, w, h)}
          />
          <Tooltip content={isMaximized ? '退出全屏 (Esc)' : '全屏放大图表'}>
            <button
              onClick={() => setIsMaximized(!isMaximized)}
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

      <div className="relative w-full flex items-center justify-center overflow-hidden">
        <svg
          id="wc-svg-line-profile"
          ref={svgRef}
          viewBox={`0 0 ${w} ${h}`}
          style={chartContainerCss(style)}
          className="w-full h-auto rounded-xl border border-slate-300/60"
        >
          <SvgThemeScope style={style} scopeId="wc-svg-line-profile" />
          <path d={linePath} fill="none" stroke={style.primaryColor} strokeWidth="2.3" />
          <SvgAxisFrame
            axisFrame={style.axisFrame}
            padL={padL}
            padT={padT}
            plotW={plotW}
            plotH={plotH}
            borderColor={style.borderColor}
          />
          {[0, 0.25, 0.5, 0.75, 1].map((f, i) => {
            const xv = minX + (maxX - minX) * f;
            return (
              <text key={i} x={xOf(xv)} y={padT + plotH + 15} textAnchor="middle" fill="#94a3b8" fontSize="10" fontFamily="monospace">
                {xv.toFixed(2)}
              </text>
            );
          })}
          <text x={padL - 8} y={padT + 8} textAnchor="end" fill="#94a3b8" fontSize="10" fontFamily="monospace">
            {maxY.toExponential(1)}
          </text>
          <text x={padL - 8} y={padT + plotH} textAnchor="end" fill="#94a3b8" fontSize="10" fontFamily="monospace">
            {minY.toExponential(1)}
          </text>
          <text x={padL + plotW / 2} y={h - 6} textAnchor="middle" fill="#cbd5e1" fontSize="11">
            沿键轴路径距离 (Å)
          </text>
        </svg>
      </div>
    </div>
  );
};

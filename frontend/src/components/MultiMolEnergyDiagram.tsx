import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Download,
  ImagePlus,
  Loader2,
  Plus,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../api/client';
import type { MoleculeInspection } from '../types/quantum';
import { ExportToolbar } from './ExportToolbar';
import { FloatingPlotCard } from './FloatingPlotCard';

export interface EnergyLevelItem {
  id: string;
  filePath: string;
  label: string;
  homoEv: number;
  lumoEv: number;
  gapEv: number;
  color: string;
  homoIndex?: number | null;
  lumoIndex?: number | null;
  homoImg?: string | null;
  lumoImg?: string | null;
}

const DEFAULT_MOL_PALETTE = [
  '#06b6d4', // cyan (donor)
  '#f97316', // orange
  '#10b981', // emerald
  '#3b82f6', // blue
  '#8b5cf6', // violet
  '#ec4899', // pink
  '#eab308', // amber
  '#ef4444', // red
];

type DiagramStyle = 'levels' | 'bars-hollow' | 'bars-filled';

function niceStep(range: number, targetTicks = 6): number {
  const rough = Math.max(1e-6, range / Math.max(2, targetTicks));
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const frac = rough / pow;
  if (frac <= 1.5) return 1 * pow;
  if (frac <= 3) return 2 * pow;
  if (frac <= 7) return 5 * pow;
  return 10 * pow;
}

export const MultiMolEnergyDiagram: React.FC<{
  currentInspection: MoleculeInspection | null;
}> = ({ currentInspection }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [items, setItems] = useState<EnergyLevelItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Diagram style & floating plot settings
  const [diagramStyle, setDiagramStyle] = useState<DiagramStyle>('bars-hollow');
  const [homoColor, setHomoColor] = useState('#1e293b');
  const [lumoColor, setLumoColor] = useState('#ef4444');
  const [gapColor, setGapColor] = useState('#0369a1');
  const [yAuto, setYAuto] = useState(true);
  const [yMinManual, setYMinManual] = useState(-6.5);
  const [yMaxManual, setYMaxManual] = useState(-2.0);
  const [yAxisTitle, setYAxisTitle] = useState('Energy Level (eV)');
  const [plotHeight, setPlotHeight] = useState(360);
  const [barWidthScale, setBarWidthScale] = useState(1.0);
  const [colSpacingScale, setColSpacingScale] = useState(1.0);
  const [strokeWidth, setStrokeWidth] = useState(3.2);
  const [fontSize, setFontSize] = useState(13);
  const [showEnergyLabels, setShowEnergyLabels] = useState(true);
  const [showGapLabels, setShowGapLabels] = useState(false);
  const [verticalBarLabel, setVerticalBarLabel] = useState(true);
  const [showImages, setShowImages] = useState(true);
  const [thumbSize, setThumbSize] = useState(148);
  const [refLevelEnabled, setRefLevelEnabled] = useState(false);
  const [refLevelEv, setRefLevelEv] = useState(-4.8);
  const [refLevelLabel, setRefLevelLabel] = useState('Work Func.');
  const [exportBg, setExportBg] = useState<'#ffffff' | 'transparent'>('#ffffff');

  const resetPlotSettings = () => {
    setDiagramStyle('bars-hollow');
    setHomoColor('#1e293b');
    setLumoColor('#ef4444');
    setGapColor('#0369a1');
    setYAuto(true);
    setYAxisTitle('Energy Level (eV)');
    setPlotHeight(360);
    setBarWidthScale(1.0);
    setColSpacingScale(1.0);
    setStrokeWidth(3.2);
    setFontSize(13);
    setShowEnergyLabels(true);
    setShowGapLabels(false);
    setVerticalBarLabel(true);
    setShowImages(true);
    setThumbSize(148);
    setRefLevelEnabled(false);
    setExportBg('#ffffff');
  };

  const extractItem = (ins: MoleculeInspection, colorIdx: number): EnergyLevelItem | null => {
    const s = ins.summary;
    let homo = s.homo_energy_ev ?? null;
    let lumo = s.lumo_energy_ev ?? null;
    if (homo === null || lumo === null) {
      const occ = ins.orbitals.filter((o) => o.occupancy > 1e-4);
      const virt = ins.orbitals.filter((o) => o.occupancy <= 1e-4);
      if (homo === null && occ.length > 0) homo = occ[occ.length - 1].energy_ev;
      if (lumo === null && virt.length > 0) lumo = virt[0].energy_ev;
    }
    if (homo === null || lumo === null || !Number.isFinite(homo) || !Number.isFinite(lumo)) {
      return null;
    }
    const cleanName = ins.file_name.replace(/\.[^.]+$/, '');
    return {
      id: `${ins.file_path}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      filePath: ins.file_path,
      label: cleanName,
      homoEv: homo,
      lumoEv: lumo,
      gapEv: Math.max(0, lumo - homo),
      color: DEFAULT_MOL_PALETTE[colorIdx % DEFAULT_MOL_PALETTE.length],
      homoIndex: s.homo_index ?? null,
      lumoIndex: s.lumo_index ?? null,
    };
  };

  const addCurrent = () => {
    if (!currentInspection) return;
    setError(null);
    if (items.some((x) => x.filePath === currentInspection.file_path)) {
      setError(`已添加过 ${currentInspection.file_name}（已自动去重）。`);
      return;
    }
    const item = extractItem(currentInspection, items.length);
    if (!item) {
      setError(`当前文件 ${currentInspection.file_name} 不含可用的 HOMO/LUMO 轨道能量。`);
      return;
    }
    setItems((prev) => [...prev, item]);
  };

  const addFromDisk = async () => {
    setError(null);
    try {
      const dlg = await api.openNativeFileDialog();
      if (dlg.cancelled || !dlg.file_path) return;
      if (items.some((x) => x.filePath === dlg.file_path)) {
        setError('该分子文件已在对比列表中（已自动去重）。');
        return;
      }
      setBusy(true);
      const ins = await api.inspectMolecule(dlg.file_path);
      const item = extractItem(ins, items.length);
      if (!item) {
        setError(`文件 ${ins.file_name} 未能解析出 HOMO/LUMO 能级（需 .fchk/.fch/.wfn/.out）。`);
        return;
      }
      setItems((prev) => [...prev, item]);
    } catch (e: any) {
      setError(e?.message || '读取分子文件失败');
    } finally {
      setBusy(false);
    }
  };

  const uploadThumb = (id: string, kind: 'homo' | 'lumo', file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : null;
      if (!dataUrl) return;
      setItems((prev) =>
        prev.map((it) =>
          it.id === id ? (kind === 'homo' ? { ...it, homoImg: dataUrl } : { ...it, lumoImg: dataUrl }) : it
        )
      );
    };
    reader.readAsDataURL(file);
  };

  const moveItem = (idx: number, dir: -1 | 1) => {
    const next = idx + dir;
    if (next < 0 || next >= items.length) return;
    setItems((prev) => {
      const copy = [...prev];
      const [m] = copy.splice(idx, 1);
      copy.splice(next, 0, m);
      return copy;
    });
  };

  // Adaptive geometry for 1 to 20+ molecules
  const count = Math.max(1, items.length);
  const isBarMode = diagramStyle !== 'levels';
  const hasAnyImg = showImages && items.some((i) => i.homoImg || i.lumoImg);
  const hasLumoImg = showImages && items.some((i) => Boolean(i.lumoImg));
  const hasHomoImg = showImages && items.some((i) => Boolean(i.homoImg));
  const baseColW = count <= 4 ? 175 : count <= 8 ? 132 : count <= 14 ? 98 : 78;
  const colW = Math.round(
    Math.max(baseColW, hasAnyImg ? thumbSize + 24 : 0) * colSpacingScale
  );
  const barW = Math.max(24, Math.min(colW * 0.72, Math.round((isBarMode ? baseColW * 0.52 : baseColW * 0.56) * barWidthScale)));
  const effFont = count <= 8 ? fontSize : Math.max(9.5, fontSize - 2);

  const padL = 86;
  const padR = 40;
  const padT = hasLumoImg ? thumbSize + (showEnergyLabels ? 34 : 18) : 42;
  const padB = hasHomoImg
    ? thumbSize + (showEnergyLabels ? 38 : 22) + (verticalBarLabel ? 12 : 24)
    : isBarMode
      ? verticalBarLabel
        ? 42
        : 68
      : 64;
  const plotW = Math.max(420, count * colW);
  const svgW = padL + plotW + padR;
  const svgH = padT + plotHeight + padB;

  const { yMin, yMax, ticks } = useMemo(() => {
    if (!yAuto && Number.isFinite(yMinManual) && Number.isFinite(yMaxManual) && yMaxManual > yMinManual) {
      const step = niceStep(yMaxManual - yMinManual, 6);
      const ts: number[] = [];
      for (let v = Math.ceil(yMinManual / step) * step; v <= yMaxManual + step * 0.001; v += step) {
        ts.push(Number(v.toFixed(6)));
      }
      return { yMin: yMinManual, yMax: yMaxManual, ticks: ts };
    }
    if (items.length === 0) {
      return { yMin: -6.0, yMax: -2.5, ticks: [-6.0, -5.5, -5.0, -4.5, -4.0, -3.5, -3.0, -2.5] };
    }
    const allVals = items.flatMap((i) => [i.homoEv, i.lumoEv]);
    if (refLevelEnabled && Number.isFinite(refLevelEv)) allVals.push(refLevelEv);
    const rawMin = Math.min(...allVals);
    const rawMax = Math.max(...allVals);
    const span = Math.max(0.8, rawMax - rawMin);
    const lo = rawMin - span * 0.14;
    const hi = rawMax + span * 0.14;
    const step = niceStep(hi - lo, 6);
    const tMin = Math.floor(lo / step) * step;
    const tMax = Math.ceil(hi / step) * step;
    const ts: number[] = [];
    for (let v = tMin; v <= tMax + step * 0.001; v += step) {
      ts.push(Number(v.toFixed(6)));
    }
    return { yMin: tMin, yMax: tMax, ticks: ts };
  }, [items, yAuto, yMinManual, yMaxManual, refLevelEnabled, refLevelEv]);

  const mapY = (ev: number) => padT + ((yMax - ev) / Math.max(1e-6, yMax - yMin)) * plotHeight;

  const downloadSvg = () => {
    if (!svgRef.current) return;
    const serialized = new XMLSerializer().serializeToString(svgRef.current);
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `wavecraft_homo_lumo_${diagramStyle}_${items.length}mols.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadPng = () => {
    if (!svgRef.current) return;
    const serialized = new XMLSerializer().serializeToString(svgRef.current);
    const img = new Image();
    const scale = 4;
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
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
        const pngUrl = canvas.toDataURL('image/png');
        const a = document.createElement('a');
        a.href = pngUrl;
        a.download = `wavecraft_homo_lumo_${diagramStyle}_${items.length}mols.png`;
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
          <button
            type="button"
            disabled={!currentInspection}
            onClick={addCurrent}
            className="px-3 py-1.5 rounded-xl bg-sky-500/20 border border-sky-400/40 text-sky-200 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加当前分子</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={addFromDisk}
            className="px-3 py-1.5 rounded-xl bg-violet-500/20 border border-violet-400/40 text-violet-200 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
            <span>从磁盘添加</span>
          </button>

          {/* Chart style segmented switcher */}
          <div className="flex items-center rounded-xl bg-slate-950 border border-slate-800 p-0.5 text-[11px]">
            {(
              [
                ['bars-hollow', '空心柱状图'],
                ['bars-filled', '实心柱状图'],
                ['levels', '能级线图'],
              ] as [DiagramStyle, string][]
            ).map(([id, lbl]) => (
              <button
                key={id}
                type="button"
                onClick={() => setDiagramStyle(id)}
                className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                  diagramStyle === id
                    ? 'bg-sky-500/25 text-sky-200 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-400/35 text-amber-200 text-xs font-semibold flex items-center gap-1 cursor-pointer hover:bg-amber-500/25"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>绘图参数</span>
          </button>

          <button
            type="button"
            disabled={items.length === 0}
            onClick={downloadPng}
            className="px-3 py-1.5 rounded-xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出 PNG</span>
          </button>
          <button
            type="button"
            disabled={items.length === 0}
            onClick={downloadSvg}
            className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>SVG</span>
          </button>
        </div>

        <ExportToolbar
          title="homo_lumo_comparison"
          rows={items.map((it) => ({
            分子: it.label,
            HOMO_eV: Number(it.homoEv.toFixed(4)),
            LUMO_eV: Number(it.lumoEv.toFixed(4)),
            Gap_eV: Number(it.gapEv.toFixed(4)),
          }))}
        />
      </div>

      {error && (
        <div className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-1.5">
          {error}
        </div>
      )}

      {/* Draggable & Resizable FloatingPlotCard */}
      <FloatingPlotCard
        open={settingsOpen}
        title="多分子 HOMO / LUMO 对比图 · 绘图参数"
        subtitle="拖动移动与右下角缩放 · 实时生效"
        storageKey="multimol_energy_plot_card"
        onClose={() => setSettingsOpen(false)}
        onReset={resetPlotSettings}
      >
        <div className="grid grid-cols-[repeat(auto-fit,minmax(175px,1fr))] gap-3 text-xs">
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 space-y-2">
            <div className="font-semibold text-sky-300">Y 轴（Energy eV）</div>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={yAuto} onChange={(e) => setYAuto(e.target.checked)} className="accent-sky-400" />
              <span>自动范围</span>
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="space-y-0.5">
                <span className="text-[10px] text-slate-400">最小值</span>
                <input
                  type="number"
                  step={0.5}
                  disabled={yAuto}
                  value={yAuto ? Number(yMin.toFixed(2)) : yMinManual}
                  onChange={(e) => setYMinManual(Number(e.target.value))}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 font-mono text-slate-100 disabled:opacity-40"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] text-slate-400">最大值</span>
                <input
                  type="number"
                  step={0.5}
                  disabled={yAuto}
                  value={yAuto ? Number(yMax.toFixed(2)) : yMaxManual}
                  onChange={(e) => setYMaxManual(Number(e.target.value))}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 font-mono text-slate-100 disabled:opacity-40"
                />
              </label>
            </div>
            <label className="space-y-0.5 block">
              <span className="text-[10px] text-slate-400">Y 轴标题</span>
              <input
                value={yAxisTitle}
                onChange={(e) => setYAxisTitle(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-0.5 text-slate-100"
              />
            </label>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 space-y-2">
            <div className="font-semibold text-violet-300">尺寸与间距（自适应多分子）</div>
            <label className="block space-y-0.5">
              <span className="text-[10px] text-slate-400">绘图区高度 ({plotHeight} px)</span>
              <input type="range" min={220} max={640} step={10} value={plotHeight} onChange={(e) => setPlotHeight(Number(e.target.value))} className="w-full accent-violet-400" />
            </label>
            <label className="block space-y-0.5">
              <span className="text-[10px] text-slate-400">柱宽 / 线宽缩放 ({barWidthScale.toFixed(2)}×)</span>
              <input type="range" min={0.5} max={1.6} step={0.05} value={barWidthScale} onChange={(e) => setBarWidthScale(Number(e.target.value))} className="w-full accent-violet-400" />
            </label>
            <label className="block space-y-0.5">
              <span className="text-[10px] text-slate-400">列间距缩放 ({colSpacingScale.toFixed(2)}×)</span>
              <input type="range" min={0.6} max={1.8} step={0.05} value={colSpacingScale} onChange={(e) => setColSpacingScale(Number(e.target.value))} className="w-full accent-violet-400" />
            </label>
            <label className="block space-y-0.5">
              <span className="text-[10px] text-slate-400">描边粗细 ({strokeWidth.toFixed(1)} px)</span>
              <input type="range" min={1.2} max={6.0} step={0.2} value={strokeWidth} onChange={(e) => setStrokeWidth(Number(e.target.value))} className="w-full accent-violet-400" />
            </label>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 space-y-2">
            <div className="font-semibold text-emerald-300">标注与导出</div>
            <label className="block space-y-0.5">
              <span className="text-[10px] text-slate-400">字号 ({fontSize} px)</span>
              <input type="range" min={9} max={20} step={1} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} className="w-full accent-emerald-400" />
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={showEnergyLabels} onChange={(e) => setShowEnergyLabels(e.target.checked)} className="accent-emerald-400" />
              <span>显示 HOMO/LUMO 数值</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={showGapLabels} onChange={(e) => setShowGapLabels(e.target.checked)} className="accent-emerald-400" />
              <span>显示能隙 Gap (eV)</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={verticalBarLabel} onChange={(e) => setVerticalBarLabel(e.target.checked)} className="accent-emerald-400" />
              <span>柱内竖排分子名</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={showImages} onChange={(e) => setShowImages(e.target.checked)} className="accent-emerald-400" />
              <span>显示轨道缩略图</span>
            </label>
            <label className="block space-y-0.5">
              <span className="text-[10px] text-slate-400">轨道图尺寸 ({thumbSize} px)</span>
              <input type="range" min={60} max={280} step={4} value={thumbSize} onChange={(e) => setThumbSize(Number(e.target.value))} className="w-full accent-emerald-400" />
            </label>
            <select
              value={exportBg}
              onChange={(e) => setExportBg(e.target.value as '#ffffff' | 'transparent')}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200"
            >
              <option value="#ffffff">纯白底导出</option>
              <option value="transparent">透明底导出</option>
            </select>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 space-y-2">
            <div className="font-semibold text-amber-300">线图配色与参考线</div>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1">
                <input type="color" value={lumoColor} onChange={(e) => setLumoColor(e.target.value)} className="w-6 h-5 rounded border border-slate-700 cursor-pointer" />
                <span className="text-[10px]">LUMO</span>
              </label>
              <label className="flex items-center gap-1">
                <input type="color" value={homoColor} onChange={(e) => setHomoColor(e.target.value)} className="w-6 h-5 rounded border border-slate-700 cursor-pointer" />
                <span className="text-[10px]">HOMO</span>
              </label>
              <label className="flex items-center gap-1">
                <input type="color" value={gapColor} onChange={(e) => setGapColor(e.target.value)} className="w-6 h-5 rounded border border-slate-700 cursor-pointer" />
                <span className="text-[10px]">Gap</span>
              </label>
            </div>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input type="checkbox" checked={refLevelEnabled} onChange={(e) => setRefLevelEnabled(e.target.checked)} className="accent-amber-400" />
              <span>显示水平参考能级虚线</span>
            </label>
            {refLevelEnabled && (
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="number"
                  step={0.1}
                  value={refLevelEv}
                  onChange={(e) => setRefLevelEv(Number(e.target.value))}
                  className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 font-mono text-slate-100"
                />
                <input
                  value={refLevelLabel}
                  onChange={(e) => setRefLevelLabel(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-100"
                />
              </div>
            )}
          </div>
        </div>
      </FloatingPlotCard>

      {/* Publication SVG Energy-Level Comparison Diagram */}
      <div
        className="glass-panel rounded-2xl p-4 overflow-x-auto"
        onContextMenu={(e) => {
          e.preventDefault();
          setSettingsOpen(true);
        }}
      >
        {items.length === 0 ? (
          <div className="h-[280px] flex flex-col items-center justify-center text-xs text-slate-400 gap-2">
            <span>点击上方「添加当前分子」或「从磁盘添加」加入分子，支持空心柱状图 / 实心柱状图 / 能级线图三种顶刊样式。</span>
            <span className="text-[11px] text-slate-500">右键图表或点击「绘图参数」可打开可拖动、可缩放的参数浮窗。</span>
          </div>
        ) : (
          <div
            className="inline-block rounded-xl border border-slate-300/80 shadow-lg"
            style={{ backgroundColor: exportBg === 'transparent' ? 'transparent' : '#ffffff' }}
          >
            <svg
              ref={svgRef}
              width={svgW}
              height={svgH}
              viewBox={`0 0 ${svgW} ${svgH}`}
              xmlns="http://www.w3.org/2000/svg"
              style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}
            >
              <defs>
                <marker id="wc-gap-arrow-end" markerWidth="8" markerHeight="8" refX="4" refY="4" orient="auto">
                  <path d="M0,1 L7,4 L0,7 Z" fill={gapColor} />
                </marker>
                <marker id="wc-gap-arrow-start" markerWidth="8" markerHeight="8" refX="4" refY="4" orient="auto">
                  <path d="M7,1 L0,4 L7,7 Z" fill={gapColor} />
                </marker>
              </defs>

              {exportBg !== 'transparent' && (
                <rect x={0} y={0} width={svgW} height={svgH} fill={exportBg} />
              )}

              {/* Left Y Axis */}
              <line x1={padL} y1={padT} x2={padL} y2={padT + plotHeight} stroke="#0f172a" strokeWidth={2} />
              {ticks.map((t) => {
                const y = mapY(t);
                return (
                  <g key={t}>
                    <line x1={padL - 7} y1={y} x2={padL} y2={y} stroke="#0f172a" strokeWidth={1.8} />
                    <text
                      x={padL - 12}
                      y={y + 4.5}
                      textAnchor="end"
                      fontSize={effFont}
                      fontWeight="bold"
                      fill="#0f172a"
                    >
                      {t.toFixed(1)}
                    </text>
                  </g>
                );
              })}

              {/* Rotated Y-Axis title */}
              <text
                x={24}
                y={padT + plotHeight / 2}
                textAnchor="middle"
                fontSize={effFont + 1}
                fontWeight="bold"
                fill="#0f172a"
                transform={`rotate(-90 24 ${padT + plotHeight / 2})`}
              >
                {yAxisTitle}
              </text>

              {/* Optional reference level dashed line */}
              {refLevelEnabled && Number.isFinite(refLevelEv) && (
                <g>
                  <line
                    x1={padL}
                    y1={mapY(refLevelEv)}
                    x2={padL + plotW}
                    y2={mapY(refLevelEv)}
                    stroke="#d97706"
                    strokeWidth={1.6}
                    strokeDasharray="6 4"
                  />
                  <text
                    x={padL + plotW - 4}
                    y={mapY(refLevelEv) - 6}
                    textAnchor="end"
                    fontSize={effFont - 1}
                    fontWeight="bold"
                    fill="#b45309"
                  >
                    {refLevelLabel} ({refLevelEv.toFixed(2)} eV)
                  </text>
                </g>
              )}

              {/* Per-molecule columns */}
              {items.map((it, idx) => {
                const cx = padL + (idx + 0.5) * colW;
                const yL = mapY(it.lumoEv);
                const yH = mapY(it.homoEv);
                const topY = Math.min(yL, yH);
                const rectH = Math.max(4, Math.abs(yH - yL));
                const yMid = (yL + yH) / 2;
                const imgSize = thumbSize;

                if (isBarMode) {
                  const isFilled = diagramStyle === 'bars-filled';
                  return (
                    <g key={it.id}>
                      {showImages && it.lumoImg && (
                        <image
                          href={it.lumoImg}
                          x={cx - imgSize / 2}
                          y={Math.max(4, topY - imgSize - (showEnergyLabels ? 20 : 6))}
                          width={imgSize}
                          height={imgSize}
                          preserveAspectRatio="xMidYMid meet"
                        />
                      )}
                      <rect
                        x={cx - barW / 2}
                        y={topY}
                        width={barW}
                        height={rectH}
                        rx={2}
                        fill={isFilled ? it.color : '#ffffff'}
                        fillOpacity={isFilled ? 0.92 : 1}
                        stroke={it.color}
                        strokeWidth={strokeWidth}
                      />
                      {showEnergyLabels && (
                        <>
                          <text
                            x={cx}
                            y={topY - 8}
                            textAnchor="middle"
                            fontSize={effFont}
                            fontWeight="bold"
                            fill="#0f172a"
                          >
                            {it.lumoEv.toFixed(2)}
                          </text>
                          <text
                            x={cx}
                            y={topY + rectH + effFont + 5}
                            textAnchor="middle"
                            fontSize={effFont}
                            fontWeight="bold"
                            fill="#0f172a"
                          >
                            {it.homoEv.toFixed(2)}
                          </text>
                        </>
                      )}
                      {verticalBarLabel && (
                        <text
                          x={cx}
                          y={yMid}
                          textAnchor="middle"
                          dominantBaseline="middle"
                          fontSize={effFont}
                          fontWeight="bold"
                          fill={isFilled ? '#ffffff' : it.color}
                          transform={`rotate(-90 ${cx} ${yMid})`}
                        >
                          {showGapLabels ? `${it.label} (${it.gapEv.toFixed(2)} eV)` : it.label}
                        </text>
                      )}
                      {!verticalBarLabel && (
                        <>
                          {showGapLabels && (
                            <text
                              x={cx}
                              y={yMid + 4}
                              textAnchor="middle"
                              fontSize={effFont - 1}
                              fontWeight="bold"
                              fill={isFilled ? '#ffffff' : it.color}
                            >
                              {it.gapEv.toFixed(2)} eV
                            </text>
                          )}
                          <text
                            x={cx}
                            y={svgH - 12}
                            textAnchor="middle"
                            fontSize={effFont}
                            fontWeight="bold"
                            fill="#0f172a"
                          >
                            {it.label}
                          </text>
                        </>
                      )}
                      {showImages && it.homoImg && (
                        <image
                          href={it.homoImg}
                          x={cx - imgSize / 2}
                          y={Math.min(svgH - imgSize - 10, topY + rectH + (showEnergyLabels ? 24 : 8))}
                          width={imgSize}
                          height={imgSize}
                          preserveAspectRatio="xMidYMid meet"
                        />
                      )}
                    </g>
                  );
                }

                // Classic horizontal level lines mode
                const halfBar = barW / 2;
                const gapPx = Math.abs(yH - yL);
                return (
                  <g key={it.id}>
                    {showImages && it.lumoImg && (
                      <image
                        href={it.lumoImg}
                        x={cx - imgSize / 2}
                        y={Math.max(4, yL - imgSize - 8)}
                        width={imgSize}
                        height={imgSize}
                        preserveAspectRatio="xMidYMid meet"
                      />
                    )}
                    <line x1={cx - halfBar} y1={yL} x2={cx + halfBar} y2={yL} stroke={lumoColor} strokeWidth={strokeWidth} strokeLinecap="round" />
                    {showEnergyLabels && (
                      <text x={cx + halfBar + 6} y={yL + 4} fontSize={effFont - 1.5} fontWeight="bold" fill={lumoColor}>
                        {it.lumoEv.toFixed(2)}
                      </text>
                    )}
                    {gapPx > 28 && (
                      <line
                        x1={cx}
                        y1={yL + 8}
                        x2={cx}
                        y2={yH - 8}
                        stroke={gapColor}
                        strokeWidth={1.8}
                        markerStart="url(#wc-gap-arrow-start)"
                        markerEnd="url(#wc-gap-arrow-end)"
                      />
                    )}
                    <rect
                      x={cx - 30}
                      y={yMid - 10}
                      width={60}
                      height={20}
                      rx={4}
                      fill={exportBg === 'transparent' ? 'rgba(255,255,255,0.85)' : exportBg}
                    />
                    <text x={cx} y={yMid + 4.5} textAnchor="middle" fontSize={effFont - 1} fontWeight="bold" fill={gapColor}>
                      {it.gapEv.toFixed(2)} eV
                    </text>
                    <line x1={cx - halfBar} y1={yH} x2={cx + halfBar} y2={yH} stroke={homoColor} strokeWidth={strokeWidth} strokeLinecap="round" />
                    {showEnergyLabels && (
                      <text x={cx + halfBar + 6} y={yH + 4} fontSize={effFont - 1.5} fontWeight="bold" fill={homoColor}>
                        {it.homoEv.toFixed(2)}
                      </text>
                    )}
                    {showImages && it.homoImg && (
                      <image
                        href={it.homoImg}
                        x={cx - imgSize / 2}
                        y={Math.min(svgH - imgSize - 24, yH + 8)}
                        width={imgSize}
                        height={imgSize}
                        preserveAspectRatio="xMidYMid meet"
                      />
                    )}
                    <text x={cx} y={svgH - 12} textAnchor="middle" fontSize={effFont} fontWeight="bold" fill="#0f172a">
                      {it.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        )}
      </div>

      {/* Editable Molecule List & Per-Molecule Color / Thumbnail Controls */}
      {items.length > 0 && (
        <div className="glass-panel rounded-2xl p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
              已载入对比分子 ({items.length}) — 支持独立改色、改名、调序与挂接透明轨道图
            </h3>
            {hasAnyImg && (
              <label className="flex items-center gap-2 text-[11px] text-slate-300">
                <span className="text-slate-400">轨道图尺寸</span>
                <input
                  type="range"
                  min={60}
                  max={280}
                  step={4}
                  value={thumbSize}
                  onChange={(e) => setThumbSize(Number(e.target.value))}
                  className="w-28 accent-emerald-400"
                />
                <span className="font-mono w-12 text-emerald-300">{thumbSize} px</span>
              </label>
            )}
          </div>
          <div className="space-y-2">
            {items.map((it, idx) => (
              <div
                key={it.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-950/70 border border-slate-800 px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    type="color"
                    value={it.color}
                    onChange={(e) =>
                      setItems((prev) =>
                        prev.map((x) => (x.id === it.id ? { ...x, color: e.target.value } : x))
                      )
                    }
                    className="w-6 h-5 rounded bg-transparent border border-slate-700 cursor-pointer"
                    title="该分子柱状图配色"
                  />
                  <input
                    value={it.label}
                    onChange={(e) =>
                      setItems((prev) =>
                        prev.map((x) => (x.id === it.id ? { ...x, label: e.target.value } : x))
                      )
                    }
                    className="w-36 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 font-semibold text-slate-100"
                  />
                  <span className="font-mono text-slate-400">
                    HOMO <b className="text-slate-200">{it.homoEv.toFixed(2)}</b> · LUMO{' '}
                    <b className="text-rose-300">{it.lumoEv.toFixed(2)}</b> · Gap{' '}
                    <b className="text-sky-300">{it.gapEv.toFixed(2)}</b> eV
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <label className="px-2 py-1 rounded bg-rose-500/15 border border-rose-400/35 text-rose-200 text-[11px] flex items-center gap-1 cursor-pointer hover:bg-rose-500/25">
                    <ImagePlus className="w-3 h-3" />
                    <span>{it.lumoImg ? '已挂 LUMO' : 'LUMO 图'}</span>
                    <input
                      type="file"
                      accept="image/png,image/webp,image/svg+xml"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) uploadThumb(it.id, 'lumo', f);
                      }}
                    />
                  </label>
                  <label className="px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-200 text-[11px] flex items-center gap-1 cursor-pointer hover:bg-slate-700">
                    <ImagePlus className="w-3 h-3" />
                    <span>{it.homoImg ? '已挂 HOMO' : 'HOMO 图'}</span>
                    <input
                      type="file"
                      accept="image/png,image/webp,image/svg+xml"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) uploadThumb(it.id, 'homo', f);
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveItem(idx, -1)}
                    className="p-1 rounded bg-slate-900 border border-slate-700 text-slate-300 disabled:opacity-30 cursor-pointer"
                    title="左移"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === items.length - 1}
                    onClick={() => moveItem(idx, 1)}
                    className="p-1 rounded bg-slate-900 border border-slate-700 text-slate-300 disabled:opacity-30 cursor-pointer"
                    title="右移"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setItems((prev) => prev.filter((x) => x.id !== it.id))}
                    className="p-1 rounded bg-rose-500/10 border border-rose-500/30 text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                    title="移除"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

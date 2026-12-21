import { useIsosurfaceRequest } from '../hooks/useIsosurfaceRequest';
import { recolorMeshFromScalars, type ColorMode, type ColorStops } from '../utils/isosurfaceColoring';
import React, { useState } from 'react';
import { BarChart3, Box, Loader2, Play, Sliders, TrendingUp } from 'lucide-react';
import { api } from '../api/client';
import type {
  DualIsosurfaceResult,
  LinePoint,
  MoleculeInspection,
  RealspaceFunctionDef,
  Slice2DData,
} from '../types/quantum';
import { Heatmap2DCanvas, type ColormapName } from '../components/Heatmap2DCanvas';
import { Molecule3DCanvas } from '../components/Molecule3DCanvas';
import { LineProfileChart } from '../components/ScientificChart';
import { ExportToolbar } from '../components/ExportToolbar';
import { ResizableSplitPane } from '../components/ResizableSplitPane';
import { CapabilityNotice } from '../components/CapabilityNotice';
import { EspSuitePanel } from '../components/EspSuitePanel';

interface Props {
  inspection: MoleculeInspection | null;
  functions: RealspaceFunctionDef[];
}

const HARTREE_TO_KCAL = 627.509474;

export const RealSpaceWorkspace: React.FC<Props> = ({ inspection, functions }) => {
  const [subTab, setSubTab] = useState<'field' | 'esp-suite'>('field');
  const [funcId, setFuncId] = useState<string>('density');
  const [gridQuality, setGridQuality] = useState<string>('Coarse');
  const [plane, setPlane] = useState<string>('xy');
  const [colormap, setColormap] = useState<ColormapName>('viridis');
  const [isovalue, setIsovalue] = useState<number>(0.05);
  const [isoOpacity, setIsoOpacity] = useState<number>(0.65);
  const [showAtoms, setShowAtoms] = useState(true);
  const [showContours, setShowContours] = useState(true);

  const [cubeId, setCubeId] = useState<string | null>(null);
  const [colorCubeId, setColorCubeId] = useState<string | null>(null);
  const [espMinAu, setEspMinAu] = useState<number>(-0.042);
  const [espMaxAu, setEspMaxAu] = useState<number>(0.028);
  const [espSurfaceRangeAu, setEspSurfaceRangeAu] = useState<[number, number] | null>(null);
  const [mode, setMode] = useState<ColorMode>('bwr');
  const [stops, setStops] = useState<ColorStops>(['#1a1aff', '#ffffff', '#ff1a1a']);
  const [espShellOptimized, setEspShellOptimized] = useState(false);
  const [espUnit, setEspUnit] = useState<'kcal' | 'au'>('kcal');
  const [espMinInput, setEspMinInput] = useState<string>('-26.4');
  const [espMaxInput, setEspMaxInput] = useState<string>('17.6');
  const [slice, setSlice] = useState<Slice2DData | null>(null);
  const [isosurface, setIsosurface] = useState<DualIsosurfaceResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [atom1, setAtom1] = useState(1);
  const [atom2, setAtom2] = useState(2);
  const [linePoints, setLinePoints] = useState<LinePoint[]>([]);
  const [lineBusy, setLineBusy] = useState(false);

  const isoRequest = useIsosurfaceRequest(cubeId, (surface) => {
    setIsosurface(surface);
    setEspSurfaceRangeAu(surface.surface_value_range ?? null);
  }, setError);

  const mappedSurface = React.useMemo(() => {
    if (!colorCubeId || !isosurface?.positive.scalars) return isosurface;
    const range: [number, number] = [espMinAu, espMaxAu];
    const colors = recolorMeshFromScalars(
      isosurface.positive, mode, range, mode === 'custom' ? stops : undefined,
    );
    return { ...isosurface, color_range: range, positive: { ...isosurface.positive, colors } };
  }, [isosurface, colorCubeId, espMinAu, espMaxAu, mode, stops]);

  const activeFunc = functions.find((f) => f.id === funcId);
  const hasWavefunction = !inspection || inspection.capabilities?.has_wavefunction !== false;

  const handleComputeLine = async () => {
    if (!inspection) return;
    setLineBusy(true);
    setError(null);
    try {
      const res = await api.calculateLine({
        file_path: inspection.file_path,
        func_id: funcId,
        atom1,
        atom2,
      });
      setLinePoints(res.points);
    } catch (e: any) {
      setError(e.message || '1D 线性质计算失败');
    } finally {
      setLineBusy(false);
    }
  };

  const handleCompute = async () => {
    if (!inspection) return;
    isoRequest.cancel();
    setBusy(true);
    setError(null);
    try {
      const res = await api.computeRealspace({
        file_path: inspection.file_path,
        func_id: funcId,
        grid_quality: gridQuality,
        isovalue,
        plane,
      });
      setCubeId(res.cube_id);
      setColorCubeId(null);
      setEspSurfaceRangeAu(null);
      setEspShellOptimized(false);
      setSlice(res.slice_2d);
      setIsosurface(res.isosurface);
      setDurationMs(res.duration_ms);
      if (activeFunc?.signed) {
        setColormap('coolwarm');
      }
    } catch (e: any) {
      setError(e.message || '实空间计算失败');
    } finally {
      setBusy(false);
    }
  };

  const formatEspInput = (au: number, unit: 'kcal' | 'au') =>
    unit === 'kcal' ? (au * HARTREE_TO_KCAL).toFixed(1) : au.toFixed(4);

  const syncEspInputs = (minAu: number, maxAu: number, unit: 'kcal' | 'au' = espUnit) => {
    setEspMinAu(minAu);
    setEspMaxAu(maxAu);
    setEspMinInput(formatEspInput(minAu, unit));
    setEspMaxInput(formatEspInput(maxAu, unit));
  };

  const handleComputeEspSurface = async () => {
    if (!inspection) return;
    isoRequest.cancel();
    setBusy(true);
    setError(null);
    try {
      const res = await api.computeEspMappedSurface({
        file_path: inspection.file_path,
        grid_quality: gridQuality,
        isovalue: 0.001,
        auto_range: true,
      });
      setCubeId(res.cube_id);
      setColorCubeId(res.color_cube_id);
      setIsovalue(0.001);
      setIsoOpacity(1.0);
      setSlice(res.slice_2d);
      setIsosurface(res.isosurface);
      setEspShellOptimized(res.shell_optimized === true);
      setColormap('bwr');
      setDurationMs(res.duration_ms);
      const detected = res.surface_range_au ?? res.isosurface?.surface_value_range ?? null;
      setEspSurfaceRangeAu(detected);
      const applied = res.color_range_au ?? res.isosurface?.color_range ?? [-0.042, 0.028];
      syncEspInputs(applied[0], applied[1], espUnit);
    } catch (e: any) {
      setError(e.message || 'ESP 映射表面计算失败');
    } finally {
      setBusy(false);
    }
  };

  const updateLegacyRange = (min: number, max: number) => {
    if (colorCubeId && !isosurface?.positive.scalars) {
      isoRequest.request(espShellOptimized ? 0.001 : isovalue, {
        color_cube_id: colorCubeId, color_mode: 'bwr', color_min: min, color_max: max,
      });
    }
  };

  const handleEspRangeUpdate = (min: number, max: number) => {
    syncEspInputs(min, max);
    updateLegacyRange(min, max);
  };

  const handleEspAutoRange = () => {
    const [min, max] = espSurfaceRangeAu ?? [-0.04, 0.04];
    if (max - min > 1e-9) handleEspRangeUpdate(min, max);
    else handleEspRangeUpdate(min - 0.01, max + 0.01);
  };

  const handleEspUnitToggle = (nextUnit: 'kcal' | 'au') => {
    setEspUnit(nextUnit);
    setEspMinInput(formatEspInput(espMinAu, nextUnit));
    setEspMaxInput(formatEspInput(espMaxAu, nextUnit));
  };

  const handleEspInputChange = (which: 'min' | 'max', raw: string) => {
    if (which === 'min') {
      setEspMinInput(raw);
    } else {
      setEspMaxInput(raw);
    }
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    const valAu = espUnit === 'kcal' ? parsed / HARTREE_TO_KCAL : parsed;
    const nextMin = which === 'min' ? valAu : espMinAu;
    const nextMax = which === 'max' ? valAu : espMaxAu;
    if (nextMax <= nextMin) return;
    setEspMinAu(nextMin);
    setEspMaxAu(nextMax);
    updateLegacyRange(nextMin, nextMax);
  };

  const handlePlaneOrIndexChange = async (newPlane: string, newIndex?: number) => {
    setPlane(newPlane);
    if (!cubeId) return;
    // In ESP mapped mode the initial slice comes from the ESP color cube,
    // unless the shell-optimized ESP cube is in use (its slices are zero
    // outside the shell), in which case use the density cube.
    const sliceCubeId = colorCubeId && !espShellOptimized ? colorCubeId : cubeId;
    try {
      const next = await api.getCubeSlice(sliceCubeId, newPlane, newIndex);
      setSlice(next);
    } catch {
      // ignore
    }
  };

  const handleRecomputeFullEsp = async (targetIso: number) => {
    if (!inspection || busy) return;
    isoRequest.cancel();
    setBusy(true);
    setError(null);
    try {
      const res = await api.computeEspMappedSurface({
        file_path: inspection.file_path,
        grid_quality: gridQuality,
        isovalue: targetIso,
        auto_range: true,
      });
      setCubeId(res.cube_id);
      setColorCubeId(res.color_cube_id);
      setSlice(res.slice_2d);
      setIsosurface(res.isosurface);
      setIsovalue(targetIso);
      setEspShellOptimized(res.shell_optimized === true);
      setDurationMs(res.duration_ms);
      setEspSurfaceRangeAu(res.surface_range_au ?? res.isosurface?.surface_value_range ?? null);
      const applied = res.color_range_au ?? res.isosurface?.color_range ?? [-0.042, 0.028];
      syncEspInputs(applied[0], applied[1], espUnit);
    } catch (e: any) {
      setError(e?.message || '全网格 ESP 重算失败');
    } finally {
      setBusy(false);
    }
  };

  const handleIsoSlider = (val: number) => {
    setIsovalue(val);
    // A shell grid is valid only at rho=0.001. Recomputing the full grid stays explicit.
    if (colorCubeId && espShellOptimized && Math.abs(val - 0.001) > 1e-9) {
      isoRequest.cancel();
      return;
    }
    isoRequest.request(val, colorCubeId ? {
      color_cube_id: colorCubeId, color_mode: 'bwr', color_min: espMinAu, color_max: espMaxAu,
      include_colors: false,
    } : undefined);
  };

  return (
    <div className="space-y-4">
      {/* Mode Switcher */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-2xl p-1 bg-slate-950 border border-slate-800 gap-1">
          <button
            type="button"
            onClick={() => setSubTab('field')}
            className={`px-4 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
              subTab === 'field'
                ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            <Box className="w-3.5 h-3.5" />
            <span>2D/3D 实空间场 & ESP 映射</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('esp-suite')}
            className={`px-4 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
              subTab === 'esp-suite'
                ? 'bg-rose-500/20 text-rose-200 border border-rose-400/40'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>ESP 出版级套件（直方图 / 描述符 / 多分子对比 / VMD）</span>
          </button>
        </div>
      </div>

      {/* Keep EspSuitePanel mounted so loaded ESP datasets persist across tab switches */}
      <div className={subTab === 'esp-suite' ? 'block' : 'hidden'}>
        <EspSuitePanel inspection={inspection} />
      </div>

      <div className={subTab === 'field' ? 'space-y-4' : 'hidden'}>
      <CapabilityNotice
        inspection={inspection}
        needs={['realspace']}
        title="当前文件不含完整波函数：实空间等值面 / 切片 / ESP 映射不可用"
      />
      {/* Control Strip */}
      <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-end gap-3 justify-between">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">实空间函数 (Menu 5)</label>
            <select
              value={funcId}
              onChange={(e) => setFuncId(e.target.value)}
              className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 min-w-[210px]"
            >
              {functions.map((f) => (
                <option key={f.id} value={f.id}>
                  [{f.menu_num}] {f.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">网格精度</label>
            <select
              value={gridQuality}
              onChange={(e) => setGridQuality(e.target.value)}
              className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100"
            >
              <option value="Coarse">粗糙 (极速)</option>
              <option value="Medium">中等 (推荐)</option>
              <option value="Fine">精细 (慢)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">切面方向</label>
            <div className="flex rounded-xl overflow-hidden border border-slate-800 bg-slate-950">
              {['xy', 'xz', 'yz'].map((p) => (
                <button
                  key={p}
                  onClick={() => handlePlaneOrIndexChange(p)}
                  className={`px-3 py-2 text-xs font-mono uppercase cursor-pointer transition ${
                    plane === p
                      ? 'bg-sky-500/25 text-sky-200 font-bold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">科学色板</label>
            <select
              value={colormap}
              onChange={(e) => setColormap(e.target.value as ColormapName)}
              className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100"
            >
              <option value="multiwfn-rainbow">Multiwfn 经典彩虹 (文献常用)</option>
              <option value="viridis">Viridis (感知均匀)</option>
              <option value="plasma">Plasma (高对比紫橙)</option>
              <option value="inferno">Inferno (黑金高动态)</option>
              <option value="magma">Magma (柔和高动态)</option>
              <option value="bwr">BWR (VMD 蓝白红)</option>
              <option value="coolwarm">Coolwarm (正负双极)</option>
              <option value="rdbu">RdBu (红蓝对比)</option>
              <option value="custom">自定义三段配色...</option>
            </select>
          </div>

          <button
            disabled={busy || !inspection || !hasWavefunction}
            onClick={handleCompute}
            className="px-5 py-2 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 text-slate-950 font-bold text-xs flex items-center gap-2 cursor-pointer disabled:opacity-50"
            title={
              !hasWavefunction
                ? '当前文件不含波函数系数，请加载 .fchk/.fch/.wfn/.wfx/.molden.input'
                : undefined
            }
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            <span>{busy ? '正在生成三维网格...' : '计算 2D/3D 实空间场'}</span>
          </button>

          <button
            disabled={busy || !inspection || !hasWavefunction}
            onClick={handleComputeEspSurface}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-blue-500 via-slate-200 to-rose-500 hover:opacity-90 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-md"
            title={
              !hasWavefunction
                ? '当前文件不含波函数系数，无法计算真实 ESP 表面'
                : '一键计算 ρ=0.001 a.u. 电子密度表面并映射 TotESP (VMD BWR 双单位色标)'
            }
          >
            <span>ESP 映射表面 (BWR)</span>
          </button>
        </div>

        {/* Compact status notice in top bar when ESP mode active */}
        {colorCubeId && espSurfaceRangeAu && (
          <div className="w-full pt-2 mt-1 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-300">
            <span className="text-sky-300">
              已自动识别表面 ESP 极值：{(espSurfaceRangeAu[0] * HARTREE_TO_KCAL).toFixed(1)} ~{' '}
              {(espSurfaceRangeAu[1] * HARTREE_TO_KCAL).toFixed(1)} kcal/mol ({espSurfaceRangeAu[0].toFixed(4)} ~{' '}
              {espSurfaceRangeAu[1].toFixed(4)} a.u.)
            </span>
            <span className="text-[10px] text-slate-400">
              可在右侧 3D 视口正下方随时手动微调或切换单位
            </span>
          </div>
        )}

        {espShellOptimized && (
        <div className="text-[10px] text-sky-300">
          已启用 ρ=0.001 壳层优化：ESP 网格仅包含该等值附近的点（isovalue 变更将重新计算完整网格）。
        </div>
      )}
      {durationMs !== null && (
          <div className="text-xs font-mono text-emerald-300">
            已完成 · {(durationMs / 1000).toFixed(2)}s
          </div>
        )}
      </div>

      {(activeFunc || colorCubeId) && (
        <div className="px-4 py-2.5 rounded-xl bg-slate-900/70 border border-slate-800/80 text-xs flex flex-wrap items-center justify-between gap-2">
          <div className="text-slate-300">
            {colorCubeId ? (
              <>
                <span className="font-semibold text-sky-300 mr-2">ESP @ ρ = {isovalue.toFixed(3)} a.u.</span>
                分子范德华表面静电势映射（BWR 色阶：蓝=负电势/富电子，白=中点，红=正电势/缺电子；定量极值与面积请以 Multiwfn Menu 12 为准）。
              </>
            ) : (
              <>
                <span className="font-semibold text-sky-300 mr-2">{activeFunc?.formula}</span>
                {activeFunc?.description}
              </>
            )}
          </div>
          {slice && (
            <span className="font-mono text-[11px] text-slate-400">
              范围 [{slice.global_min.toExponential(2)}, {slice.global_max.toExponential(2)}] a.u.
            </span>
          )}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Dual View: Left 2D Heatmap, Right 3D Isosurface */}
      <ResizableSplitPane
        storageKey="realspace_workspace"
        defaultSplit={50}
        left={
          <div className="glass-panel rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <Sliders className="w-4 h-4 text-cyan-400" />
                <h3 className="text-xs font-bold text-slate-100">
                  2D 切面分布热图 ({plane.toUpperCase()})
                </h3>
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-300">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showContours}
                    onChange={(e) => setShowContours(e.target.checked)}
                    className="accent-sky-400"
                  />
                  <span>等高线</span>
                </label>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showAtoms}
                    onChange={(e) => setShowAtoms(e.target.checked)}
                    className="accent-sky-400"
                  />
                  <span>原子投影</span>
                </label>
              </div>
            </div>

            {slice ? (
              <>
                <Heatmap2DCanvas
                  slice={slice}
                  colormap={colormap}
                  bonds={inspection?.bonds || []}
                  showAtoms={showAtoms}
                  showContours={showContours}
                  funcName={
                    colorCubeId
                      ? espShellOptimized
                        ? '电子密度 ρ(r) (壳层优化)'
                        : 'ESP'
                      : activeFunc?.name
                  }
                />
                <div className="flex items-center gap-3 text-xs">
                  <span className="text-slate-400 shrink-0">
                    切面层 ({slice.slice_index}/{slice.max_index}) ·{' '}
                    {slice.slice_coord_angstrom.toFixed(2)} Å
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={slice.max_index}
                    value={slice.slice_index}
                    onChange={(e) => handlePlaneOrIndexChange(plane, Number(e.target.value))}
                    className="flex-1 accent-sky-400 cursor-pointer"
                  />
                </div>
              </>
            ) : (
              <div className="h-[clamp(320px,50vh,540px)] resize-y overflow-auto rounded-xl border border-dashed border-slate-800 flex flex-col items-center justify-center text-slate-500">
                <Box className="w-8 h-8 mb-2 text-slate-600" />
                <p className="text-xs">点击「计算 2D/3D 实空间场」生成交互式热图</p>
              </div>
            )}
          </div>
        }
        right={
          <div className="space-y-3">
            <Molecule3DCanvas
              atoms={inspection?.atoms || []}
              bonds={inspection?.bonds || []}
              isosurface={mappedSurface}
              espPalette={mode !== 'bwr' && mappedSurface?.positive.scalars ? {
                mode, stops: mode === 'custom' ? stops : ['#0000ff', '#00ff00', '#ff0000'],
              } : undefined}
              isoOpacity={isoOpacity}
              onIsoOpacityChange={setIsoOpacity}
              title={
                colorCubeId
                  ? `ESP 映射表面 · ρ = ${isovalue.toFixed(3)} a.u.`
                  : `3D 等值面体渲染 · ${activeFunc?.signed ? '±' : ''}${isovalue.toFixed(3)} a.u.`
              }
              heightClass="h-[440px]"
            />
            <div className="glass-panel rounded-xl px-4 py-2.5 flex items-center gap-3 text-xs flex-wrap">
              <span className="text-slate-300 shrink-0">3D 等值面阈值</span>
              <input
                type="range"
                min={colorCubeId ? 0.0005 : 0.001}
                max={0.35}
                step={colorCubeId ? 0.0005 : 0.002}
                value={Math.min(0.35, Math.max(colorCubeId ? 0.0005 : 0.001, isovalue))}
                onChange={(e) => handleIsoSlider(parseFloat(e.target.value))}
                className="flex-1 min-w-[140px] accent-cyan-400 cursor-pointer"
              />
              <div className="flex items-center gap-1 shrink-0">
                <input
                  type="number"
                  step={0.001}
                  min={0.0001}
                  value={isovalue}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    if (Number.isFinite(v) && v > 0) handleIsoSlider(v);
                  }}
                  className="w-24 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 font-mono text-cyan-300 text-xs"
                  title="可直接输入任意正等值面阈值 (a.u.)"
                />
                <span className="font-mono text-slate-400">a.u.</span>
              </div>
              {colorCubeId && espShellOptimized && Math.abs(isovalue - 0.001) > 1e-9 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleRecomputeFullEsp(isovalue)}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 font-semibold text-[11px] cursor-pointer disabled:opacity-50 transition"
                >
                  {busy ? '正在重算全网格 ESP...' : `重算全网格 ESP (ρ=${isovalue.toFixed(4)})`}
                </button>
              )}
            </div>

            {colorCubeId && (
              <div className="glass-panel rounded-xl px-4 py-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-sky-300">ESP 色标上下限调节</span>
                  <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-[10px] font-mono">
                    <button
                      onClick={() => handleEspUnitToggle('kcal')}
                      className={`px-2 py-0.5 rounded-md cursor-pointer ${
                        espUnit === 'kcal'
                          ? 'bg-sky-500 text-slate-950 font-bold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      kcal/mol
                    </button>
                    <button
                      onClick={() => handleEspUnitToggle('au')}
                      className={`px-2 py-0.5 rounded-md cursor-pointer ${
                        espUnit === 'au'
                          ? 'bg-sky-500 text-slate-950 font-bold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      a.u.
                    </button>
                  </div>
                </div>

                {isosurface?.positive.scalars && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex gap-1 bg-slate-950 border border-slate-800 rounded-lg p-0.5">
                      {(['bwr', 'bgr', 'custom'] as const).map((value) => (
                        <button key={value} aria-pressed={mode === value} onClick={() => setMode(value)}
                          className={`px-2 py-1 rounded-md text-[11px] cursor-pointer ${mode === value
                            ? 'bg-sky-500 text-slate-950 font-bold' : 'text-slate-400 hover:text-slate-200'}`}>
                          {value === 'custom' ? '自定义' : value.toUpperCase()}
                        </button>
                      ))}
                    </div>
                    {mode === 'custom' && stops.map((color, i) => (
                      <input key={i} type="color" value={color} aria-label={['低值颜色', '中值颜色', '高值颜色'][i]}
                        className="w-7 h-6 cursor-pointer bg-transparent"
                        onChange={(e) => {
                          const next: ColorStops = [...stops];
                          next[i] = e.target.value;
                          setStops(next);
                        }} />
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                  <label className="flex items-center gap-1.5 text-blue-300">
                    <span>最小值</span>
                    <input
                      type="number"
                      step={espUnit === 'kcal' ? 1 : 0.002}
                      value={espMinInput}
                      onChange={(e) => handleEspInputChange('min', e.target.value)}
                      className="w-24 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-blue-300"
                    />
                  </label>
                  <span className="text-slate-500">~</span>
                  <label className="flex items-center gap-1.5 text-rose-300">
                    <span>最大值</span>
                    <input
                      type="number"
                      step={espUnit === 'kcal' ? 1 : 0.002}
                      value={espMaxInput}
                      onChange={(e) => handleEspInputChange('max', e.target.value)}
                      className="w-24 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-rose-300"
                    />
                  </label>
                  <span className="text-slate-400 text-[10px]">
                    {espUnit === 'kcal' ? 'kcal/mol' : 'a.u.'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                  <button
                    onClick={handleEspAutoRange}
                    className="px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-400/40 text-sky-200 hover:bg-sky-500/30 font-semibold cursor-pointer"
                  >
                    自动识别表面极值
                  </button>
                  <button
                    onClick={() => handleEspRangeUpdate(-0.042, 0.028)}
                    className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 hover:border-sky-400 text-slate-300 cursor-pointer"
                  >
                    常用有机 (-0.042~+0.028 a.u.)
                  </button>
                  <button
                    onClick={() => handleEspRangeUpdate(-0.04, 0.04)}
                    className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 hover:border-sky-400 text-slate-300 cursor-pointer"
                  >
                    对称 (±0.040 a.u.)
                  </button>
                </div>
              </div>
            )}
          </div>
        }
      />

      {/* 1D Line Profile Section (Menu 3) */}
      <div className="glass-panel rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-cyan-400" />
            <h3 className="text-xs font-bold text-slate-100 uppercase tracking-wider">
              1D 键轴线性质分布剖面 (Menu 3)
            </h3>
          </div>
          <div className="flex items-center gap-2 text-xs flex-wrap">
            <span className="text-slate-400">原子1</span>
            <input
              type="number"
              min={1}
              max={Math.max(1, inspection?.atoms.length || 999)}
              value={atom1}
              onChange={(e) => setAtom1(Math.max(1, Number(e.target.value)))}
              className="w-16 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 font-mono text-slate-200"
            />
            <span className="text-slate-400">原子2</span>
            <input
              type="number"
              min={1}
              max={Math.max(1, inspection?.atoms.length || 999)}
              value={atom2}
              onChange={(e) => setAtom2(Math.max(1, Number(e.target.value)))}
              className="w-16 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 font-mono text-slate-200"
            />
            <button
              disabled={lineBusy || !inspection || inspection.atoms.length < 2}
              onClick={handleComputeLine}
              title={inspection && inspection.atoms.length < 2 ? '单原子体系无法提取两原子连线剖面' : '提取两原子连线一维分布'}
              className="px-3.5 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-400/35 font-semibold cursor-pointer disabled:opacity-50"
            >
              {lineBusy ? '计算中...' : '提取 1D 线性质曲线'}
            </button>
            <ExportToolbar
              title={`${inspection?.file_name || 'mol'}_line_${funcId}`}
              rows={linePoints}
            />
          </div>
        </div>
        {linePoints.length > 0 ? (
          <LineProfileChart
            points={linePoints}
            title={`原子 ${atom1} — 原子 ${atom2} 沿线 ${activeFunc?.name || funcId} 分布`}
          />
        ) : (
          <div className="py-6 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
            选择起止原子序号后点击「提取 1D 线性质曲线」，自动导出并绘制 1D 物理量曲线
          </div>
        )}
      </div>
      </div>
    </div>
  );
};

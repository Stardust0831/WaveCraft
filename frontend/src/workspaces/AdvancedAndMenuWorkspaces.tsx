import React, { useMemo, useState, useEffect } from 'react';
import {
  Bookmark,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  GitMerge,
  Hexagon,
  Loader2,
  Play,
  Plus,
  Search,
  Share2,
  Star,
  Terminal,
  Trash2,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  AromaticityResult,
  CdftAtomEntry,
  CriticalPoint,
  CustomMenuTemplate,
  EspSurfaceResult,
  FuzzyResult,
  MenuCategory,
  MenuFunctionTemplate,
  MoleculeInspection,
  MultipoleResult,
  PlanarityResult,
  TaskRecord,
  BatchWorkflowRow,
} from '../types/quantum';
import { Molecule3DCanvas } from '../components/Molecule3DCanvas';
import { ExportToolbar } from '../components/ExportToolbar';
import { ExpandableConsole } from '../components/ExpandableConsole';
import { Tooltip } from '../components/Tooltip';
import { ResizableSplitPane } from '../components/ResizableSplitPane';

export const AdvancedToolsWorkspace: React.FC<{
  inspection: MoleculeInspection | null;
}> = ({ inspection }) => {
  const [cps, setCps] = useState<CriticalPoint[]>([]);
  const [aromMethod, setAromMethod] = useState('HOMA');
  const [ringAtoms, setRingAtoms] = useState('1,2,3,4,5,6');
  const [aromRes, setAromRes] = useState<AromaticityResult | null>(null);
  const [exportFmt, setExportFmt] = useState('xyz');
  const [exportedInfo, setExportedInfo] = useState<{
    filename: string;
    exported_path: string;
    size_bytes: number;
    preview: string;
  } | null>(null);
  const [stdout, setStdout] = useState('');
  const [fuzzyRes, setFuzzyRes] = useState<FuzzyResult | null>(null);
  const [cdftEntries, setCdftEntries] = useState<CdftAtomEntry[]>([]);
  const [multipoleRes, setMultipoleRes] = useState<MultipoleResult | null>(null);
  const [planarityRes, setPlanarityRes] = useState<PlanarityResult | null>(null);
  const [heavyOnly, setHeavyOnly] = useState(true);
  const [espRes, setEspRes] = useState<EspSurfaceResult | null>(null);
  const [espSpacing, setEspSpacing] = useState(0.25);
  const [batchPathsText, setBatchPathsText] = useState(
    '/path/to/mol01.fchk\n/path/to/mol02.fchk\n/path/to/mol03.fchk'
  );
  const [batchIncludeEsp, setBatchIncludeEsp] = useState(false);
  const [batchRows, setBatchRows] = useState<BatchWorkflowRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runPlanarity = async () => {
    if (!inspection) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.calculatePlanarity(inspection.file_path, heavyOnly);
      setPlanarityRes(res.planarity);
      setStdout(res.stdout);
    } catch (e: any) {
      setError(e.message || 'MPP/SDP 平面性分析失败');
    } finally {
      setBusy(false);
    }
  };

  const runEspSurface = async () => {
    if (!inspection) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.calculateEspSurface(inspection.file_path, espSpacing);
      setEspRes(res.esp);
      setStdout(res.stdout);
    } catch (e: any) {
      setError(e.message || 'ESP 分子表面分析失败');
    } finally {
      setBusy(false);
    }
  };

  const runBatchWorkflow = async () => {
    const file_paths = batchPathsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (file_paths.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.runOscBatchWorkflow({
        file_paths,
        include_mpp: true,
        include_esp: batchIncludeEsp,
        esp_grid_spacing: 0.35,
      });
      setBatchRows(res.rows);
    } catch (e: any) {
      setError(e.message || '多分子批处理工作流执行失败');
    } finally {
      setBusy(false);
    }
  };

  const runFuzzy = async () => {
    if (!inspection) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.calculateFuzzy(inspection.file_path, 'li_di');
      setFuzzyRes(res.fuzzy);
      setStdout(res.stdout);
    } catch (e: any) {
      setError(e.message || 'Fuzzy 原子空间分析失败');
    } finally {
      setBusy(false);
    }
  };

  const runCdftAndMultipole = async () => {
    if (!inspection) return;
    setBusy(true);
    setError(null);
    try {
      const [cRes, mRes] = await Promise.all([
        api.calculateCdft(inspection.file_path, 'ow_fukui'),
        api.calculateMultipole(inspection.file_path),
      ]);
      setCdftEntries(cRes.entries);
      setMultipoleRes(mRes.multipole);
      setStdout(cRes.stdout + '\n\n' + mRes.stdout);
    } catch (e: any) {
      setError(e.message || 'CDFT / 电多极矩分析失败');
    } finally {
      setBusy(false);
    }
  };

  const runAim = async () => {
    if (!inspection) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.calculateAim(inspection.file_path);
      setCps(res.critical_points);
      setStdout(res.stdout);
    } catch (e: any) {
      setError(e.message || 'AIM 拓扑分析失败');
    } finally {
      setBusy(false);
    }
  };

  const runAromaticity = async () => {
    if (!inspection) return;
    if (!ringAtoms.trim()) {
      setError('请先填写环原子序号（例如苯环输入 1,2,3,4,5,6；Shannon 指数请填写环上 BCP 临界点序号）');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.calculateAromaticity(
        inspection.file_path,
        aromMethod,
        ringAtoms.trim()
      );
      setAromRes(res.aromaticity);
      setStdout(res.stdout);
    } catch (e: any) {
      setError(e.message || '芳香性计算失败');
    } finally {
      setBusy(false);
    }
  };

  const runExport = async () => {
    if (!inspection) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.exportStructure(inspection.file_path, exportFmt);
      setExportedInfo(res);
    } catch (e: any) {
      setError(e.message || '文件导出失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
          {error}
        </div>
      )}

      <ResizableSplitPane
        storageKey="aim_topology"
        defaultSplit={58}
        left={
          <div className="space-y-4">
            <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitMerge className="w-4 h-4 text-orange-400" />
                <h3 className="text-sm font-bold text-slate-100">
                  AIM QTAIM 临界点拓扑分析
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <ExportToolbar
                  title={`${inspection?.file_name || 'mol'}_aim_cps`}
                  rows={cps}
                  rawText={stdout}
                />
                <button
                  disabled={busy || !inspection}
                  onClick={runAim}
                  className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  <span>搜索全部临界点</span>
                </button>
              </div>
            </div>

            <Molecule3DCanvas
              atoms={inspection?.atoms || []}
              bonds={inspection?.bonds || []}
              criticalPoints={cps}
              title={`3D AIM 临界点图谱 (${cps.length} 个临界点)`}
              heightClass="h-[420px]"
            />

            <div className="glass-panel rounded-2xl p-4">
              <div className="max-h-[200px] overflow-y-auto rounded-xl border border-slate-800">
                <table className="w-full text-xs font-mono">
                  <thead className="bg-slate-900 text-slate-400 sticky top-0">
                    <tr>
                      <th className="py-1.5 px-2 text-left">CP</th>
                      <th className="py-1.5 px-2 text-left">类型</th>
                      <th className="py-1.5 px-2 text-right">坐标 (Å)</th>
                      <th className="py-1.5 px-2 text-right">ρ(r)</th>
                      <th className="py-1.5 px-2 text-right">∇²ρ(r)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {cps.map((cp) => (
                      <tr key={cp.index} className="hover:bg-slate-800/40">
                        <td className="py-1 px-2 text-slate-300">#{cp.index}</td>
                        <td className="py-1 px-2 text-orange-300">{cp.cp_type_label}</td>
                        <td className="py-1 px-2 text-right text-slate-400">
                          ({cp.x.toFixed(2)}, {cp.y.toFixed(2)}, {cp.z.toFixed(2)})
                        </td>
                        <td className="py-1 px-2 text-right text-sky-300">
                          {cp.rho !== undefined && cp.rho !== null ? cp.rho.toFixed(4) : '—'}
                        </td>
                        <td className="py-1 px-2 text-right text-cyan-300">
                          {cp.laplacian !== undefined && cp.laplacian !== null
                            ? cp.laplacian.toFixed(4)
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        }
        right={
          <div className="space-y-4">
            {/* Aromaticity */}
            <div className="glass-panel rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Hexagon className="w-4 h-4 text-sky-400" />
                  <h3 className="text-sm font-bold text-slate-100">
                    芳香性与电子离域分析 (Menu 25)
                  </h3>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  value={aromMethod}
                  onChange={(e) => setAromMethod(e.target.value)}
                  className="flex-1 min-w-[160px] bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-100"
                >
                  <option value="HOMA">HOMA 几何芳香性 (Menu 25-6)</option>
                  <option value="Bird">Bird 芳香性指数 (Menu 25-6)</option>
                  <option value="PDI">PDI 对位离域指数 (Menu 15-5)</option>
                  <option value="FLU">FLU 芳香性波动指数 (Menu 15-6)</option>
                  <option value="MCI">MCI 多中心键级 (Menu 25-1)</option>
                  <option value="Shannon">Shannon 芳香性指数 (Menu 2-20)</option>
                </select>
                <button
                  disabled={busy || !inspection}
                  onClick={runAromaticity}
                  className="px-4 py-1.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border border-sky-400/35 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  计算指数
                </button>
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-400 shrink-0">
                    {aromMethod === 'Shannon' ? '环上 BCP 序号' : '环原子序号'}
                  </span>
                  <input
                    type="text"
                    value={ringAtoms}
                    onChange={(e) => setRingAtoms(e.target.value)}
                    placeholder={
                      aromMethod === 'Shannon'
                        ? '先执行左侧 AIM，填入环上 BCP 序号如 13,14,15,16,17,18'
                        : '按成键顺序填入，如 1,2,3,4,5,6'
                    }
                    className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-100"
                  />
                </div>
                <p className="text-[10px] text-slate-500">
                  {aromMethod === 'Shannon'
                    ? '提示：Shannon 芳香性需输入环骨架上各键临界点 (3,-1) 的 CP 序号。'
                    : '提示：请按环上原子成键连接顺序输入序号（逗号分隔，例如苯环 1,2,3,4,5,6）。'}
                </p>
              </div>
              {aromRes && (
                <div className="grid grid-cols-3 gap-2 text-xs font-mono">
                  <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                    HOMA: <b className="text-emerald-300">{aromRes.homa !== null && aromRes.homa !== undefined ? aromRes.homa.toFixed(4) : '—'}</b>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                    Bird: <b className="text-cyan-300">{aromRes.bird !== null && aromRes.bird !== undefined ? aromRes.bird.toFixed(4) : '—'}</b>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                    PDI: <b className="text-amber-300">{aromRes.pdi !== null && aromRes.pdi !== undefined ? aromRes.pdi.toFixed(4) : '—'}</b>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                    FLU: <b className="text-violet-300">{aromRes.flu !== null && aromRes.flu !== undefined ? aromRes.flu.toFixed(4) : '—'}</b>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                    MCI: <b className="text-rose-300">{aromRes.mci !== null && aromRes.mci !== undefined ? aromRes.mci.toFixed(4) : '—'}</b>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                    Shannon: <b className="text-sky-300">{aromRes.shannon_index !== null && aromRes.shannon_index !== undefined ? aromRes.shannon_index.toFixed(6) : '—'}</b>
                  </div>
                </div>
              )}
            </div>

            {/* Multi-format Converter */}
            <div className="glass-panel rounded-2xl p-4 space-y-3">
              <div className="flex items-center gap-2">
                <Share2 className="w-4 h-4 text-emerald-400" />
                <h3 className="text-sm font-bold text-slate-100">
                  波函数与结构格式转换 (Menu 100-2)
                </h3>
              </div>
              <div className="flex gap-2">
                <select
                  value={exportFmt}
                  onChange={(e) => setExportFmt(e.target.value)}
                  className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-100"
                >
                  <option value="xyz">XYZ 笛卡尔坐标 (.xyz)</option>
                  <option value="pdb">PDB 结构格式 (.pdb)</option>
                  <option value="wfn">WFN 波函数格式 (.wfn)</option>
                  <option value="wfx">WFX 扩展波函数 (.wfx)</option>
                  <option value="molden">Molden 格式 (.molden)</option>
                  <option value="mwfn">Multiwfn 现代波函数 (.mwfn)</option>
                  <option value="fch">Gaussian FCHK (.fch)</option>
                </select>
                <button
                  disabled={busy || !inspection}
                  onClick={runExport}
                  className="px-4 py-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-400/35 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  转换导出
                </button>
              </div>
              {exportedInfo && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-emerald-300 font-mono">
                      {exportedInfo.filename} ({(exportedInfo.size_bytes / 1024).toFixed(1)} KB)
                    </span>
                    <a
                      href={api.downloadUrl(exportedInfo.exported_path)}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-bold hover:bg-emerald-400"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>下载文件</span>
                    </a>
                  </div>
                  <pre className="max-h-36 overflow-auto rounded-xl bg-slate-950 border border-slate-800 p-2.5 text-[11px] font-mono text-slate-300">
                    {exportedInfo.preview}
                  </pre>
                </div>
              )}
            </div>

            <div className="glass-panel rounded-2xl p-4">
              <ExpandableConsole
                title="原始计算输出"
                content={stdout}
                placeholder="执行 AIM 或芳香性分析后，Multiwfn 终端输出将显示于此。"
                initialHeight={180}
                onClear={() => setStdout('')}
              />
            </div>
          </div>
        }
      />

      {/* Fuzzy Atomic Space (Menu 15) & CDFT + Multipole (Menu 22 & 300-5) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-6 glass-panel rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-100">
              Fuzzy 模糊原子空间 · 局域/离域指数 (Menu 15)
            </h3>
            <button
              disabled={busy || !inspection}
              onClick={runFuzzy}
              className="px-3.5 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-400/35 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              计算 LI / DI 矩阵
            </button>
          </div>

          {fuzzyRes && fuzzyRes.li_entries.length > 0 ? (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                {fuzzyRes.li_entries.map((e) => (
                  <div
                    key={e.index}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono"
                  >
                    <span className="text-slate-400">
                      {e.index}({e.element}):{' '}
                    </span>
                    <span className="text-cyan-300 font-bold">{e.localization_index.toFixed(3)}</span>
                  </div>
                ))}
              </div>
              {fuzzyRes.di_matrix.length > 0 && (
                <div className="max-h-40 overflow-auto rounded-xl border border-slate-800">
                  <table className="w-full text-[11px] font-mono">
                    <thead className="bg-slate-900 text-slate-400">
                      <tr>
                        <th className="py-1 px-2 text-left">DI 矩阵</th>
                        {fuzzyRes.di_matrix[0].map((_, j) => (
                          <th key={j} className="py-1 px-2 text-right">
                            #{j + 1}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {fuzzyRes.di_matrix.map((row, i) => (
                        <tr key={i}>
                          <td className="py-1 px-2 text-slate-400">#{i + 1}</td>
                          {row.map((val, j) => (
                            <td key={j} className="py-1 px-2 text-right text-slate-200">
                              {val.toFixed(3)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
              点击「计算 LI / DI 矩阵」解析原子电子定域化指数与多原子键共享电子对数
            </div>
          )}
        </div>

        <div className="xl:col-span-6 glass-panel rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-100">
              概念 DFT (OW-Fukui) 与电多极矩 (Menu 22 / 300)
            </h3>
            <button
              disabled={busy || !inspection}
              onClick={runCdftAndMultipole}
              className="px-3.5 py-1.5 rounded-xl bg-violet-500/20 hover:bg-violet-500/30 text-violet-200 border border-violet-400/35 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              计算反应性与偶极矩
            </button>
          </div>

          {multipoleRes && (
            <div className="grid grid-cols-2 gap-2 text-xs font-mono">
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                总偶极矩:{' '}
                <b className="text-sky-300">
                  {multipoleRes.dipole_debye !== undefined && multipoleRes.dipole_debye !== null
                    ? `${multipoleRes.dipole_debye.toFixed(4)} Debye`
                    : '—'}
                </b>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                电子空间范围 &lt;R²&gt;:{' '}
                <b className="text-violet-300">
                  {multipoleRes.spatial_extent_r2 !== undefined &&
                  multipoleRes.spatial_extent_r2 !== null
                    ? `${multipoleRes.spatial_extent_r2.toFixed(2)} a.u.`
                    : '—'}
                </b>
              </div>
            </div>
          )}

          {cdftEntries.length > 0 ? (
            <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-800">
              <table className="w-full text-xs font-mono">
                <thead className="bg-slate-900 text-slate-400 sticky top-0">
                  <tr>
                    <th className="py-1.5 px-2 text-left">原子</th>
                    <th className="py-1.5 px-2 text-right">f⁻ (亲电)</th>
                    <th className="py-1.5 px-2 text-right">f⁺ (亲核)</th>
                    <th className="py-1.5 px-2 text-right">Δf (双描述符)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {cdftEntries.map((c) => (
                    <tr key={c.index}>
                      <td className="py-1 px-2 text-slate-200">
                        {c.index}({c.element})
                      </td>
                      <td className="py-1 px-2 text-right text-sky-300">
                        {c.f_minus?.toFixed(4) ?? '—'}
                      </td>
                      <td className="py-1 px-2 text-right text-emerald-300">
                        {c.f_plus?.toFixed(4) ?? '—'}
                      </td>
                      <td className="py-1 px-2 text-right text-violet-300">
                        {c.dual_descriptor?.toFixed(4) ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
              点击「计算反应性与偶极矩」一键获取轨道权重 Fukui 指标及偶极矩/空间范围
            </div>
          )}
        </div>
      </div>

      {/* MPP/SDP 平面性 (Menu 26-3) & ESP 表面定量描述符 (Menu 12) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-6 glass-panel rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-100">
              分子平面性 MPP / SDP (Menu 26-3)
            </h3>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={heavyOnly}
                  onChange={(e) => setHeavyOnly(e.target.checked)}
                />
                <span>仅重原子</span>
              </label>
              <button
                disabled={busy || !inspection}
                onClick={runPlanarity}
                className="px-3.5 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-400/35 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                计算 MPP / SDP
              </button>
            </div>
          </div>

          {planarityRes ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
                <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                  MPP: <b className="text-amber-300">{planarityRes.mpp_angstrom?.toFixed(4) ?? '—'} Å</b>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                  SDP: <b className="text-sky-300">{planarityRes.sdp_angstrom?.toFixed(4) ?? '—'} Å</b>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                  Max+: <b className="text-rose-300">{planarityRes.max_positive_angstrom?.toFixed(3) ?? '—'} Å</b>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                  Max-: <b className="text-cyan-300">{planarityRes.max_negative_angstrom?.toFixed(3) ?? '—'} Å</b>
                </div>
              </div>
              {planarityRes.atom_deviations.length > 0 && (
                <div className="max-h-40 overflow-y-auto rounded-xl border border-slate-800">
                  <table className="w-full text-xs font-mono">
                    <thead className="bg-slate-900 text-slate-400 sticky top-0">
                      <tr>
                        <th className="py-1.5 px-2 text-left">原子</th>
                        <th className="py-1.5 px-2 text-right">平面偏离 d_s (Å)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {planarityRes.atom_deviations.slice(0, 40).map((a) => (
                        <tr key={a.atom_index}>
                          <td className="py-1 px-2 text-slate-200">{a.atom_index}({a.element})</td>
                          <td className={`py-1 px-2 text-right ${a.deviation_angstrom >= 0 ? 'text-rose-300' : 'text-sky-300'}`}>
                            {a.deviation_angstrom.toFixed(5)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
              点击「计算 MPP / SDP」获取分子最小二乘拟合平面偏离指标与原子偏离明细
            </div>
          )}
        </div>

        <div className="xl:col-span-6 glass-panel rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-100">
              ESP 分子表面定量分析 (Menu 12)
            </h3>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400">步长:</span>
              <input
                type="number"
                step={0.05}
                min={0.15}
                max={0.5}
                value={espSpacing}
                onChange={(e) => setEspSpacing(Number(e.target.value) || 0.25)}
                className="w-16 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-xs font-mono text-slate-200"
              />
              <button
                disabled={busy || !inspection}
                onClick={runEspSurface}
                className="px-3.5 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-400/35 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                计算 ESP 表面描述符
              </button>
            </div>
          </div>

          {espRes ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs font-mono">
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                Vs,min: <b className="text-sky-300">{espRes.vs_min_kcal?.toFixed(2) ?? '—'} kcal/mol</b>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                Vs,max: <b className="text-rose-300">{espRes.vs_max_kcal?.toFixed(2) ?? '—'} kcal/mol</b>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                MPI: <b className="text-amber-300">{espRes.mpi_kcal?.toFixed(3) ?? '—'} kcal/mol</b>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                总表面积: <b className="text-slate-200">{espRes.overall_area_angstrom2?.toFixed(2) ?? '—'} Å²</b>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                σ²_tot: <b className="text-violet-300">{espRes.sigma2_tot_kcal2?.toFixed(2) ?? '—'}</b>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                ν / Π: <b className="text-emerald-300">{espRes.balance_nu?.toFixed(4) ?? '—'} / {espRes.internal_charge_sep_pi_kcal?.toFixed(2) ?? '—'}</b>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                极性面积比: <b className="text-cyan-300">{espRes.polar_area_pct?.toFixed(1) ?? '—'}%</b>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                体积: <b className="text-slate-200">{espRes.volume_angstrom3?.toFixed(2) ?? '—'} Å³</b>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                密度: <b className="text-slate-200">{espRes.density_g_cm3?.toFixed(3) ?? '—'} g/cm³</b>
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
              点击「计算 ESP 表面描述符」提取 0.001 a.u. 电子密度面上的 Vs,min / Vs,max / MPI / σ² / ν / Π
            </div>
          )}
        </div>
      </div>

      {/* 多分子有机光电体系批处理对比工作流 */}
      <div className="glass-panel rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-100">
              多分子批量分析工作流（HOMO/LUMO + 偶极矩 + MPP/SDP + ESP）
            </h3>
            <p className="text-xs text-slate-400">
              每行一个波函数文件路径（支持 .fchk / .wfn / .wfx / .molden / .gbw 等），一键汇总电子结构、偶极矩与平面性对比表
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={batchIncludeEsp}
                onChange={(e) => setBatchIncludeEsp(e.target.checked)}
              />
              <span>含 ESP 描述符 (较耗时)</span>
            </label>
            <button
              disabled={busy}
              onClick={runBatchWorkflow}
              className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-500 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              <span>运行批处理对比</span>
            </button>
            <ExportToolbar title="wavecraft_batch_summary" rows={batchRows} />
          </div>
        </div>

        <textarea
          value={batchPathsText}
          onChange={(e) => setBatchPathsText(e.target.value)}
          rows={3}
          className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs font-mono text-slate-200"
          placeholder="每行输入一个波函数文件绝对路径 (.fchk / .wfn / .gbw / .molden)..."
        />

        {batchRows.length > 0 && (
          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-xs font-mono">
              <thead className="bg-slate-900 text-slate-400">
                <tr>
                  <th className="py-2 px-3 text-left">分子</th>
                  <th className="py-2 px-3 text-right">原子数</th>
                  <th className="py-2 px-3 text-right">HOMO (eV)</th>
                  <th className="py-2 px-3 text-right">LUMO (eV)</th>
                  <th className="py-2 px-3 text-right">Gap (eV)</th>
                  <th className="py-2 px-3 text-right">Dipole (D)</th>
                  <th className="py-2 px-3 text-right">MPP (Å)</th>
                  <th className="py-2 px-3 text-right">SDP (Å)</th>
                  {batchIncludeEsp && <th className="py-2 px-3 text-right">Vs,min / Vs,max / MPI</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {batchRows.map((r) => (
                  <tr key={r.file_path} className="hover:bg-slate-900/50">
                    <td className="py-1.5 px-3 text-slate-100 font-semibold">{r.name}</td>
                    <td className="py-1.5 px-3 text-right text-slate-300">{r.atom_count}</td>
                    <td className="py-1.5 px-3 text-right text-sky-300">{r.homo_ev?.toFixed(2) ?? '—'}</td>
                    <td className="py-1.5 px-3 text-right text-emerald-300">{r.lumo_ev?.toFixed(2) ?? '—'}</td>
                    <td className="py-1.5 px-3 text-right text-amber-300">{r.gap_ev?.toFixed(2) ?? '—'}</td>
                    <td className="py-1.5 px-3 text-right text-violet-300">{r.dipole_debye?.toFixed(2) ?? '—'}</td>
                    <td className="py-1.5 px-3 text-right text-amber-200">{r.mpp_angstrom?.toFixed(3) ?? '—'}</td>
                    <td className="py-1.5 px-3 text-right text-cyan-200">{r.sdp_angstrom?.toFixed(3) ?? '—'}</td>
                    {batchIncludeEsp && (
                      <td className="py-1.5 px-3 text-right text-rose-300">
                        {r.esp
                          ? `${r.esp.vs_min_kcal?.toFixed(1) ?? '—'} / ${r.esp.vs_max_kcal?.toFixed(1) ?? '—'} / ${r.esp.mpi_kcal?.toFixed(2) ?? '—'}`
                          : '—'}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export const FunctionMenuWorkspace: React.FC<{
  inspection: MoleculeInspection | null;
  categories: MenuCategory[];
  tasks: TaskRecord[];
  selectedTemplate: MenuFunctionTemplate | null;
  onSelectTemplate: (fn: MenuFunctionTemplate) => void;
  onRefreshTasks: () => void;
}> = ({
  inspection,
  categories,
  tasks,
  selectedTemplate,
  onSelectTemplate,
  onRefreshTasks,
}) => {
  const [filter, setFilter] = useState('');
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [customCmdText, setCustomCmdText] = useState('');
  const [stdout, setStdout] = useState('');
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isTerminalMaximized, setIsTerminalMaximized] = useState(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isTerminalMaximized) {
        setIsTerminalMaximized(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isTerminalMaximized]);

  // Custom User Templates
  const [customTemplates, setCustomTemplates] = useState<CustomMenuTemplate[]>([]);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [newTplName, setNewTplName] = useState('');
  const [newTplDesc, setNewTplDesc] = useState('');
  const [copied, setCopied] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  useEffect(() => {
    api
      .getCustomMenuTemplates()
      .then((res) => {
        if (res?.templates) setCustomTemplates(res.templates);
      })
      .catch(() => {});
  }, []);

  const handleSaveAsCustomTemplate = async () => {
    if (!newTplName.trim()) return;
    const cmds = customCmdText.split(/\r?\n/).map((s) => s.trimEnd());
    const newTpl: CustomMenuTemplate = {
      id: `custom_${Date.now()}`,
      name: newTplName.trim(),
      description: newTplDesc.trim() || '用户自定义命令流',
      commands: cmds,
      created_at: new Date().toLocaleDateString(),
    };
    const updated = [newTpl, ...customTemplates];
    setCustomTemplates(updated);
    try {
      await api.saveCustomMenuTemplates(updated);
      setSaveNotice(`已成功保存为自定义模板: 「${newTpl.name}」`);
      setTimeout(() => setSaveNotice(null), 3000);
      setSaveModalOpen(false);
      setNewTplName('');
      setNewTplDesc('');
    } catch (e: any) {
      alert(`保存失败: ${e.message}`);
    }
  };

  const handleDeleteCustomTemplate = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('确定要删除此自定义命令流模板吗？')) return;
    const updated = customTemplates.filter((t) => t.id !== id);
    setCustomTemplates(updated);
    try {
      await api.saveCustomMenuTemplates(updated);
    } catch (e: any) {
      console.error(e);
    }
  };

  const handleSelectCustomTemplate = (t: CustomMenuTemplate) => {
    onSelectTemplate({
      id: t.id,
      main_id: 'custom',
      sub_id: '1',
      name: t.name,
      description: t.description,
      result_type: 'raw',
      command_template: t.commands,
      params: [],
    });
    setCustomCmdText(t.commands.join('\n'));
  };

  const copyCommands = () => {
    if (!customCmdText) return;
    navigator.clipboard.writeText(customCmdText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleExportScript = (type: 'sh' | 'bat') => {
    if (!customCmdText.trim()) return;
    const molName = inspection?.file_name || 'molecule';
    const lines = customCmdText.split(/\r?\n/).map((s) => s.trimEnd());
    let content = '';
    if (type === 'sh') {
      content = `#!/bin/bash\n# WaveCraft Multiwfn Custom Command Script\n# Target: ${molName}\nMultiwfn "${molName}" << 'EOF'\n${lines.join('\n')}\nEOF\n`;
    } else {
      content = `@echo off\n:: WaveCraft Multiwfn Custom Command Batch Script\n:: Target: ${molName}\n(for %%i in (\n${lines.map(l => `  "${l}"`).join('\n')}\n) do @echo %%~i) | Multiwfn "${molName}"\n`;
    }
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${molName}_custom_commands.${type}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  React.useEffect(() => {
    if (!selectedTemplate && categories.length > 0 && categories[0].items.length > 0) {
      onSelectTemplate(categories[0].items[0]);
    }
  }, [categories, selectedTemplate, onSelectTemplate]);

  React.useEffect(() => {
    if (!selectedTemplate) return;
    const init: Record<string, string> = {};
    for (const p of selectedTemplate.params) {
      init[p.key] = p.default_value;
    }
    setParamValues(init);
  }, [selectedTemplate]);

  const resolvedCommands = useMemo(() => {
    if (!selectedTemplate) return [];
    return selectedTemplate.command_template.map((cmd) => {
      if (cmd.startsWith('{') && cmd.endsWith('}')) {
        const key = cmd.slice(1, -1);
        const val = paramValues[key] ?? '';
        return val.includes(':') ? val.split(':')[0] : val;
      }
      return cmd;
    });
  }, [selectedTemplate, paramValues]);

  React.useEffect(() => {
    setCustomCmdText(resolvedCommands.join('\n'));
  }, [resolvedCommands]);

  const runCommand = async () => {
    if (!inspection) return;
    const cmds = customCmdText
      .split(/\r?\n/)
      .map((s) => s.trimEnd());
    setBusy(true);
    setError(null);
    try {
      const res = await api.executeRaw(
        inspection.file_path,
        cmds,
        selectedTemplate ? `${selectedTemplate.id} ${selectedTemplate.name}` : '自定义指令'
      );
      setStdout(res.stdout);
      setDurationMs(res.duration_ms);
      onRefreshTasks();
    } catch (e: any) {
      setError(e.message || '执行 Multiwfn 指令失败');
      onRefreshTasks();
    } finally {
      setBusy(false);
    }
  };

  const handleClearTasks = async () => {
    await api.clearTasks();
    onRefreshTasks();
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
      {/* Left: Menu Tree */}
      <div className="xl:col-span-4 glass-panel rounded-2xl p-4 space-y-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="过滤 Multiwfn 功能 (如 电荷/ELF/AIM/NCI)..."
            className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-8 pr-3 py-2 text-xs text-slate-100"
          />
        </div>

        <div className="max-h-[560px] overflow-y-auto space-y-3 pr-1">
          {/* Custom Templates Section */}
          {customTemplates.length > 0 && (
            <div className="space-y-1 pb-2 border-b border-slate-800/80">
              <div className="flex items-center justify-between text-[11px] font-bold text-amber-400 px-1">
                <span className="flex items-center gap-1">
                  <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                  <span>我的自定义命令流 ({customTemplates.length})</span>
                </span>
              </div>
              {customTemplates.map((t) => {
                const active = selectedTemplate?.id === t.id;
                return (
                  <div
                    key={t.id}
                    className={`flex items-center justify-between px-2.5 py-1.5 rounded-xl text-xs transition border group ${
                      active
                        ? 'bg-amber-500/20 border-amber-400/50 text-amber-100'
                        : 'bg-slate-900/60 border-transparent hover:border-slate-700 text-slate-300'
                    }`}
                  >
                    <button
                      onClick={() => handleSelectCustomTemplate(t)}
                      className="flex-1 text-left min-w-0 cursor-pointer"
                    >
                      <span className="font-mono text-amber-300 mr-1.5">[⭐]</span>
                      <span className="font-medium truncate">{t.name}</span>
                    </button>
                    <Tooltip content="永久删除此自定义模板" position="left">
                      <button
                        onClick={(e) => handleDeleteCustomTemplate(t.id, e)}
                        className="opacity-0 group-hover:opacity-100 p-1 text-slate-500 hover:text-rose-400 transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </Tooltip>
                  </div>
                );
              })}
            </div>
          )}

          {categories.map((cat) => {
            const q = filter.trim().toLowerCase();
            const matched = cat.items.filter(
              (item) =>
                !q ||
                item.name.toLowerCase().includes(q) ||
                item.description.toLowerCase().includes(q) ||
                item.id.toLowerCase().includes(q) ||
                cat.name.toLowerCase().includes(q)
            );
            if (matched.length === 0) return null;
            return (
              <div key={cat.id} className="space-y-1">
                <div className="text-[11px] font-bold text-sky-400 px-1">{cat.name}</div>
                {matched.map((item) => {
                  const active = selectedTemplate?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => onSelectTemplate(item)}
                      className={`w-full text-left px-2.5 py-2 rounded-xl text-xs transition cursor-pointer border ${
                        active
                          ? 'bg-sky-500/20 border-sky-400/50 text-sky-100'
                          : 'bg-slate-900/60 border-transparent hover:border-slate-700 text-slate-300'
                      }`}
                    >
                      <span className="font-mono text-cyan-400 mr-1.5">[{item.id}]</span>
                      <span className="font-medium">{item.name}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      {/* Right: Parameter Form, Command Stream, Output & Task Queue */}
      <div className="xl:col-span-8 space-y-4">
        <div className="glass-panel rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-sky-400" />
              <h3 className="text-sm font-bold text-slate-100">
                {selectedTemplate
                  ? `[${selectedTemplate.id}] ${selectedTemplate.name}`
                  : 'Multiwfn 指令执行器'}
              </h3>
            </div>
            {durationMs !== null && (
              <span className="text-xs font-mono text-emerald-300">
                耗时 {(durationMs / 1000).toFixed(2)}s
              </span>
            )}
          </div>

          {selectedTemplate && (
            <p className="text-xs text-slate-400">{selectedTemplate.description}</p>
          )}

          {selectedTemplate && selectedTemplate.params.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              {selectedTemplate.params.map((p) => (
                <div key={p.key}>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    {p.name}
                  </label>
                  {p.param_type === 'select' ? (
                    <select
                      value={paramValues[p.key] ?? p.default_value}
                      onChange={(e) =>
                        setParamValues((prev) => ({ ...prev, [p.key]: e.target.value }))
                      }
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                    >
                      {p.options.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={paramValues[p.key] ?? p.default_value}
                      onChange={(e) =>
                        setParamValues((prev) => ({ ...prev, [p.key]: e.target.value }))
                      }
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-100"
                    />
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
            <div className="md:col-span-4">
              <label className="block text-[11px] text-slate-400 mb-1">
                实际命令流 (可自定义编辑)
              </label>
              <textarea
                rows={5}
                value={customCmdText}
                onChange={(e) => setCustomCmdText(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs font-mono text-cyan-300"
              />
              <button
                disabled={busy || !inspection}
                onClick={runCommand}
                className="mt-2 w-full py-2 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>执行 Multiwfn 命令序列</span>
              </button>

              <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                <Tooltip content="将当前编写的命令流持久化保存为快捷模板，支持随时一键调用" title="另存模板">
                  <button
                    type="button"
                    onClick={() => setSaveModalOpen(true)}
                    className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-[11px] font-medium text-amber-300 flex items-center gap-1 transition cursor-pointer"
                  >
                    <Star className="w-3 h-3 text-amber-400" />
                    <span>另存为自定义模板</span>
                  </button>
                </Tooltip>

                <Tooltip content="复制当前命令序列至系统剪贴板" title="剪贴板">
                  <button
                    type="button"
                    onClick={copyCommands}
                    className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 text-[11px] text-slate-300 hover:text-white flex items-center gap-1 transition cursor-pointer"
                  >
                    {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copied ? '已复制' : '复制'}</span>
                  </button>
                </Tooltip>

                <Tooltip content="导出为 Linux Shell 批处理执行脚本 (.sh)" title="跨平台脚本">
                  <button
                    type="button"
                    onClick={() => handleExportScript('sh')}
                    className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 text-[11px] font-mono text-slate-300 hover:text-white transition cursor-pointer"
                  >
                    .sh
                  </button>
                </Tooltip>

                <Tooltip content="导出为 Windows CMD/Batch 批处理执行脚本 (.bat)" title="跨平台脚本">
                  <button
                    type="button"
                    onClick={() => handleExportScript('bat')}
                    className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 text-[11px] font-mono text-slate-300 hover:text-white transition cursor-pointer"
                  >
                    .bat
                  </button>
                </Tooltip>
              </div>

              {saveNotice && (
                <div className="mt-1.5 p-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-200">
                  {saveNotice}
                </div>
              )}
            </div>

            <div className="md:col-span-8">
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] text-slate-400">Multiwfn 标准输出流</label>
                <div className="flex items-center gap-1.5">
                  <ExportToolbar title="multiwfn_raw_output" rawText={stdout} />
                  <Tooltip content="全屏沉浸浏览 Multiwfn 完整控制台输出" title="终端全屏" shortcut="[F]">
                    <button
                      type="button"
                      onClick={() => setIsTerminalMaximized(true)}
                      className="p-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-sky-300 transition cursor-pointer"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                    </button>
                  </Tooltip>
                </div>
              </div>
              <ExpandableConsole
                title="终端输出流"
                content={stdout}
                placeholder="选择功能项并点击执行后，Multiwfn 实时输出将显示在此处..."
                initialHeight={240}
                onClear={() => setStdout('')}
              />
            </div>
          </div>

          {/* Fullscreen Terminal Modal */}
          {isTerminalMaximized && (
            <div className="fixed inset-0 z-50 bg-[#070b12]/95 backdrop-blur-2xl p-6 flex flex-col">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                <div className="flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-sky-400" />
                  <span className="text-sm font-bold text-slate-100">
                    Multiwfn 完整控制台输出流 (全屏沉浸模式)
                  </span>
                  <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                    {stdout ? stdout.split('\n').length : 0} 行输出
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <ExportToolbar title="multiwfn_raw_output_fullscreen" rawText={stdout} />
                  <Tooltip content="退出全屏模式" shortcut="[Esc]">
                    <button
                      type="button"
                      onClick={() => setIsTerminalMaximized(false)}
                      className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-white transition cursor-pointer"
                    >
                      <Minimize2 className="w-4 h-4" />
                    </button>
                  </Tooltip>
                </div>
              </div>
              <pre className="flex-1 overflow-auto rounded-xl bg-slate-950 border border-slate-800/80 p-4 text-xs font-mono text-slate-200 whitespace-pre-wrap mt-3 leading-relaxed">
                {stdout || '选择功能项并点击执行后，Multiwfn 实时输出将显示在此处...'}
              </pre>
            </div>
          )}

          {error && (
            <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>

        {/* Task Execution Queue History */}
        <div className="glass-panel rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-2">
              <Clock className="w-3.5 h-3.5 text-sky-400" />
              <span>异步计算任务审计日志 ({tasks.length})</span>
            </h3>
            {tasks.length > 0 && (
              <button
                onClick={handleClearTasks}
                className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-rose-300 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" /> 清空历史
              </button>
            )}
          </div>
          <div className="max-h-[200px] overflow-y-auto space-y-1.5">
            {tasks.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 text-center">暂无任务记录</div>
            ) : (
              tasks.map((t) => (
                <div
                  key={t.id}
                  className="px-3 py-2 rounded-xl bg-slate-900/70 border border-slate-800 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <CheckCircle2
                      className={`w-3.5 h-3.5 shrink-0 ${
                        t.status === 'completed'
                          ? 'text-emerald-400'
                          : t.status === 'failed'
                            ? 'text-rose-400'
                            : 'text-sky-400 animate-pulse'
                      }`}
                    />
                    <span className="font-semibold text-slate-200 truncate">{t.name}</span>
                    <span className="text-[11px] font-mono text-slate-500 truncate">
                      [{t.commands.join(' → ')}]
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 shrink-0">
                    {t.duration_ms !== undefined && t.duration_ms !== null
                      ? `${(t.duration_ms / 1000).toFixed(2)}s`
                      : t.status}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Save Custom Template Modal Dialog */}
      {saveModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-slate-900 border border-amber-500/40 rounded-2xl p-5 max-w-md w-full space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-100 flex items-center gap-1.5">
                <Star className="w-4 h-4 text-amber-400 fill-amber-400" />
                <span>保存为自定义 Multiwfn 命令模板</span>
              </h3>
              <button
                onClick={() => setSaveModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                  模板名称 *
                </label>
                <input
                  value={newTplName}
                  onChange={(e) => setNewTplName(e.target.value)}
                  placeholder="如：[我的] 苯二聚体 IGMH 快速计算"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 text-xs focus:outline-none focus:border-amber-400"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                  模板描述与说明
                </label>
                <input
                  value={newTplDesc}
                  onChange={(e) => setNewTplDesc(e.target.value)}
                  placeholder="如：设定两片段执行 IGMH 弱相互作用分析并输出"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 text-xs focus:outline-none focus:border-amber-400"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                  命令流预览 ({customCmdText.split(/\r?\n/).filter(Boolean).length} 行指令)
                </label>
                <pre className="max-h-28 overflow-auto bg-slate-950 border border-slate-800 rounded-xl p-2.5 font-mono text-[11px] text-cyan-300 whitespace-pre-wrap">
                  {customCmdText || '(空)'}
                </pre>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                onClick={() => setSaveModalOpen(false)}
                className="px-3 py-1.5 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 text-xs cursor-pointer"
              >
                取消
              </button>
              <button
                disabled={!newTplName.trim()}
                onClick={handleSaveAsCustomTemplate}
                className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:brightness-110 text-slate-950 font-bold text-xs disabled:opacity-50 cursor-pointer shadow-lg shadow-amber-500/20"
              >
                保存模板
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

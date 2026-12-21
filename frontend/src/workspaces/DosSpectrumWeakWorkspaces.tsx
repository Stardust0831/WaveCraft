import React, { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, ChevronLeft, ChevronRight, Columns, LayoutGrid, Loader2, MoveUpRight, Pause, Play, Rows, Sparkles, Waves } from 'lucide-react';
import { api } from '../api/client';
import type {
  DosCurve,
  DualIsosurfaceResult,
  ExampleFileInfo,
  MoleculeInspection,
  NciPoint,
  OrbitalInfo,
  SpectrumCurve,
  VibrationalMode,
} from '../types/quantum';
import {
  DosChart,
  NciScatterChart,
  SpectrumChart,
} from '../components/ScientificChart';
import { Molecule3DCanvas, type CustomColorScaleConfig, type FragmentStyleSpec } from '../components/Molecule3DCanvas';

const DEFAULT_FRAG_COLORS = [
  '#38bdf8',
  '#fb7185',
  '#34d399',
  '#fbbf24',
  '#a78bfa',
  '#f97316',
  '#22d3ee',
  '#e879f9',
];
import { ExportToolbar } from '../components/ExportToolbar';
import { MultiMolSpectrumCompare } from '../components/MultiMolSpectrumCompare';
import { Tooltip } from '../components/Tooltip';
import { ResizableSplitPane } from '../components/ResizableSplitPane';
import { ExpandableConsole } from '../components/ExpandableConsole';
import { CapabilityNotice } from '../components/CapabilityNotice';

export const DosWorkspace: React.FC<{
  inspection: MoleculeInspection | null;
}> = ({ inspection }) => {
  const [fwhm, setFwhm] = useState(0.6);
  const [broadening, setBroadening] = useState<'Gaussian' | 'Lorentzian'>('Gaussian');
  const [curve, setCurve] = useState<DosCurve | null>(null);
  const [orbitals, setOrbitals] = useState<OrbitalInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runDos = async (nextFwhm?: number, nextBroad?: 'Gaussian' | 'Lorentzian') => {
    if (!inspection) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.calculateDos({
        file_path: inspection.file_path,
        fwhm_ev: nextFwhm ?? fwhm,
        broadening: nextBroad ?? broadening,
      });
      setCurve(res.curve);
      setOrbitals(res.orbitals);
    } catch (e: any) {
      setError(e.message || 'DOS 计算失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <CapabilityNotice
        inspection={inspection}
        needs={['orbital_levels']}
        title="当前文件未解析到轨道能级：无法绘制总态密度 TDOS / PDOS"
      />
      <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Activity className="w-4 h-4 text-sky-400" />
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-400">展宽函数</span>
            <select
              value={broadening}
              onChange={(e) => {
                const b = e.target.value as 'Gaussian' | 'Lorentzian';
                setBroadening(b);
                if (curve) runDos(fwhm, b);
              }}
              className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-100"
            >
              <option value="Gaussian">高斯展宽 (Gaussian)</option>
              <option value="Lorentzian">洛伦兹展宽 (Lorentzian)</option>
            </select>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-400">FWHM (eV)</span>
            <input
              type="range"
              min={0.1}
              max={2.0}
              step={0.05}
              value={fwhm}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                setFwhm(v);
              }}
              className="w-28 accent-sky-400 cursor-pointer"
            />
            <span className="font-mono text-sky-300 w-10">{fwhm.toFixed(2)}</span>
          </div>
          <button
            disabled={busy || !inspection}
            onClick={() => runDos()}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            <span>生成 TDOS 谱图</span>
          </button>
        </div>

        <ExportToolbar
          title={`${inspection?.file_name || 'mol'}_dos`}
          rows={curve?.points}
        />
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
          {error}
        </div>
      )}

      <ResizableSplitPane
        storageKey="dos_workspace"
        defaultSplit={66}
        left={
          <div className="glass-panel rounded-2xl p-4">
            {curve ? (
              <DosChart curve={curve} />
            ) : (
              <div className="min-h-[240px] h-[340px] resize-y overflow-auto flex items-center justify-center text-xs text-slate-500">
                点击「生成 TDOS 谱图」绘制总态密度、占据态与虚态密度曲线
              </div>
            )}
          </div>
        }
        right={
          <div className="glass-panel rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                分子轨道能级表 ({(orbitals.length ? orbitals : inspection?.orbitals || []).length})
              </h3>
              <ExportToolbar
                title={`${inspection?.file_name || 'mol'}_mo_energies`}
                rows={(orbitals.length ? orbitals : inspection?.orbitals || []).map((o) => ({
                  MO: o.index,
                  标签: o.label || '',
                  自旋: o.spin_type || 'Alpha',
                  能量_eV: Number(o.energy_ev.toFixed(4)),
                  占据数: Number(o.occupancy.toFixed(2)),
                }))}
              />
            </div>
            <div className="min-h-[180px] max-h-[70vh] resize-y overflow-y-auto rounded-xl border border-slate-800">
              <table className="w-full text-xs font-mono">
                <thead className="bg-slate-900 text-slate-400 sticky top-0">
                  <tr>
                    <th className="py-1.5 px-2 text-left">MO</th>
                    <th className="py-1.5 px-2 text-right">能量 (eV)</th>
                    <th className="py-1.5 px-2 text-right">占据</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {(orbitals.length ? orbitals : inspection?.orbitals || []).map((o) => (
                    <tr
                      key={`${o.index}-${o.spin_type}`}
                      className={
                        o.label === 'HOMO' || o.label === 'LUMO'
                          ? 'bg-sky-500/10 text-sky-200 font-semibold'
                          : 'hover:bg-slate-800/40'
                      }
                    >
                      <td className="py-1 px-2">
                        #{o.index} {o.label ? `(${o.label})` : ''}
                      </td>
                      <td className="py-1 px-2 text-right">{o.energy_ev.toFixed(3)}</td>
                      <td className="py-1 px-2 text-right">{o.occupancy.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        }
      />
    </div>
  );
};

function inferSpecTypeFromName(fileName?: string): string {
  const lower = (fileName || '').toLowerCase();
  if (lower.includes('vcd')) return 'VCD';
  if (lower.includes('ecd') || lower.includes('asn_tddft')) return 'ECD';
  if (lower.includes('raman')) return 'Raman';
  if (lower.includes('freq') || lower.includes('_ir')) return 'IR';
  return 'UV-Vis';
}

export const SpectrumWorkspace: React.FC<{
  inspection: MoleculeInspection | null;
  examples: ExampleFileInfo[];
  onSelectFile: (path: string) => void;
}> = ({ inspection, examples, onSelectFile }) => {
  const [specTab, setSpecTab] = useState<'single' | 'compare'>('single');
  const [specType, setSpecType] = useState(() => inferSpecTypeFromName(inspection?.file_name));
  const [broadening, setBroadening] = useState<'Gaussian' | 'Lorentzian'>('Gaussian');
  const [fwhm, setFwhm] = useState(20);
  const [curve, setCurve] = useState<SpectrumCurve | null>(null);
  const [normalModes, setNormalModes] = useState<VibrationalMode[]>([]);
  const [selectedModeIdx, setSelectedModeIdx] = useState<number | null>(null);
  const [vibPlaying, setVibPlaying] = useState(false);
  const [vibAmplitude, setVibAmplitude] = useState(1.2);
  const [vibSpeed, setVibSpeed] = useState(1.0);
  const [vibShowVectors, setVibShowVectors] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeMode =
    selectedModeIdx !== null && selectedModeIdx >= 0 && selectedModeIdx < normalModes.length
      ? normalModes[selectedModeIdx]
      : null;

  const findMatchingModeIndex = (freq: number): number | null => {
    if (normalModes.length === 0) return null;
    let bestIdx = -1;
    let bestDiff = Infinity;
    for (let i = 0; i < normalModes.length; i++) {
      const diff = Math.abs(normalModes[i].frequency_cm1 - freq);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestDiff <= 2.5 ? bestIdx : null;
  };

  // Clear stale spectrum data and auto-match vibrational/electronic mode when switching files
  useEffect(() => {
    setCurve(null);
    setNormalModes([]);
    setSelectedModeIdx(null);
    setVibPlaying(false);
    setError(null);
    if (!inspection) return;
    const caps = inspection.capabilities;
    if (caps?.has_vibrational_frequencies && !caps?.has_excited_states) {
      setSpecType((prev) =>
        prev === 'IR' || prev === 'Raman' || prev === 'VCD' ? prev : 'IR'
      );
    } else if (caps?.has_excited_states && !caps?.has_vibrational_frequencies) {
      setSpecType((prev) =>
        prev === 'UV-Vis' || prev === 'ECD' ? prev : inferSpecTypeFromName(inspection.file_name)
      );
    }
  }, [inspection?.file_path]);

  const spectralExamples = examples
    .filter((e) => {
      const rel = e.relative_path.toLowerCase();
      return (
        rel.startsWith('spectra/') &&
        (rel.endsWith('.out') || rel.endsWith('.log')) &&
        !rel.includes('nmr/tms')
      );
    })
    .sort((a, b) => {
      const score = (n: string) => {
        const l = n.toLowerCase();
        if (l.includes('indigo_td-b3lyp_water')) return 0;
        if (l.includes('nh3bf3_freq')) return 1;
        if (l.includes('2-methyloxirane_raman')) return 2;
        if (l.includes('acetic_acid_tddft')) return 3;
        return 4;
      };
      return score(a.name) - score(b.name);
    });

  const runSpectrum = async () => {
    if (!inspection) return;
    const ext = inspection.extension.toLowerCase();
    if (!['out', 'log', 'txt', 'dat', 'csv'].includes(ext)) {
      setError(
        `当前文件 ${inspection.file_name} (.${inspection.extension}) 仅含基态结构/波函数，不包含振动频率或激发态跃迁数据；请打开含 # freq 或 # td 的 .out/.log 输出文件，或点击上方推荐示例。`
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.calculateSpectrum({
        file_path: inspection.file_path,
        spec_type: specType,
        fwhm,
        broadening,
      });
      setCurve(res.curve);
      const modes = res.normal_modes || [];
      setNormalModes(modes);
      if (modes.length > 0) {
        // Default to the strongest active peak (pause-first like MatterViz; user clicks row or Play)
        let best = 0;
        let bestScore = -1;
        modes.forEach((m, i) => {
          const s = (specType === 'Raman' ? m.raman_activity : m.ir_intensity) ?? 0;
          if (s > bestScore) {
            bestScore = s;
            best = i;
          }
        });
        setSelectedModeIdx(best);
        setVibPlaying(false);
      } else {
        setSelectedModeIdx(null);
        setVibPlaying(false);
      }
      if (res.peak_count === 0) {
        setError(
          '当前文件未检测到可用的振动频率（Gaussian IR Inten / ORCA IR SPECTRUM / RAMAN SPECTRUM）或激发态跃迁数据。请确认计算任务已包含 # freq 或 ! Freq / ! NumFreq，或从上方推荐示例一键切换测试。'
        );
      }
    } catch (e: any) {
      setError(e.message || '光谱解析失败');
    } finally {
      setBusy(false);
    }
  };

  const spectrumNeeds =
    specType === 'IR' || specType === 'Raman' || specType === 'VCD'
      ? ['spectrum_ir']
      : ['spectrum_electronic'];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setSpecTab('single')}
          className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
            specTab === 'single'
              ? 'bg-violet-500/20 border-violet-400/50 text-violet-200'
              : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
          }`}
        >
          单分子光谱与 3D 振动联动
        </button>
        <button
          type="button"
          onClick={() => setSpecTab('compare')}
          className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
            specTab === 'compare'
              ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
              : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
          }`}
        >
          多分子光谱叠加对比（UV-Vis / IR / Raman）
        </button>
      </div>

      {specTab === 'compare' ? (
        <MultiMolSpectrumCompare
          currentInspection={inspection}
          defaultSpecType={specType}
          defaultBroadening={broadening}
          defaultFwhm={fwhm}
        />
      ) : (
      <>
      <CapabilityNotice
        inspection={inspection}
        needs={spectrumNeeds}
        title={
          specType === 'IR' || specType === 'Raman' || specType === 'VCD'
            ? '当前文件未检测到振动频率数据：IR / Raman / VCD 振动光谱不可用'
            : '当前文件未检测到 TD-DFT 激发态数据：UV-Vis / ECD 电子光谱不可用'
        }
      />
      <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Waves className="w-4 h-4 text-violet-400" />
          <select
            value={specType}
            onChange={(e) => setSpecType(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-100"
          >
            <option value="UV-Vis">UV-Vis 紫外-可见吸收光谱</option>
            <option value="IR">IR 红外振动光谱</option>
            <option value="Raman">Raman 拉曼光谱</option>
            <option value="ECD">ECD 电子圆二色谱</option>
            <option value="VCD">VCD 振动圆二色谱</option>
          </select>

          <select
            value={broadening}
            onChange={(e) => setBroadening(e.target.value as 'Gaussian' | 'Lorentzian')}
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-100"
          >
            <option value="Gaussian">高斯展宽</option>
            <option value="Lorentzian">洛伦兹展宽</option>
          </select>

          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-400">FWHM</span>
            <input
              type="number"
              min={1}
              max={200}
              value={fwhm}
              onChange={(e) => setFwhm(Number(e.target.value))}
              className="w-16 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 font-mono text-slate-100"
            />
          </div>

          <button
            disabled={busy || !inspection}
            onClick={runSpectrum}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-violet-500 to-fuchsia-500 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            <span>模拟展宽光谱</span>
          </button>
        </div>

        <ExportToolbar
          title={`${inspection?.file_name || 'spec'}_${specType}`}
          rows={curve?.peaks}
        />
      </div>

      {/* Quick Spectral Example Switcher */}
      {spectralExamples.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap text-xs">
          <span className="text-slate-400">推荐光谱测试文件:</span>
          {spectralExamples.slice(0, 6).map((ex) => (
            <button
              key={ex.path}
              onClick={() => {
                const lower = ex.name.toLowerCase();
                if (lower.includes('freq')) setSpecType('IR');
                else if (lower.includes('raman')) setSpecType('Raman');
                else setSpecType('UV-Vis');
                onSelectFile(ex.path);
              }}
              className={`px-2.5 py-1 rounded-lg border transition cursor-pointer ${
                inspection?.file_path === ex.path
                  ? 'bg-violet-500/20 border-violet-400 text-violet-200'
                  : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-violet-500/40'
              }`}
            >
              {ex.name}
            </button>
          ))}
        </div>
      )}

      {/* Crystal-clear file requirement guidance when a ground-state wavefunction (.fchk/.wfn/.xyz) is loaded */}
      {inspection &&
        !['out', 'log', 'txt', 'dat', 'csv'].includes(inspection.extension.toLowerCase()) && (
          <div className="p-3.5 rounded-2xl bg-sky-500/10 border border-sky-400/35 text-xs text-slate-200 space-y-2">
            <div className="font-bold text-sky-300 flex items-center gap-2">
              <span>光谱分析输入文件说明（当前已载入：{inspection.file_name}）</span>
            </div>
            <p className="text-slate-300 leading-relaxed">
              当前文件为 <code className="px-1 py-0.5 rounded bg-slate-900 text-amber-300">.{inspection.extension}</code>（仅包含基态结构/波函数，不包含振动频率或电子激发态跃迁信息），因此无法直接展宽光谱。
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] font-mono">
              <div className="p-2 rounded-xl bg-slate-950/80 border border-slate-800">
                <span className="text-emerald-300 font-bold">IR / Raman / VCD 振动光谱：</span>
                <span className="text-slate-300">需加载含频率分析（Gaussian <code className="text-sky-300"># freq</code> 或 ORCA <code className="text-sky-300">! Freq</code>）的 <code className="text-amber-300">.log / .out</code> 输出文件</span>
              </div>
              <div className="p-2 rounded-xl bg-slate-950/80 border border-slate-800">
                <span className="text-violet-300 font-bold">UV-Vis / ECD 电子吸收光谱：</span>
                <span className="text-slate-300">需加载含激发态计算（Gaussian <code className="text-sky-300"># td</code> 或 ORCA <code className="text-sky-300">%tddft</code>）的 <code className="text-amber-300">.log / .out</code> 输出文件（或两列数据 <code className="text-amber-300">.txt/.csv</code>）</span>
              </div>
            </div>
            <p className="text-[11px] text-slate-400">
              普通几何优化（仅 <code className="text-slate-300">Opt</code>）或基态单点（仅 <code className="text-slate-300">SP</code>）结果不含上述数据。您可以点击顶部「打开文件」载入自己的 <code className="text-slate-300">.log/.out</code>，或直接点击上方推荐的 Multiwfn 光谱示例文件立即体验！
            </p>
          </div>
        )}

      {error && (
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
          {error}
        </div>
      )}

      <ResizableSplitPane
        storageKey="spectrum_workspace"
        defaultSplit={66}
        left={
          <div className="space-y-4">
            <div className="glass-panel rounded-2xl p-4">
              {curve && curve.peaks.length > 0 ? (
                <SpectrumChart curve={curve} />
              ) : (
                <div className="min-h-[240px] h-[340px] resize-y overflow-auto flex items-center justify-center text-xs text-slate-500">
                  选择含频率/TDDFT 激发态的 .out/.log 文件并点击「模拟展宽光谱」
                </div>
              )}
            </div>

            {normalModes.length > 0 && inspection && inspection.atoms.length > 0 && (
              <div className="glass-panel rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-cyan-300">
                      3D 分子振动模式联动（GaussView 模式）
                    </span>
                    {activeMode && (
                      <span
                        className={`text-[11px] font-mono px-2 py-0.5 rounded-full border ${
                          activeMode.is_imaginary
                            ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                            : 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200'
                        }`}
                      >
                        Mode {activeMode.index} · {activeMode.frequency_cm1.toFixed(2)} cm⁻¹
                        {activeMode.is_imaginary ? ' · 虚频' : ''}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap text-xs">
                    <button
                      onClick={() =>
                        setSelectedModeIdx((prev) =>
                          prev === null ? 0 : (prev - 1 + normalModes.length) % normalModes.length
                        )
                      }
                      className="p-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 hover:border-cyan-400/60 cursor-pointer"
                      title="上一振动模式"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setVibPlaying((p) => !p)}
                      className={`px-3 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer ${
                        vibPlaying
                          ? 'bg-amber-500/20 border-amber-400/60 text-amber-200'
                          : 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                      }`}
                    >
                      {vibPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      <span>{vibPlaying ? '暂停' : '播放振动'}</span>
                    </button>
                    <button
                      onClick={() =>
                        setSelectedModeIdx((prev) =>
                          prev === null ? 0 : (prev + 1) % normalModes.length
                        )
                      }
                      className="p-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 hover:border-cyan-400/60 cursor-pointer"
                      title="下一振动模式"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setVibShowVectors((v) => !v)}
                      className={`px-2.5 py-1 rounded-lg border flex items-center gap-1 cursor-pointer ${
                        vibShowVectors
                          ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                          : 'bg-slate-900 border-slate-700 text-slate-400'
                      }`}
                      title="显示/隐藏位移矢量箭头"
                    >
                      <MoveUpRight className="w-3.5 h-3.5" />
                      <span>矢量箭头</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
                  <label className="flex items-center gap-2">
                    <span className="text-slate-400">振幅</span>
                    <input
                      type="range"
                      min={0.2}
                      max={3.0}
                      step={0.1}
                      value={vibAmplitude}
                      onChange={(e) => setVibAmplitude(Number(e.target.value))}
                      className="w-24 accent-cyan-400"
                    />
                    <span className="font-mono w-9">{vibAmplitude.toFixed(1)}×</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <span className="text-slate-400">速度</span>
                    <input
                      type="range"
                      min={0.4}
                      max={2.5}
                      step={0.1}
                      value={vibSpeed}
                      onChange={(e) => setVibSpeed(Number(e.target.value))}
                      className="w-24 accent-cyan-400"
                    />
                    <span className="font-mono w-9">{vibSpeed.toFixed(1)}×</span>
                  </label>
                  <span className="text-slate-500">
                    提示：点击右侧振动峰表格任意行（或聚焦表格按 ↑/↓）即可实时切换振动模式并保持当前视角。
                  </span>
                </div>

                <Molecule3DCanvas
                  atoms={inspection.atoms}
                  bonds={inspection.bonds}
                  vibrationalMode={activeMode}
                  vibPlaying={vibPlaying}
                  vibAmplitude={vibAmplitude}
                  vibSpeed={vibSpeed}
                  vibShowVectors={vibShowVectors}
                  title={
                    activeMode
                      ? `振动预览 · Mode ${activeMode.index} (${activeMode.frequency_cm1.toFixed(1)} cm⁻¹)`
                      : '振动预览'
                  }
                  heightClass="h-[340px]"
                  defaultHeight={340}
                />
              </div>
            )}
          </div>
        }
        right={
          <div className="glass-panel rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
              <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                跃迁 / 振动峰列表 ({curve?.peaks.length || 0})
                {normalModes.length > 0 && (
                  <span className="ml-2 text-[10px] normal-case text-cyan-300">
                    点击行同步 3D 振动
                  </span>
                )}
              </h3>
              <ExportToolbar
                title={`${inspection?.file_name || 'spec'}_${specType}_peaks`}
                rows={curve?.peaks.map((p) => ({
                  序号: p.index,
                  位置: Number(p.x_value.toFixed(4)),
                  强度: Number(p.intensity.toFixed(6)),
                }))}
              />
            </div>
            <div
              tabIndex={0}
              onKeyDown={(e) => {
                if (normalModes.length === 0) return;
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSelectedModeIdx((prev) =>
                    prev === null ? 0 : Math.min(normalModes.length - 1, prev + 1)
                  );
                  setVibPlaying(true);
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSelectedModeIdx((prev) =>
                    prev === null ? 0 : Math.max(0, prev - 1)
                  );
                  setVibPlaying(true);
                } else if (e.key === ' ') {
                  e.preventDefault();
                  setVibPlaying((p) => !p);
                }
              }}
              className="min-h-[180px] max-h-[75vh] resize-y overflow-y-auto rounded-xl border border-slate-800 focus:outline-none focus:ring-1 focus:ring-cyan-500/40"
            >
              <table className="w-full text-xs font-mono">
                <thead className="bg-slate-900 text-slate-400 sticky top-0">
                  <tr>
                    <th className="py-1.5 px-2 text-left">#</th>
                    <th className="py-1.5 px-2 text-right">位置</th>
                    <th className="py-1.5 px-2 text-right">强度</th>
                    {normalModes.length > 0 && (
                      <th className="py-1.5 px-2 text-center">模式</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {(curve?.peaks || []).map((p, idx) => {
                    const matchedIdx = findMatchingModeIndex(p.x_value);
                    const isSelected = matchedIdx !== null && matchedIdx === selectedModeIdx;
                    const isImag = p.x_value < 0;
                    return (
                      <tr
                        key={`${p.index}-${idx}`}
                        onClick={() => {
                          if (matchedIdx !== null) {
                            setSelectedModeIdx(matchedIdx);
                            setVibPlaying(true);
                          }
                        }}
                        className={`transition ${
                          matchedIdx !== null ? 'cursor-pointer' : ''
                        } ${
                          isSelected
                            ? 'bg-cyan-500/20 text-cyan-100 ring-1 ring-inset ring-cyan-400/50'
                            : 'hover:bg-slate-800/50'
                        }`}
                      >
                        <td className="py-1 px-2 text-slate-400">{p.index}</td>
                        <td
                          className={`py-1 px-2 text-right ${
                            isImag ? 'text-amber-300 font-semibold' : 'text-violet-300'
                          }`}
                        >
                          {p.x_value.toFixed(2)}
                        </td>
                        <td className="py-1 px-2 text-right text-slate-200">
                          {p.intensity.toFixed(4)}
                        </td>
                        {normalModes.length > 0 && (
                          <td className="py-1 px-2 text-center">
                            {matchedIdx !== null ? (
                              <span
                                className={`inline-block px-1.5 py-0.5 rounded text-[10px] ${
                                  isSelected
                                    ? 'bg-cyan-400/30 text-cyan-100 font-bold'
                                    : isImag
                                      ? 'bg-amber-500/20 text-amber-200'
                                      : 'bg-slate-800 text-slate-400'
                                }`}
                              >
                                {isSelected ? (vibPlaying ? '振动中' : '已选中') : isImag ? '虚频' : '联动'}
                              </span>
                            ) : (
                              <span className="text-slate-600">-</span>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        }
      />
      </>
      )}
    </div>
  );
};

export const WeakInteractionWorkspace: React.FC<{
  inspection: MoleculeInspection | null;
}> = ({ inspection }) => {
  const [method, setMethod] = useState('IGMH');
  const [gridQuality, setGridQuality] = useState('Coarse');
  const [outputMode, setOutputMode] = useState<'scatter' | 'cube' | 'both'>('both');
  const [fragmentAtoms, setFragmentAtoms] = useState('');
  const [fragmentList, setFragmentList] = useState<string[]>(['']);
  const [fragStyles, setFragStyles] = useState<{ color: string; tint: boolean; opacity: number }[]>([
    { color: DEFAULT_FRAG_COLORS[0], tint: false, opacity: 1.0 },
  ]);
  const [multiFragOpen, setMultiFragOpen] = useState(false);
  const [isovalue, setIsovalue] = useState(0.005);
  const [layoutMode, setLayoutMode] = useState<'side-by-side' | 'stacked' | '3d-focus' | 'scatter-focus'>('side-by-side');
  const [points, setPoints] = useState<NciPoint[]>([]);
  const [packedXyB64, setPackedXyB64] = useState<string>('');
  const [rawScatterCount, setRawScatterCount] = useState<number>(0);
  const [isIntraScatter, setIsIntraScatter] = useState<boolean>(false);
  const [lastTaskId, setLastTaskId] = useState<string>('');
  const [isosurface, setIsosurface] = useState<DualIsosurfaceResult | null>(null);
  const [weakCubeId, setWeakCubeId] = useState<string | null>(null);
  const [weakColorCubeId, setWeakColorCubeId] = useState<string | null>(null);
  const [bgrColorScale, setBgrColorScale] = useState<CustomColorScaleConfig>({
    min: -0.05,
    max: 0.05,
    low: '#0000ff',
    mid: '#00ff00',
    high: '#ff0000',
  });
  const [isoOpacity, setIsoOpacity] = useState(0.65);
  const [stdout, setStdout] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isIgm = method.includes('IGM');

  // Auto-detect disconnected molecular fragments via covalent bond graph (BFS)
  const detectedFragments = useMemo(() => {
    const atoms = inspection?.atoms || [];
    const bonds = inspection?.bonds || [];
    if (atoms.length < 2) return [] as string[];
    const adj = new Map<number, number[]>();
    for (const a of atoms) adj.set(a.index, []);
    for (const b of bonds) {
      adj.get(b.atom1)?.push(b.atom2);
      adj.get(b.atom2)?.push(b.atom1);
    }
    const visited = new Set<number>();
    const comps: number[][] = [];
    for (const a of atoms) {
      if (visited.has(a.index)) continue;
      const comp: number[] = [];
      const q: number[] = [a.index];
      visited.add(a.index);
      while (q.length > 0) {
        const cur = q.shift()!;
        comp.push(cur);
        for (const nxt of adj.get(cur) || []) {
          if (!visited.has(nxt)) {
            visited.add(nxt);
            q.push(nxt);
          }
        }
      }
      comp.sort((x, y) => x - y);
      comps.push(comp);
    }
    const toRangeExpr = (ids: number[]) => {
      if (ids.length === 0) return '';
      const parts: string[] = [];
      let s = ids[0];
      let prev = ids[0];
      for (let i = 1; i < ids.length; i++) {
        if (ids[i] === prev + 1) {
          prev = ids[i];
        } else {
          parts.push(s === prev ? `${s}` : `${s}-${prev}`);
          s = ids[i];
          prev = ids[i];
        }
      }
      parts.push(s === prev ? `${s}` : `${s}-${prev}`);
      return parts.join(',');
    };
    return comps.map(toRangeExpr).filter(Boolean);
  }, [inspection]);

  // Auto dimer fragment suggestion (prefer real disconnected component #1, fallback to half split)
  const dimerSuggestion =
    detectedFragments.length >= 2
      ? detectedFragments[0]
      : inspection && inspection.atoms.length > 2
        ? `1-${Math.floor(inspection.atoms.length / 2)}`
        : null;

  const syncFragmentList = (nextList: string[]) => {
    setFragmentList(nextList);
    setFragStyles((prev) =>
      nextList.map((_, i) => prev[i] || { color: DEFAULT_FRAG_COLORS[i % DEFAULT_FRAG_COLORS.length], tint: false, opacity: 1.0 })
    );
    setFragmentAtoms(
      nextList
        .map((s) => s.trim())
        .filter(Boolean)
        .join('; ')
    );
  };

  const activeFragments = fragmentAtoms
    .split(/[;|\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Detect whether the current fragment split cuts through covalent bonds (which puts huge
  // red/blue "inter-fragment" lobes directly on top of atoms instead of between monomers!).
  const severedBonds = useMemo(() => {
    if (!inspection || activeFragments.length === 0 || !isIgm) return [] as string[];
    const total = inspection.atoms.length;
    const atomFrag = new Map<number, number>();
    const expandExpr = (expr: string): number[] => {
      const res: number[] = [];
      for (const tok of expr.split(/[\s,]+/).filter(Boolean)) {
        const mRange = /^(\d+)-(\d+)$/.exec(tok);
        const mSingle = /^(\d+)$/.exec(tok);
        if (mRange) {
          const a = Number(mRange[1]);
          const b = Number(mRange[2]);
          if (a >= 1 && b >= a && b <= total) {
            for (let k = a; k <= b; k++) res.push(k);
          }
        } else if (mSingle) {
          const a = Number(mSingle[1]);
          if (a >= 1 && a <= total) res.push(a);
        }
      }
      return res;
    };

    const used = new Set<number>();
    activeFragments.forEach((expr, fi) => {
      const low = expr.toLowerCase();
      if (low === 'c' || low === 'a') return;
      for (const id of expandExpr(expr)) {
        atomFrag.set(id, fi + 1);
        used.add(id);
      }
    });
    if (used.size === 0) return [];
    const compFragId = activeFragments.length === 1 ? 2 : activeFragments.findIndex((f) => f.toLowerCase() === 'c') + 1;
    if (compFragId > 0) {
      for (let i = 1; i <= total; i++) {
        if (!used.has(i)) atomFrag.set(i, compFragId);
      }
    }
    const cuts: string[] = [];
    for (const b of inspection.bonds) {
      const f1 = atomFrag.get(b.atom1);
      const f2 = atomFrag.get(b.atom2);
      if (f1 !== undefined && f2 !== undefined && f1 !== f2) {
        cuts.push(`${b.symbol1}${b.atom1}-${b.symbol2}${b.atom2}`);
      }
    }
    return cuts;
  }, [inspection, activeFragments, isIgm]);

  const computedFragmentStyles = useMemo<FragmentStyleSpec[]>(() => {
    if (!inspection || activeFragments.length === 0 || !isIgm) return [];
    const total = inspection.atoms.length;
    const expandExpr = (expr: string): number[] => {
      const res: number[] = [];
      for (const tok of expr.split(/[\s,]+/).filter(Boolean)) {
        const mRange = /^(\d+)-(\d+)$/.exec(tok);
        const mSingle = /^(\d+)$/.exec(tok);
        if (mRange) {
          const a = Number(mRange[1]);
          const b = Number(mRange[2]);
          if (a >= 1 && b >= a && b <= total) {
            for (let k = a; k <= b; k++) res.push(k);
          }
        } else if (mSingle) {
          const a = Number(mSingle[1]);
          if (a >= 1 && a <= total) res.push(a);
        }
      }
      return res;
    };
    const used = new Set<number>();
    const specs: FragmentStyleSpec[] = [];
    const compIdx = activeFragments.findIndex((f) => f.toLowerCase() === 'c');
    activeFragments.forEach((expr, fi) => {
      const low = expr.toLowerCase();
      if (low === 'c' || low === 'a') return;
      const ids = expandExpr(expr);
      ids.forEach((id) => used.add(id));
      const st = fragStyles[fi] || { color: DEFAULT_FRAG_COLORS[fi % DEFAULT_FRAG_COLORS.length], tint: false, opacity: 1.0 };
      if (ids.length > 0 && (st.tint || st.opacity < 0.999)) {
        specs.push({ atomIndices: ids, color: st.tint ? st.color : null, opacity: st.opacity });
      }
    });
    if (used.size > 0) {
      const compIds: number[] = [];
      for (let i = 1; i <= total; i++) {
        if (!used.has(i)) compIds.push(i);
      }
      if (compIds.length > 0) {
        const styleIdx = compIdx >= 0 ? compIdx : activeFragments.length === 1 ? 1 : -1;
        if (styleIdx >= 0) {
          const st = fragStyles[styleIdx] || { color: DEFAULT_FRAG_COLORS[styleIdx % DEFAULT_FRAG_COLORS.length], tint: false, opacity: 1.0 };
          if (st.tint || st.opacity < 0.999) {
            specs.push({ atomIndices: compIds, color: st.tint ? st.color : null, opacity: st.opacity });
          }
        }
      }
    }
    return specs;
  }, [inspection, activeFragments, fragStyles, isIgm]);

  const fragmentSummary =
    activeFragments.length === 0
      ? '单片段（分子内作用）'
      : activeFragments.length === 1
      ? `2 片段（${activeFragments[0]} ↔ 互补集 c）`
      : `${activeFragments.length} 片段（${activeFragments.join(' / ')}）`;

  const runWeak = async () => {
    if (!inspection) return;
    const totalAtoms = inspection.atoms.length;
    if (activeFragments.length > 0) {
      for (let i = 0; i < activeFragments.length; i++) {
        const frag = activeFragments[i];
        if (frag.toLowerCase() === 'c') {
          if (i === 0) {
            setError('互补集 c 不能作为第 1 个片段，请先指定具体原子范围（例如 1-12; c）');
            return;
          }
          continue;
        }
        if (frag.toLowerCase() === 'a') {
          if (activeFragments.length > 1) {
            setError('多片段模式下不能使用全体原子通配符 a，请填写具体原子序号或范围');
            return;
          }
          continue;
        }
        const tokens = frag.split(/[\s,]+/).filter(Boolean);
        for (const tok of tokens) {
          const mRange = /^(\d+)-(\d+)$/.exec(tok);
          const mSingle = /^(\d+)$/.exec(tok);
          if (mRange) {
            const a = Number(mRange[1]);
            const b = Number(mRange[2]);
            if (a < 1 || b < 1 || a > b || (totalAtoms > 0 && b > totalAtoms)) {
              setError(`片段原子范围 "${tok}" 无效或超出当前分子总原子数 (${totalAtoms})`);
              return;
            }
          } else if (mSingle) {
            const a = Number(mSingle[1]);
            if (a < 1 || (totalAtoms > 0 && a > totalAtoms)) {
              setError(`片段原子序号 ${a} 无效或超出当前分子总原子数 (${totalAtoms})`);
              return;
            }
          } else {
            setError(`片段格式无效 "${tok}"（示例: 1-12 或 1,3,5-8；末尾可用 c 表示互补集）`);
            return;
          }
        }
      }
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.calculateWeakInteraction({
        file_path: inspection.file_path,
        method,
        grid_quality: gridQuality,
        output_mode: outputMode,
        fragment_atoms: fragmentAtoms || undefined,
        isovalue,
      });
      setPoints(res.scatter_points);
      setPackedXyB64(res.scatter_packed_b64 || '');
      setRawScatterCount(res.scatter_raw_count || res.scatter_points.length);
      setIsIntraScatter(Boolean(res.scatter_is_intra));
      setLastTaskId(res.task_id || '');
      setWeakCubeId(res.cube_id || null);
      setWeakColorCubeId(res.color_cube_id || null);
      const isDefaultVmd =
        Math.abs(bgrColorScale.min - -0.05) < 1e-6 &&
        Math.abs(bgrColorScale.max - 0.05) < 1e-6 &&
        bgrColorScale.low.toLowerCase() === '#0000ff' &&
        bgrColorScale.mid.toLowerCase() === '#00ff00' &&
        bgrColorScale.high.toLowerCase() === '#ff0000';
      if (!isDefaultVmd && res.cube_id && res.color_cube_id) {
        try {
          const recolored = await api.getCubeIsosurface(res.cube_id, isovalue, {
            color_cube_id: res.color_cube_id,
            color_mode: 'bgr',
            color_min: bgrColorScale.min,
            color_max: bgrColorScale.max,
            color_low: bgrColorScale.low,
            color_mid: bgrColorScale.mid,
            color_high: bgrColorScale.high,
          });
          setIsosurface(recolored);
        } catch {
          setIsosurface(res.isosurface || null);
        }
      } else {
        setIsosurface(res.isosurface || null);
      }
      setStdout(res.stdout);
    } catch (e: any) {
      setError(e.message || '弱相互作用计算失败');
    } finally {
      setBusy(false);
    }
  };

  const handleWeakColorScaleChange = async (cfg: CustomColorScaleConfig) => {
    setBgrColorScale(cfg);
    if (!weakCubeId || !weakColorCubeId) return;
    setError(null);
    try {
      const updated = await api.getCubeIsosurface(weakCubeId, isovalue, {
        color_cube_id: weakColorCubeId,
        color_mode: 'bgr',
        color_min: cfg.min,
        color_max: cfg.max,
        color_low: cfg.low,
        color_mid: cfg.mid,
        color_high: cfg.high,
      });
      setIsosurface(updated);
    } catch (e: any) {
      setError(`更新 3D 色阶失败（请重新点击「计算弱相互作用」刷新 Cube 缓存）：${e?.message || '缓存已失效'}`);
    }
  };

  return (
    <div className="space-y-4">
      <CapabilityNotice
        inspection={inspection}
        needs={['weak']}
        title="当前文件不含完整波函数：IGMH / RDG / NCI 弱相互作用分析不可用"
      />
      {/* Top Configuration & Execution Bar */}
      <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <Sparkles className="w-4 h-4 text-emerald-400" />
          <select
            value={method}
            onChange={(e) => {
              const m = e.target.value;
              setMethod(m);
              if (m === 'IGMH' || m === 'IGM' || m === 'mIGM') {
                setIsovalue(0.005);
              } else {
                setIsovalue(0.5);
              }
            }}
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-100 font-medium"
          >
            <option value="IGMH">IGMH (Hirshfeld 独立梯度模型)</option>
            <option value="NCI">NCI (经典非共价相互作用 RDG)</option>
            <option value="IGM">IGM (经典独立梯度模型)</option>
            <option value="mIGM">mIGM (改进独立梯度模型)</option>
            <option value="IRI">IRI (相互作用区域指示函数)</option>
            <option value="DORI">DORI (密度重叠区域指示)</option>
            <option value="PROMOL_NCI">Promolecular NCI (前分子 RDG)</option>
          </select>

          <select
            value={outputMode}
            onChange={(e) => setOutputMode(e.target.value as 'scatter' | 'cube' | 'both')}
            className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="both">散点图 + 3D等值面</option>
            <option value="scatter">仅散点图</option>
            <option value="cube">仅3D等值面</option>
          </select>

          <select
            value={gridQuality}
            onChange={(e) => setGridQuality(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="Coarse">粗糙网格 (快速预览)</option>
            <option value="Medium">中等网格 (标准精度)</option>
            <option value="Fine">精细网格 (出版级)</option>
          </select>

          <div className="flex items-center gap-1.5 flex-wrap">
            <Tooltip
              content="支持任意数量片段！单框输入 1-3 自动与互补集分为 2 片段；用分号隔开（如 1-3; 4-6; 7-9）或点右侧「+ 多片段」可定义 3 个及以上片段"
              title="多片段划分 (支持 2 / 3 / N 片段)"
            >
              <input
                value={fragmentAtoms}
                onChange={(e) => {
                  const val = e.target.value;
                  setFragmentAtoms(val);
                  const parts = val.split(/[;|\n]+/).map((s) => s.trim());
                  setFragmentList(parts.length > 0 ? parts : ['']);
                }}
                placeholder="片段 (如 1-3 或 1-3;4-6;7-9)"
                className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs font-mono text-slate-200 w-44"
              />
            </Tooltip>
            <button
              onClick={() => {
                if (!multiFragOpen && fragmentList.length < 2) {
                  const f1 = fragmentList[0]?.trim() || dimerSuggestion || '';
                  syncFragmentList([f1, '']);
                }
                setMultiFragOpen((v) => !v);
              }}
              className={`px-2 py-1 rounded-lg border text-[10px] font-mono transition cursor-pointer ${
                multiFragOpen || activeFragments.length >= 2
                  ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-sky-400'
              }`}
              title="展开多片段编辑器，支持定义 2、3、4 个及更多片段"
            >
              {multiFragOpen ? '收起多片段' : '+ 多片段'}
            </button>
            {dimerSuggestion && !fragmentAtoms && (
              <Tooltip
                content={`检测到 ${inspection?.atoms.length} 原子，点击按 1-${Math.floor((inspection?.atoms.length || 0) / 2)} 与互补集均分双片段`}
                title="均分双片段"
              >
                <button
                  onClick={() => syncFragmentList([dimerSuggestion])}
                  className="px-2 py-1 rounded-lg bg-sky-500/15 border border-sky-400/30 text-[10px] text-sky-300 hover:bg-sky-500/25 transition cursor-pointer font-mono"
                >
                  均分双片段
                </button>
              </Tooltip>
            )}
          </div>

          <div className="flex items-center gap-1 text-xs text-slate-400">
            <span>Iso:</span>
            <input
              type="number"
              step={isIgm ? 0.001 : 0.05}
              min={0.001}
              max={2.0}
              value={isovalue}
              onChange={(e) => setIsovalue(Number(e.target.value) || (isIgm ? 0.005 : 0.5))}
              className="bg-slate-950 border border-slate-800 rounded-xl px-2 py-1 text-xs font-mono text-slate-200 w-20"
            />
          </div>

          {/* Quick Isovalue Chips */}
          <div className="hidden sm:flex items-center gap-1 text-[10px] font-mono text-slate-400">
            {isIgm ? (
              <>
                <Tooltip content="0.003 a.u. 广延包络层，展现更外围的微弱作用" title="等值面预设">
                  <button
                    onClick={() => setIsovalue(0.003)}
                    className={`px-1.5 py-0.5 rounded border transition cursor-pointer ${
                      isovalue === 0.003 ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300' : 'bg-slate-900 border-slate-800 hover:text-slate-200'
                    }`}
                  >
                    0.003
                  </button>
                </Tooltip>
                <Tooltip content="0.005 a.u. 经典黄金推荐值 (卢天老师强烈建议)" title="推荐阈值">
                  <button
                    onClick={() => setIsovalue(0.005)}
                    className={`px-1.5 py-0.5 rounded border transition cursor-pointer ${
                      isovalue === 0.005 ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300' : 'bg-slate-900 border-slate-800 hover:text-slate-200'
                    }`}
                  >
                    0.005★
                  </button>
                </Tooltip>
                <Tooltip content="0.008 a.u. 致密核心层，突出强范德华与氢键核心区域" title="等值面预设">
                  <button
                    onClick={() => setIsovalue(0.008)}
                    className={`px-1.5 py-0.5 rounded border transition cursor-pointer ${
                      isovalue === 0.008 ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300' : 'bg-slate-900 border-slate-800 hover:text-slate-200'
                    }`}
                  >
                    0.008
                  </button>
                </Tooltip>
              </>
            ) : (
              <>
                <Tooltip content="0.30 a.u. 扩展包络面">
                  <button
                    onClick={() => setIsovalue(0.3)}
                    className={`px-1.5 py-0.5 rounded border transition cursor-pointer ${
                      isovalue === 0.3 ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300' : 'bg-slate-900 border-slate-800 hover:text-slate-200'
                    }`}
                  >
                    0.3
                  </button>
                </Tooltip>
                <Tooltip content="0.50 a.u. NCI 经典标准推荐值" title="推荐阈值">
                  <button
                    onClick={() => setIsovalue(0.5)}
                    className={`px-1.5 py-0.5 rounded border transition cursor-pointer ${
                      isovalue === 0.5 ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300' : 'bg-slate-900 border-slate-800 hover:text-slate-200'
                    }`}
                  >
                    0.5★
                  </button>
                </Tooltip>
              </>
            )}
          </div>

          <button
            disabled={busy || !inspection}
            onClick={runWeak}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50 hover:brightness-110 transition shadow-lg shadow-emerald-500/20"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            <span>计算弱相互作用</span>
          </button>
        </div>

        {/* Layout Switcher & Export */}
        <div className="flex items-center gap-2">
          <div className="flex items-center bg-slate-900 border border-slate-800 rounded-xl p-0.5 text-xs">
            <Tooltip content="并排左右双栏 (3D分子视口与2D散点图各占50%宽，实时对照)" title="布局模式">
              <button
                onClick={() => setLayoutMode('side-by-side')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg transition cursor-pointer ${
                  layoutMode === 'side-by-side'
                    ? 'bg-sky-500/20 text-sky-300 font-semibold shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Columns className="w-3.5 h-3.5" />
                <span>并排分栏</span>
              </button>
            </Tooltip>

            <Tooltip content="上下垂直堆叠经典布局，纵深感更强" title="布局模式">
              <button
                onClick={() => setLayoutMode('stacked')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg transition cursor-pointer ${
                  layoutMode === 'stacked'
                    ? 'bg-sky-500/20 text-sky-300 font-semibold shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Rows className="w-3.5 h-3.5" />
                <span>上下堆叠</span>
              </button>
            </Tooltip>

            <Tooltip content="聚焦 3D 等值面全宽巨幕视口，细致观察三维相互作用区域" title="布局模式">
              <button
                onClick={() => setLayoutMode('3d-focus')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg transition cursor-pointer ${
                  layoutMode === '3d-focus'
                    ? 'bg-sky-500/20 text-sky-300 font-semibold shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>聚焦 3D</span>
              </button>
            </Tooltip>

            <Tooltip content="聚焦 2D 散点图全宽精细剖析 sign(λ₂)ρ 峰形与特征区" title="布局模式">
              <button
                onClick={() => setLayoutMode('scatter-focus')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg transition cursor-pointer ${
                  layoutMode === 'scatter-focus'
                    ? 'bg-sky-500/20 text-sky-300 font-semibold shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Activity className="w-3.5 h-3.5" />
                <span>聚焦散点</span>
              </button>
            </Tooltip>
          </div>

          <ExportToolbar
            title={`${inspection?.file_name || 'mol'}_${method}`}
            rows={points}
            rawText={stdout}
          />
        </div>

        {isIgm && (multiFragOpen || activeFragments.length >= 2) && (
          <div className="w-full pt-2.5 mt-1 border-t border-slate-800/80 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-emerald-300">多片段划分编辑器 (IGM / IGMH / mIGM)</span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-sky-300">
                  当前：{fragmentSummary}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[10px] font-mono">
                <button
                  onClick={() => syncFragmentList([...fragmentList, ''])}
                  className="px-2 py-1 rounded-lg bg-emerald-500/15 border border-emerald-400/35 text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
                >
                  + 添加片段
                </button>
                <button
                  onClick={() => {
                    const base = fragmentList.length >= 2 ? [...fragmentList] : [fragmentList[0] || '', ''];
                    base[base.length - 1] = 'c';
                    syncFragmentList(base);
                  }}
                  className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-300 hover:border-sky-400 cursor-pointer"
                  title="将最后一个片段设为其余原子互补集 c"
                >
                  末尾设为互补集 (c)
                </button>
                <button
                  onClick={() => {
                    const count = Math.max(2, activeFragments.length === 1 ? 2 : fragmentList.length);
                    setFragStyles((prev) =>
                      Array.from({ length: count }, (_, i) => ({
                        color: prev[i]?.color || DEFAULT_FRAG_COLORS[i % DEFAULT_FRAG_COLORS.length],
                        tint: true,
                        opacity: prev[i]?.opacity ?? 1.0,
                      }))
                    );
                  }}
                  className="px-2 py-1 rounded-lg bg-sky-500/15 border border-sky-400/35 text-sky-200 hover:bg-sky-500/25 cursor-pointer"
                  title="为所有片段一键启用区分染色"
                >
                  区分染色
                </button>
                <button
                  onClick={() =>
                    setFragStyles((prev) => prev.map((s) => ({ ...s, tint: false, opacity: 1.0 })))
                  }
                  className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-300 hover:border-slate-500 cursor-pointer"
                  title="恢复所有片段 CPK 元素原色与 100% 不透明度"
                >
                  还原原色
                </button>
                <button
                  onClick={() => syncFragmentList([''])}
                  className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-400 hover:text-rose-300 cursor-pointer"
                >
                  清空
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {fragmentList.map((fragVal, idx) => {
                const st = fragStyles[idx] || {
                  color: DEFAULT_FRAG_COLORS[idx % DEFAULT_FRAG_COLORS.length],
                  tint: false,
                  opacity: 1.0,
                };
                const updateStyle = (patch: Partial<typeof st>) =>
                  setFragStyles((prev) => {
                    const copy = [...prev];
                    while (copy.length <= idx) {
                      copy.push({
                        color: DEFAULT_FRAG_COLORS[copy.length % DEFAULT_FRAG_COLORS.length],
                        tint: false,
                        opacity: 1.0,
                      });
                    }
                    copy[idx] = { ...copy[idx], ...patch };
                    return copy;
                  });
                return (
                  <div key={idx} className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1">
                    <span className="text-[10px] text-slate-400 font-mono">片段{idx + 1}</span>
                    <input
                      value={fragVal}
                      onChange={(e) => {
                        const next = [...fragmentList];
                        next[idx] = e.target.value;
                        syncFragmentList(next);
                      }}
                      placeholder={idx === fragmentList.length - 1 ? '如 7-9 或 c' : `如 ${idx * 3 + 1}-${idx * 3 + 3}`}
                      className="bg-transparent text-xs font-mono text-slate-100 w-20 focus:outline-none"
                    />
                    <input
                      type="color"
                      value={st.color}
                      onChange={(e) => updateStyle({ color: e.target.value, tint: true })}
                      className="w-4 h-4 rounded border border-slate-700 bg-transparent cursor-pointer p-0"
                      title={`片段${idx + 1} 自定义颜色`}
                    />
                    <button
                      type="button"
                      onClick={() => updateStyle({ tint: !st.tint })}
                      className={`text-[10px] px-1.5 py-0.5 rounded border cursor-pointer transition ${
                        st.tint
                          ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                          : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                      title={st.tint ? '当前使用自定义片段颜色（点击还原 CPK 元素色）' : '当前使用 CPK 元素色（点击启用片段染色）'}
                    >
                      {st.tint ? '染' : '原'}
                    </button>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      step={5}
                      value={Math.round(st.opacity * 100)}
                      onChange={(e) => updateStyle({ opacity: Number(e.target.value) / 100 })}
                      className="w-14 accent-sky-400 cursor-pointer"
                      title={`片段${idx + 1} 不透明度: ${Math.round(st.opacity * 100)}%`}
                    />
                    <span className="text-[10px] font-mono text-slate-400 w-7 text-right">
                      {Math.round(st.opacity * 100)}%
                    </span>
                    {fragmentList.length > 1 && (
                      <button
                        onClick={() => {
                          const next = fragmentList.filter((_, j) => j !== idx);
                          syncFragmentList(next.length > 0 ? next : ['']);
                        }}
                        className="text-slate-500 hover:text-rose-400 text-xs px-1 cursor-pointer"
                        title="删除该片段"
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
              {activeFragments.length === 1 && (
                (() => {
                  const st = fragStyles[1] || { color: DEFAULT_FRAG_COLORS[1], tint: false, opacity: 1.0 };
                  const updateComp = (patch: Partial<typeof st>) =>
                    setFragStyles((prev) => {
                      const copy = [...prev];
                      if (!copy[0]) copy[0] = { color: DEFAULT_FRAG_COLORS[0], tint: false, opacity: 1.0 };
                      copy[1] = { ...(copy[1] || { color: DEFAULT_FRAG_COLORS[1], tint: false, opacity: 1.0 }), ...patch };
                      return copy;
                    });
                  return (
                    <div className="flex items-center gap-1.5 bg-slate-950/70 border border-dashed border-slate-700 rounded-xl px-2.5 py-1">
                      <span className="text-[10px] text-slate-400 font-mono">互补集 c</span>
                      <input
                        type="color"
                        value={st.color}
                        onChange={(e) => updateComp({ color: e.target.value, tint: true })}
                        className="w-4 h-4 rounded border border-slate-700 bg-transparent cursor-pointer p-0"
                        title="互补集 c 自定义颜色"
                      />
                      <button
                        type="button"
                        onClick={() => updateComp({ tint: !st.tint })}
                        className={`text-[10px] px-1.5 py-0.5 rounded border cursor-pointer transition ${
                          st.tint
                            ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                            : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {st.tint ? '染' : '原'}
                      </button>
                      <input
                        type="range"
                        min={10}
                        max={100}
                        step={5}
                        value={Math.round(st.opacity * 100)}
                        onChange={(e) => updateComp({ opacity: Number(e.target.value) / 100 })}
                        className="w-14 accent-rose-400 cursor-pointer"
                        title={`互补集 c 不透明度: ${Math.round(st.opacity * 100)}%`}
                      />
                      <span className="text-[10px] font-mono text-slate-400 w-7 text-right">
                        {Math.round(st.opacity * 100)}%
                      </span>
                    </div>
                  );
                })()
              )}
            </div>
            <p className="text-[10px] text-slate-400">
              提示：支持定义 2、3、4 个及更多片段（如 <code className="text-sky-300">1-3; 4-6; 7-9</code> 或 <code className="text-sky-300">1-3; 4-6; c</code>，其中 <code className="text-sky-300">c</code> 表示其余原子互补集）；只填 1 个范围（如 <code className="text-sky-300">1-3</code>）时默认与互补集 <code className="text-sky-300">c</code> 组成双片段。
            </p>
          </div>
        )}
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-center justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="text-rose-400 hover:text-rose-200 underline">
            关闭
          </button>
        </div>
      )}

      {/* Smart Fragment Reminder for IGM / IGMH / mIGM */}
      {isIgm && severedBonds.length > 0 && (
        <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-400/45 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              <b>片段划分警告：</b>当前片段（<span className="font-mono text-amber-200">{fragmentAtoms}</span>）切断了{' '}
              <b>{severedBonds.length}</b> 条共价键（<span className="font-mono">{severedBonds.slice(0, 6).join(', ')}{severedBonds.length > 6 ? ' …' : ''}</span>），会导致 Multiwfn 把分子内共价键画成巨大红蓝等值面贴在原子上！
            </span>
          </div>
          {detectedFragments.length >= 2 && (
            <button
              type="button"
              onClick={() => syncFragmentList(detectedFragments)}
              className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold text-[11px] hover:bg-amber-400 cursor-pointer shrink-0"
            >
              自动按连通分子修正（{detectedFragments.join(' / ')}）
            </button>
          )}
        </div>
      )}
      {isIgm && activeFragments.length === 0 && (detectedFragments.length >= 2 || (isosurface && isosurface.positive.triangle_count === 0)) && (
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-400/45 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-bold text-amber-100">
                {detectedFragments.length >= 2
                  ? `检测到当前体系包含 ${detectedFragments.length} 个独立分子片段，但尚未划分片段！`
                  : '当前未划分片段，分子间 δg_inter 等值面将为 0 三角面'}
              </div>
              <div className="text-[11px] text-amber-200/85">
                {method} 计算分子间弱相互作用（<code>δg_inter</code>）必须指定至少 1 个片段（如 <code>{dimerSuggestion || '1-108'}</code>，其余原子自动作为互补集 <code>c</code>）；未分片段时 Multiwfn 仅输出分子内 <code>δg_intra</code>，左侧 3D 分子间等值面会显示为空。
              </div>
            </div>
          </div>
          {dimerSuggestion && (
            <button
              type="button"
              onClick={() => {
                if (detectedFragments.length >= 2) {
                  syncFragmentList(detectedFragments.slice(0, -1).concat(['c']));
                  setMultiFragOpen(true);
                } else {
                  syncFragmentList([dimerSuggestion]);
                }
              }}
              className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-[11px] cursor-pointer transition"
            >
              一键自动填入片段 ({detectedFragments.length >= 2 ? `${detectedFragments.length} 片段` : dimerSuggestion})
            </button>
          )}
        </div>
      )}

      {/* Main Analysis Visual Area according to LayoutMode */}
      {layoutMode === 'side-by-side' && (
        <ResizableSplitPane
          storageKey="weak_interaction"
          defaultSplit={52}
          left={
            <div className="space-y-4">
              {outputMode !== 'scatter' && (
                <Molecule3DCanvas
                  atoms={inspection?.atoms || []}
                  bonds={inspection?.bonds || []}
                  fragmentStyles={computedFragmentStyles}
                  isosurface={isosurface}
                  isoOpacity={isoOpacity}
                  onIsoOpacityChange={setIsoOpacity}
                  onSelectFragmentAtoms={setFragmentAtoms}
                  customColorScale={bgrColorScale}
                  onColorScaleChange={handleWeakColorScaleChange}
                  title={`3D ${method} 相互作用等值面 (BGR [${bgrColorScale.min.toFixed(2)}, ${bgrColorScale.max >= 0 ? '+' : ''}${bgrColorScale.max.toFixed(2)}])`}
                  defaultHeight={580}
                  resizable={true}
                />
              )}
            </div>
          }
          right={
            <div className="space-y-4">
              {outputMode !== 'cube' &&
                (points.length > 0 ? (
                  <NciScatterChart
                    points={points}
                    method={method}
                    packedXyB64={packedXyB64}
                    rawCount={rawScatterCount}
                    isIntra={isIntraScatter}
                    taskId={lastTaskId}
                    colorScale={bgrColorScale}
                  />
                ) : (
                  <div className="min-h-[240px] h-[340px] resize-y overflow-auto flex flex-col items-center justify-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-2xl p-6 bg-slate-950/40">
                    <Sparkles className="w-8 h-8 text-slate-600 mb-2" />
                    <p className="font-medium text-slate-300">未生成相互作用散点数据</p>
                    <p className="text-[11px] mt-1 text-slate-500">
                      点击上方「计算弱相互作用」即可即时生成 {isIgm ? 'δg_inter vs sign(λ₂)ρ' : 'RDG vs sign(λ₂)ρ'} 散点图
                    </p>
                  </div>
                ))}

              {/* Scientifically Rigorous Qualitative / Semi-Quantitative Reference (Synced to Active Colorbar) */}
              <div className="glass-panel rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                    sign(λ₂)ρ (a.u.) 可视化色标参考（定性/半定量）
                  </h3>
                  <span className="text-[10px] font-mono text-slate-400">
                    当前色标 [{bgrColorScale.min.toFixed(3)}, {bgrColorScale.max >= 0 ? `+${bgrColorScale.max.toFixed(3)}` : bgrColorScale.max.toFixed(3)}] a.u. · {points.length} 散点 · {isosurface ? (isosurface.positive.triangle_count + (isosurface.negative?.triangle_count || 0)) : 0} 三角面
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                  <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/30 text-blue-200 space-y-0.5">
                    <div className="flex items-center gap-1.5 font-bold">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/30" style={{ backgroundColor: bgrColorScale.low }} />
                      <span className="font-mono">sign(λ₂)ρ → {bgrColorScale.min.toFixed(3)} a.u.</span>
                    </div>
                    <div className="text-[10px] text-blue-200/80 leading-relaxed">
                      负值端（吸引倾向）：氢键、卤键、配位吸引等较强非共价作用
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 space-y-0.5">
                    <div className="flex items-center gap-1.5 font-bold">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/30" style={{ backgroundColor: bgrColorScale.mid }} />
                      <span className="font-mono">sign(λ₂)ρ ≈ {((bgrColorScale.min + bgrColorScale.max) * 0.5).toFixed(3)} a.u.</span>
                    </div>
                    <div className="text-[10px] text-emerald-200/80 leading-relaxed">
                      零值附近（弱作用）：范德华接触、π-π 堆积等低密度区域
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 space-y-0.5">
                    <div className="flex items-center gap-1.5 font-bold">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/30" style={{ backgroundColor: bgrColorScale.high }} />
                      <span className="font-mono">sign(λ₂)ρ → +{bgrColorScale.max.toFixed(3)} a.u.</span>
                    </div>
                    <div className="text-[10px] text-rose-200/80 leading-relaxed">
                      正值端（排斥/环拓扑）：空间位阻或芳环/稠环中心 (RCP)，非必为位阻冲突
                    </div>
                  </div>
                </div>
                <p className="text-[10.5px] text-slate-400 leading-relaxed">
                  注：颜色映射仅作定性/半定量可视化参考，色标范围可在 3D 右上角「调色」与散点图「XY 轴」中按体系自由调整（如 ±0.05、±0.03、±0.02 a.u.）；定量强度与构型稳定性请结合结合能 ΔE (BSSE)、能量分解 (sobEDA/SAPT) 或 AIM 临界点参数。
                </p>
              </div>

              <ExpandableConsole
                title="Multiwfn 弱相互作用引擎输出流"
                content={stdout}
                placeholder="Multiwfn 弱相互作用引擎输出将显示在此处..."
                initialHeight={180}
              />
            </div>
          }
        />
      )}

      {layoutMode === 'stacked' && (
        <div className="space-y-4">
          {outputMode !== 'scatter' && (
            <Molecule3DCanvas
              atoms={inspection?.atoms || []}
              bonds={inspection?.bonds || []}
              isosurface={isosurface}
              isoOpacity={isoOpacity}
              onIsoOpacityChange={setIsoOpacity}
              onSelectFragmentAtoms={setFragmentAtoms}
              customColorScale={bgrColorScale}
              onColorScaleChange={handleWeakColorScaleChange}
              title={`3D ${method} 相互作用等值面 (VMD BGR 色彩映射)`}
              defaultHeight={520}
              resizable={true}
            />
          )}

          {outputMode !== 'cube' &&
            (points.length > 0 ? (
              <NciScatterChart
                points={points}
                method={method}
                packedXyB64={packedXyB64}
                rawCount={rawScatterCount}
                isIntra={isIntraScatter}
                taskId={lastTaskId}
                colorScale={bgrColorScale}
              />
            ) : (
              <div className="h-[280px] flex items-center justify-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-2xl">
                点击上方「计算弱相互作用」生成交互式散点图
              </div>
            ))}

          <ExpandableConsole
            title="物理判据与原始计算输出"
            content={stdout}
            placeholder="Multiwfn 弱相互作用引擎输出将显示在此处..."
            initialHeight={180}
          />
        </div>
      )}

      {layoutMode === '3d-focus' && (
        <div className="space-y-4">
          {outputMode !== 'scatter' && (
            <Molecule3DCanvas
              atoms={inspection?.atoms || []}
              bonds={inspection?.bonds || []}
              isosurface={isosurface}
              isoOpacity={isoOpacity}
              onIsoOpacityChange={setIsoOpacity}
              onSelectFragmentAtoms={setFragmentAtoms}
              customColorScale={bgrColorScale}
              onColorScaleChange={handleWeakColorScaleChange}
              title={`3D ${method} 相互作用等值面 (沉浸巨幕)`}
              defaultHeight={680}
              resizable={true}
            />
          )}
          {outputMode !== 'cube' && points.length > 0 && (
            <NciScatterChart
              points={points}
              method={method}
              packedXyB64={packedXyB64}
              rawCount={rawScatterCount}
              isIntra={isIntraScatter}
              taskId={lastTaskId}
            />
          )}
        </div>
      )}

      {layoutMode === 'scatter-focus' && (
        <div className="space-y-4">
          {outputMode !== 'cube' &&
            (points.length > 0 ? (
              <NciScatterChart
                points={points}
                method={method}
                packedXyB64={packedXyB64}
                rawCount={rawScatterCount}
                isIntra={isIntraScatter}
                taskId={lastTaskId}
                colorScale={bgrColorScale}
              />
            ) : (
              <div className="min-h-[240px] h-[360px] resize-y overflow-auto flex items-center justify-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-2xl">
                点击上方「计算弱相互作用」生成精细散点图
              </div>
            ))}
          {outputMode !== 'scatter' && (
            <Molecule3DCanvas
              atoms={inspection?.atoms || []}
              bonds={inspection?.bonds || []}
              isosurface={isosurface}
              isoOpacity={isoOpacity}
              onIsoOpacityChange={setIsoOpacity}
              onSelectFragmentAtoms={setFragmentAtoms}
              title={`3D ${method} 相互作用等值面`}
              defaultHeight={420}
              resizable={true}
            />
          )}
        </div>
      )}
    </div>
  );
};

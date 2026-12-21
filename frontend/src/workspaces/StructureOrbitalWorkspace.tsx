import { useIsosurfaceRequest } from '../hooks/useIsosurfaceRequest';
import React, { useEffect, useMemo, useState } from 'react';
import { Boxes, Check, Copy, Download, Loader2, Palette, Sparkles } from 'lucide-react';
import { api } from '../api/client';
import type { DualIsosurfaceResult, MoleculeInspection } from '../types/quantum';
import { Molecule3DCanvas } from '../components/Molecule3DCanvas';
import { ExportToolbar } from '../components/ExportToolbar';
import { ResizableSplitPane } from '../components/ResizableSplitPane';
import { CapabilityNotice } from '../components/CapabilityNotice';
import { ResizablePanel } from '../components/ResizablePanel';
import { ColorSwatchButton } from '../components/ColorPickerDialog';

const ORBITAL_COLOR_PRESETS: Array<{ id: string; label: string; pos: string; neg: string }> = [
  { id: 'blue-red', label: '经典蓝/红', pos: '#0ea5e9', neg: '#f43f5e' },
  { id: 'cyan-violet', label: '期刊青/紫', pos: '#06b6d4', neg: '#8b5cf6' },
  { id: 'gaussview', label: 'GaussView 绿/红', pos: '#16a34a', neg: '#dc2626' },
  { id: 'green-purple', label: '绿/紫 (Chem. Mater.)', pos: '#10b981', neg: '#9333ea' },
  { id: 'okabe', label: '蓝/金 (Nature 色盲友好)', pos: '#0072B2', neg: '#E69F00' },
  { id: 'teal-orange', label: '青/橙 (Adv. Mater.)', pos: '#0d9488', neg: '#f97316' },
];

interface Props {
  inspection: MoleculeInspection | null;
}

export const StructureOrbitalWorkspace: React.FC<Props> = ({ inspection }) => {
  const [orbitalIdx, setOrbitalIdx] = useState<number>(1);
  const [gridQuality, setGridQuality] = useState<string>('Coarse');
  const [isovalue, setIsovalue] = useState<number>(0.03);
  const [isoOpacity, setIsoOpacity] = useState<number>(0.68);
  const [isoPosColor, setIsoPosColor] = useState<string>('#0ea5e9');
  const [isoNegColor, setIsoNegColor] = useState<string>('#f43f5e');
  const [copiedXyz, setCopiedXyz] = useState(false);
  const [cubeId, setCubeId] = useState<string | null>(null);
  const [isosurface, setIsosurface] = useState<DualIsosurfaceResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [scRepeats, setScRepeats] = useState<[number, number, number]>([1, 1, 1]);
  const [scBusy, setScBusy] = useState(false);
  const [supercellData, setSupercellData] = useState<{
    atoms: NonNullable<MoleculeInspection['atoms']>;
    bonds: NonNullable<MoleculeInspection['bonds']>;
    unit_cell: NonNullable<NonNullable<MoleculeInspection['summary']>['unit_cell']>;
    repeats: [number, number, number];
    formula: string;
  } | null>(null);

  useEffect(() => {
    if (inspection?.summary?.homo_index) {
      setOrbitalIdx(inspection.summary.homo_index);
    } else {
      setOrbitalIdx(1);
    }
    setCubeId(null);
    setIsosurface(null);
    setError(null);
    setSupercellData(null);
    setScRepeats([1, 1, 1]);
  }, [inspection?.file_path]);

  const applySupercell = async (na: number, nb: number, nc: number) => {
    const cell = inspection?.summary?.unit_cell;
    if (!inspection || !cell) return;
    setScRepeats([na, nb, nc]);
    if (na === 1 && nb === 1 && nc === 1) {
      setSupercellData(null);
      return;
    }
    setScBusy(true);
    setError(null);
    try {
      const res = await api.buildSupercell({
        atoms: inspection.atoms,
        unit_cell: cell,
        na,
        nb,
        nc,
      });
      setSupercellData(res);
    } catch (e: any) {
      setError(e.message || '构建超胞失败');
    } finally {
      setScBusy(false);
    }
  };

  const isoRequest = useIsosurfaceRequest(cubeId, setIsosurface, setError);

  const runOrbitalCube = async (targetOrb?: number) => {
    if (!inspection) return;
    isoRequest.cancel();
    const orb = targetOrb ?? orbitalIdx;
    setOrbitalIdx(orb);
    setBusy(true);
    setError(null);
    try {
      const res = await api.computeOrbitalCube(
        inspection.file_path,
        orb,
        gridQuality,
        isovalue
      );
      setCubeId(res.cube_id);
      setIsosurface(res.isosurface);
      setDurationMs(res.duration_ms);
    } catch (e: any) {
      setError(e.message || '计算轨道等值面失败');
    } finally {
      setBusy(false);
    }
  };

  const handleIsoChange = (newIso: number) => {
    setIsovalue(newIso);
    isoRequest.request(newIso);
  };

  const buildXyzText = () => {
    const atoms = inspection?.atoms || [];
    const lines = [
      String(atoms.length),
      `${inspection?.file_name || 'molecule'} exported by WaveCraft (Angstrom)`,
      ...atoms.map(
        (a) =>
          `${a.symbol.padEnd(4, ' ')} ${a.x.toFixed(6).padStart(13, ' ')} ${a.y.toFixed(6).padStart(13, ' ')} ${a.z.toFixed(6).padStart(13, ' ')}`
      ),
    ];
    return lines.join('\n') + '\n';
  };

  const handleDownloadXyz = () => {
    if (!inspection?.atoms?.length) return;
    const blob = new Blob([buildXyzText()], { type: 'chemical/x-xyz;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const base = (inspection.file_name || 'molecule').replace(/\.[^.]+$/, '');
    a.download = `${base}_coords.xyz`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyXyz = async () => {
    if (!inspection?.atoms?.length) return;
    const body = inspection.atoms
      .map(
        (a) =>
          `${a.symbol.padEnd(4, ' ')} ${a.x.toFixed(6).padStart(13, ' ')} ${a.y.toFixed(6).padStart(13, ' ')} ${a.z.toFixed(6).padStart(13, ' ')}`
      )
      .join('\n');
    try {
      await navigator.clipboard.writeText(body);
      setCopiedXyz(true);
      setTimeout(() => setCopiedXyz(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const homo = inspection?.summary?.homo_index;
  const lumo = inspection?.summary?.lumo_index;
  const selectedOrbInfo = inspection?.orbitals.find((o) => o.index === orbitalIdx);

  const [geomTab, setGeomTab] = useState<'lengths' | 'angles' | 'dihedrals'>('lengths');
  const [highlightedAtoms, setHighlightedAtoms] = useState<number[]>([]);
  const [highlightLabel, setHighlightLabel] = useState<string>('');

  const geometryTables = useMemo(() => {
    const atoms = inspection?.atoms || [];
    const covBonds = inspection?.bonds || [];
    const atomById = new Map(atoms.map((a) => [a.index, a]));
    const adj = new Map<number, number[]>();
    for (const b of covBonds) {
      if (!adj.has(b.atom1)) adj.set(b.atom1, []);
      if (!adj.has(b.atom2)) adj.set(b.atom2, []);
      adj.get(b.atom1)!.push(b.atom2);
      adj.get(b.atom2)!.push(b.atom1);
    }

    const lengths = covBonds.map((b) => ({
      atoms: [b.atom1, b.atom2] as [number, number],
      label: `${b.symbol1}${b.atom1}—${b.symbol2}${b.atom2}`,
      length: b.length,
      order: b.order,
    }));

    const angles: { atoms: [number, number, number]; label: string; angle: number }[] = [];
    for (const [centerIdx, nbrs] of adj.entries()) {
      const c = atomById.get(centerIdx);
      if (!c) continue;
      for (let i = 0; i < nbrs.length; i++) {
        for (let j = i + 1; j < nbrs.length; j++) {
          const a = atomById.get(nbrs[i]);
          const b = atomById.get(nbrs[j]);
          if (!a || !b) continue;
          const v1x = a.x - c.x, v1y = a.y - c.y, v1z = a.z - c.z;
          const v2x = b.x - c.x, v2y = b.y - c.y, v2z = b.z - c.z;
          const n1 = Math.hypot(v1x, v1y, v1z);
          const n2 = Math.hypot(v2x, v2y, v2z);
          if (n1 < 1e-6 || n2 < 1e-6) continue;
          const cosT = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y + v1z * v2z) / (n1 * n2)));
          angles.push({
            atoms: [a.index, c.index, b.index],
            label: `${a.symbol}${a.index}–${c.symbol}${c.index}–${b.symbol}${b.index}`,
            angle: (Math.acos(cosT) * 180) / Math.PI,
          });
          if (angles.length >= 600) break;
        }
        if (angles.length >= 600) break;
      }
      if (angles.length >= 600) break;
    }

    const dihedrals: { atoms: [number, number, number, number]; label: string; dihedral: number }[] = [];
    for (const bond of covBonds) {
      const b = atomById.get(bond.atom1);
      const c = atomById.get(bond.atom2);
      if (!b || !c) continue;
      const bNbrs = (adj.get(b.index) || []).filter((x) => x !== c.index);
      const cNbrs = (adj.get(c.index) || []).filter((x) => x !== b.index);
      for (const aIdx of bNbrs) {
        const a = atomById.get(aIdx);
        if (!a) continue;
        for (const dIdx of cNbrs) {
          if (dIdx === aIdx) continue;
          const d = atomById.get(dIdx);
          if (!d) continue;
          const b1x = b.x - a.x, b1y = b.y - a.y, b1z = b.z - a.z;
          const b2x = c.x - b.x, b2y = c.y - b.y, b2z = c.z - b.z;
          const b3x = d.x - c.x, b3y = d.y - c.y, b3z = d.z - c.z;
          const b2n = Math.hypot(b2x, b2y, b2z);
          if (b2n < 1e-6) continue;
          const u2x = b2x / b2n, u2y = b2y / b2n, u2z = b2z / b2n;
          const n1x = b1y * u2z - b1z * u2y;
          const n1y = b1z * u2x - b1x * u2z;
          const n1z = b1x * u2y - b1y * u2x;
          const n2x = u2y * b3z - u2z * b3y;
          const n2y = u2z * b3x - u2x * b3z;
          const n2z = u2x * b3y - u2y * b3x;
          const m1x = n1y * n2z - n1z * n2y;
          const m1y = n1z * n2x - n1x * n2z;
          const m1z = n1x * n2y - n1y * n2x;
          const deg = (Math.atan2(m1x * u2x + m1y * u2y + m1z * u2z, n1x * n2x + n1y * n2y + n1z * n2z) * 180) / Math.PI;
          dihedrals.push({
            atoms: [a.index, b.index, c.index, d.index],
            label: `${a.symbol}${a.index}–${b.symbol}${b.index}–${c.symbol}${c.index}–${d.symbol}${d.index}`,
            dihedral: deg,
          });
          if (dihedrals.length >= 600) break;
        }
        if (dihedrals.length >= 600) break;
      }
      if (dihedrals.length >= 600) break;
    }
    return { lengths, angles, dihedrals };
  }, [inspection]);

  return (
    <ResizableSplitPane
      storageKey="structure_orbital"
      defaultSplit={62}
      left={
        <div className="space-y-4">
          <CapabilityNotice
            inspection={inspection}
            needs={['orbital_surface']}
            title="当前文件仅支持三维结构与几何测量；HOMO/LUMO 轨道等值面不可用"
          />
          {inspection?.summary?.unit_cell && (
            <div className="glass-panel rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-mono text-[11px] text-cyan-200">
                <span className="font-semibold text-cyan-300">晶胞超胞 (PBC)</span>
                <span>
                  a={(supercellData?.unit_cell.a ?? inspection.summary.unit_cell.a).toFixed(2)} Å ·
                  b={(supercellData?.unit_cell.b ?? inspection.summary.unit_cell.b).toFixed(2)} Å ·
                  c={(supercellData?.unit_cell.c ?? inspection.summary.unit_cell.c).toFixed(2)} Å
                </span>
                {supercellData && (
                  <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/40 text-cyan-200">
                    {supercellData.repeats.join('×')} · {supercellData.atoms.length} 原子
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {(['a', 'b', 'c'] as const).map((axis, idx) => (
                  <label key={axis} className="flex items-center gap-1 text-[11px] text-slate-300 font-mono">
                    {axis}
                    <select
                      value={scRepeats[idx]}
                      onChange={(e) => {
                        const next: [number, number, number] = [...scRepeats] as [number, number, number];
                        next[idx] = Number(e.target.value);
                        setScRepeats(next);
                      }}
                      className="bg-slate-900 border border-slate-700 rounded px-1 py-0.5 text-slate-100 text-[11px]"
                    >
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>{n}</option>
                      ))}
                    </select>
                  </label>
                ))}
                <button
                  type="button"
                  disabled={scBusy}
                  onClick={() => applySupercell(scRepeats[0], scRepeats[1], scRepeats[2])}
                  className="px-2.5 py-1 rounded-lg bg-cyan-500/20 border border-cyan-400/40 text-cyan-200 hover:bg-cyan-500/30 font-semibold text-[11px] cursor-pointer disabled:opacity-50"
                >
                  {scBusy ? '生成中…' : '应用超胞'}
                </button>
                {supercellData && (
                  <button
                    type="button"
                    onClick={() => applySupercell(1, 1, 1)}
                    className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-300 hover:text-white text-[11px] cursor-pointer"
                  >
                    还原单胞
                  </button>
                )}
              </div>
            </div>
          )}
          <Molecule3DCanvas
            atoms={supercellData?.atoms || inspection?.atoms || []}
            bonds={supercellData?.bonds || inspection?.bonds || []}
            unitCell={supercellData?.unit_cell || inspection?.summary?.unit_cell}
            isosurface={isosurface}
            isoOpacity={isoOpacity}
            isoPosColor={isoPosColor}
            isoNegColor={isoNegColor}
            onIsoOpacityChange={setIsoOpacity}
            highlightedAtoms={highlightedAtoms}
            highlightLabel={highlightLabel}
            title={
              isosurface
                ? `3D 分子轨道 #${orbitalIdx} 等值面 (±${isovalue.toFixed(3)} a.u.)`
                : '3D 分子结构交互测量视口'
            }
            heightClass="h-[540px]"
          />

          {/* Synchronized Geometry Parameters Panel (Freely Resizable Vertically + Click-to-Highlight in 3D) */}
          <ResizablePanel
            storageKey="structure_geom_table"
            defaultHeight={260}
            minHeight={160}
            header={
              <div className="flex items-center justify-between gap-2 w-full flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(
                    [
                      ['lengths', `键长 (${geometryTables.lengths.length})`],
                      ['angles', `键角 (${geometryTables.angles.length})`],
                      ['dihedrals', `二面角 (${geometryTables.dihedrals.length})`],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setGeomTab(k)}
                      className={`px-2 py-0.5 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                        geomTab === k
                          ? 'bg-sky-500/20 border border-sky-400/50 text-sky-200'
                          : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                  {highlightedAtoms.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setHighlightedAtoms([]);
                        setHighlightLabel('');
                      }}
                      className="px-2 py-0.5 rounded-lg text-[10px] bg-amber-500/15 border border-amber-400/40 text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                    >
                      清除 3D 高亮
                    </button>
                  )}
                </div>
                <ExportToolbar
                  title={`${inspection?.file_name || 'molecule'}_${geomTab}`}
                  rows={
                    geomTab === 'lengths'
                      ? geometryTables.lengths.map((r) => ({
                          化学键: r.label,
                          键长_Angstrom: Number(r.length.toFixed(4)),
                          推测键级: r.order,
                        }))
                      : geomTab === 'angles'
                        ? geometryTables.angles.map((r) => ({
                            键角三原子: r.label,
                            角度_deg: Number(r.angle.toFixed(2)),
                          }))
                        : geometryTables.dihedrals.map((r) => ({
                            二面角四原子: r.label,
                            二面角_deg: Number(r.dihedral.toFixed(2)),
                          }))
                  }
                />
              </div>
            }
            bodyClassName="p-3"
          >
            {geomTab === 'lengths' && (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2">
                {geometryTables.lengths.map((r, i) => {
                  const active =
                    highlightedAtoms.length === 2 &&
                    highlightedAtoms[0] === r.atoms[0] &&
                    highlightedAtoms[1] === r.atoms[1];
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        setHighlightedAtoms(r.atoms);
                        setHighlightLabel(`键长 ${r.label} = ${r.length.toFixed(4)} Å`);
                      }}
                      className={`px-2.5 py-2 rounded-xl border text-xs flex items-center justify-between cursor-pointer transition ${
                        active
                          ? 'bg-amber-500/20 border-amber-400 text-amber-100 ring-1 ring-amber-400/50'
                          : 'bg-slate-900/70 border-slate-800 hover:border-sky-400/50 text-slate-300'
                      }`}
                    >
                      <span className="font-mono truncate">{r.label}</span>
                      <span className="text-sky-300 font-mono font-semibold shrink-0 ml-1">
                        {r.length.toFixed(3)} Å
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {geomTab === 'angles' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {geometryTables.angles.map((r, i) => {
                  const active =
                    highlightedAtoms.length === 3 &&
                    highlightedAtoms[0] === r.atoms[0] &&
                    highlightedAtoms[1] === r.atoms[1] &&
                    highlightedAtoms[2] === r.atoms[2];
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        setHighlightedAtoms(r.atoms);
                        setHighlightLabel(`键角 ∠(${r.label}) = ${r.angle.toFixed(2)}°`);
                      }}
                      className={`px-2.5 py-2 rounded-xl border text-xs flex items-center justify-between cursor-pointer transition ${
                        active
                          ? 'bg-amber-500/20 border-amber-400 text-amber-100 ring-1 ring-amber-400/50'
                          : 'bg-slate-900/70 border-slate-800 hover:border-emerald-400/50 text-slate-300'
                      }`}
                    >
                      <span className="font-mono truncate">{r.label}</span>
                      <span className="text-emerald-300 font-mono font-semibold shrink-0 ml-1">
                        {r.angle.toFixed(2)}°
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {geomTab === 'dihedrals' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {geometryTables.dihedrals.map((r, i) => {
                  const active =
                    highlightedAtoms.length === 4 &&
                    highlightedAtoms[0] === r.atoms[0] &&
                    highlightedAtoms[1] === r.atoms[1] &&
                    highlightedAtoms[2] === r.atoms[2] &&
                    highlightedAtoms[3] === r.atoms[3];
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        setHighlightedAtoms(r.atoms);
                        setHighlightLabel(`二面角 φ(${r.label}) = ${r.dihedral.toFixed(2)}°`);
                      }}
                      className={`px-2.5 py-2 rounded-xl border text-xs flex items-center justify-between cursor-pointer transition ${
                        active
                          ? 'bg-amber-500/20 border-amber-400 text-amber-100 ring-1 ring-amber-400/50'
                          : 'bg-slate-900/70 border-slate-800 hover:border-violet-400/50 text-slate-300'
                      }`}
                    >
                      <span className="font-mono truncate">{r.label}</span>
                      <span className="text-violet-300 font-mono font-semibold shrink-0 ml-1">
                        {r.dihedral.toFixed(2)}°
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </ResizablePanel>
        </div>
      }
      right={
        <div className="space-y-4">
          <div className="glass-panel rounded-2xl p-4 space-y-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Boxes className="w-4 h-4 text-sky-400" />
                <h3 className="text-sm font-bold text-slate-100">
                  3D 分子轨道等值面引擎
                </h3>
              </div>
              {durationMs !== null && (
                <span className="text-[11px] font-mono text-emerald-400">
                  {(durationMs / 1000).toFixed(2)}s
                </span>
              )}
            </div>

            <p className="text-xs text-slate-400 leading-relaxed">
              调用 Multiwfn <code className="text-sky-300">菜单 5 → 4</code> 导出轨道三维网格，并由 Rust Marching Cubes 实时提取正负双相（蓝/红）等值面。
            </p>

            {/* Quick Frontier Orbital Buttons */}
            {homo && (
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { label: 'HOMO-1', idx: Math.max(1, homo - 1) },
                  { label: 'HOMO', idx: homo },
                  { label: 'LUMO', idx: lumo || homo + 1 },
                  { label: 'LUMO+1', idx: (lumo || homo + 1) + 1 },
                ].map((btn) => (
                  <button
                    key={btn.label}
                    disabled={busy || !inspection}
                    onClick={() => runOrbitalCube(btn.idx)}
                    className={`py-1.5 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                      orbitalIdx === btn.idx
                        ? 'bg-sky-500/25 border-sky-400 text-sky-200'
                        : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-sky-500/40'
                    }`}
                  >
                    {btn.label} (#{btn.idx})
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">轨道序号</label>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, inspection?.orbitals.length || 999)}
                  value={orbitalIdx}
                  onChange={(e) => setOrbitalIdx(Math.max(1, Number(e.target.value)))}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">网格精度</label>
                <select
                  value={gridQuality}
                  onChange={(e) => setGridQuality(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-xs text-slate-200"
                >
                  <option value="Coarse">粗糙 (极速预览)</option>
                  <option value="Medium">中等 (推荐平衡)</option>
                  <option value="Fine">精细 (发表级)</option>
                </select>
              </div>
            </div>

            {selectedOrbInfo && (
              <div className="px-3 py-2 rounded-xl bg-slate-900/80 border border-slate-800 text-xs flex items-center justify-between font-mono">
                <span className="text-slate-400">
                  MO #{selectedOrbInfo.index} {selectedOrbInfo.label || ''}
                </span>
                <span className="text-cyan-300">
                  {selectedOrbInfo.energy_ev.toFixed(3)} eV (Occ {selectedOrbInfo.occupancy})
                </span>
              </div>
            )}

            <div>
              <div className="flex justify-between items-center text-[11px] text-slate-300 mb-1">
                <span>等值面阈值 (Isovalue)</span>
                <div className="flex items-center gap-1 font-mono text-sky-300">
                  <span>±</span>
                  <input
                    type="number"
                    step={0.002}
                    min={0.0005}
                    value={isovalue}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (Number.isFinite(v) && v > 0) handleIsoChange(v);
                    }}
                    className="w-20 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] text-sky-300"
                    title="可直接输入任意正等值面阈值"
                  />
                  <span>a.u.</span>
                </div>
              </div>
              <input
                type="range"
                min={0.005}
                max={0.12}
                step={0.005}
                value={Math.min(0.12, Math.max(0.005, isovalue))}
                onChange={(e) => handleIsoChange(parseFloat(e.target.value))}
                className="w-full accent-sky-400 cursor-pointer"
              />
            </div>

            {/* Orbital Dual-Phase Color Scheme + Custom Pickers */}
            <div className="space-y-2 pt-1 border-t border-slate-800/80">
              <div className="flex items-center justify-between text-[11px] text-slate-300">
                <span className="flex items-center gap-1.5 font-semibold">
                  <Palette className="w-3.5 h-3.5 text-cyan-400" />
                  <span>轨道正负相位配色</span>
                </span>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1 text-[10px] text-slate-300 cursor-pointer">
                    <input
                      type="color"
                      value={isoPosColor}
                      onChange={(e) => setIsoPosColor(e.target.value)}
                      className="w-4 h-4 rounded bg-transparent border-0 p-0 cursor-pointer"
                      title="自选正相位 (+) 颜色"
                    />
                    <span>正相(+)</span>
                  </label>
                  <label className="inline-flex items-center gap-1 text-[10px] text-slate-300 cursor-pointer">
                    <input
                      type="color"
                      value={isoNegColor}
                      onChange={(e) => setIsoNegColor(e.target.value)}
                      className="w-4 h-4 rounded bg-transparent border-0 p-0 cursor-pointer"
                      title="自选负相位 (-) 颜色"
                    />
                    <span>负相(-)</span>
                  </label>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ORBITAL_COLOR_PRESETS.map((p) => {
                  const active =
                    isoPosColor.toLowerCase() === p.pos.toLowerCase() &&
                    isoNegColor.toLowerCase() === p.neg.toLowerCase();
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setIsoPosColor(p.pos);
                        setIsoNegColor(p.neg);
                      }}
                      className={`px-2 py-1 rounded-lg border text-[10px] flex items-center gap-1.5 transition cursor-pointer ${
                        active
                          ? 'bg-sky-500/20 border-sky-400 text-sky-100 font-semibold'
                          : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: p.pos }} />
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: p.neg }} />
                      <span className="whitespace-nowrap">{p.label}</span>
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2 mt-2 pt-2 border-t border-slate-800/70">
                <span className="text-[10px] text-slate-400 shrink-0">自定义调色板:</span>
                <ColorSwatchButton
                  value={isoPosColor}
                  onChange={setIsoPosColor}
                  title="自定义正相位 (+) 轨道颜色"
                  label="正相位 (+)"
                  className="flex-1 justify-center"
                />
                <ColorSwatchButton
                  value={isoNegColor}
                  onChange={setIsoNegColor}
                  title="自定义负相位 (−) 轨道颜色"
                  label="负相位 (−)"
                  className="flex-1 justify-center"
                />
              </div>
            </div>

            <button
              disabled={busy || !inspection}
              onClick={() => runOrbitalCube()}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              <span>{busy ? '正在生成三维轨道网格...' : '计算并渲染 3D 分子轨道'}</span>
            </button>

            {error && (
              <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                {error}
              </div>
            )}
          </div>

          {/* Atom Coordinates Table (Freely Resizable Vertically + Click Row to Highlight Atom in 3D) */}
          <ResizablePanel
            storageKey="structure_atom_coords"
            defaultHeight={380}
            minHeight={180}
            header={
              <div className="flex items-center justify-between gap-2 w-full flex-wrap">
                <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                  笛卡尔原子坐标 (Å) · {inspection?.atoms.length || 0} 原子
                </h3>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {inspection && inspection.atoms.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={handleDownloadXyz}
                        title="导出标准 .xyz 分子坐标文件（可直接导入 GaussView/VMD/ORCA/Multiwfn）"
                        className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border border-sky-400/40 font-semibold transition cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>.xyz</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleCopyXyz}
                        title="复制纯笛卡尔坐标块（可直接粘贴进 Gaussian .gjf / ORCA .inp）"
                        className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-slate-800/90 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition cursor-pointer"
                      >
                        {copiedXyz ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedXyz ? '已复制坐标' : '复制坐标'}</span>
                      </button>
                    </>
                  )}
                  <ExportToolbar
                    title={`${inspection?.file_name || 'molecule'}_xyz_coords`}
                    rows={inspection?.atoms.map((a) => ({
                      序号: a.index,
                      元素: a.symbol,
                      X_A: Number(a.x.toFixed(6)),
                      Y_A: Number(a.y.toFixed(6)),
                      Z_A: Number(a.z.toFixed(6)),
                    }))}
                  />
                </div>
              </div>
            }
          >
            <table className="w-full text-xs font-mono">
              <thead className="bg-slate-900/95 text-slate-400 sticky top-0 z-10">
                <tr>
                  <th className="py-1.5 px-2 text-left">#</th>
                  <th className="py-1.5 px-2 text-left">元素</th>
                  <th className="py-1.5 px-2 text-right">X</th>
                  <th className="py-1.5 px-2 text-right">Y</th>
                  <th className="py-1.5 px-2 text-right">Z</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {(inspection?.atoms || []).map((a) => {
                  const isSel = highlightedAtoms.length === 1 && highlightedAtoms[0] === a.index;
                  return (
                    <tr
                      key={a.index}
                      onClick={() => {
                        setHighlightedAtoms([a.index]);
                        setHighlightLabel(
                          `原子 #${a.index} ${a.symbol} (${a.x.toFixed(4)}, ${a.y.toFixed(4)}, ${a.z.toFixed(4)} Å)`
                        );
                      }}
                      className={`cursor-pointer transition ${
                        isSel ? 'bg-amber-500/20 text-amber-100' : 'hover:bg-slate-800/50'
                      }`}
                    >
                      <td className="py-1 px-2 text-slate-400">{a.index}</td>
                      <td className="py-1 px-2 font-semibold text-sky-300">{a.symbol}</td>
                      <td className="py-1 px-2 text-right">{a.x.toFixed(4)}</td>
                      <td className="py-1 px-2 text-right">{a.y.toFixed(4)}</td>
                      <td className="py-1 px-2 text-right">{a.z.toFixed(4)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ResizablePanel>
        </div>
      }
    />
  );
};

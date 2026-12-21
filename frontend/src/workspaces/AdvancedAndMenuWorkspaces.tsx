import React, { useMemo, useRef, useState, useEffect } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileCode,
  FolderOpen,
  FolderOutput,
  GitMerge,
  Hexagon,
  History,
  Loader2,
  Play,
  RotateCcw,
  Search,
  Send,
  Share2,
  SlidersHorizontal,
  Square,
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
  BatchJobRecord,
  BatchJobSnapshot,
  CdftAtomEntry,
  CriticalPoint,
  CustomMenuTemplate,
  EspSurfaceResult,
  FragmentDipoleResponse,
  FuzzyResult,
  GeneratedFileInfo,
  MenuCategory,
  MenuFunctionTemplate,
  MoleculeInspection,
  MultipoleResult,
  PlanarityResult,
  ReusedAnalysisPayload,
  TaskRecord,
  BatchWorkflowRow,
} from '../types/quantum';
import {
  DEFAULT_DIPOLE_STYLE,
  DEFAULT_PLANARITY_VISUAL,
  Molecule3DCanvas,
  type DipoleArrowStyleConfig,
  type PlanarityVisualConfig,
} from '../components/Molecule3DCanvas';
import { FloatingPlotCard } from '../components/FloatingPlotCard';
import { ExportToolbar } from '../components/ExportToolbar';
import { ExpandableConsole } from '../components/ExpandableConsole';
import { Tooltip } from '../components/Tooltip';
import { ResizableSplitPane } from '../components/ResizableSplitPane';
import { ResizablePanel } from '../components/ResizablePanel';
import { CapabilityNotice } from '../components/CapabilityNotice';

export const AdvancedToolsWorkspace: React.FC<{
  inspection: MoleculeInspection | null;
  reusedPayload?: ReusedAnalysisPayload | null;
  onReusedPayloadConsumed?: () => void;
}> = ({ inspection, reusedPayload, onReusedPayloadConsumed }) => {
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
  const [fragExpr, setFragExpr] = useState('');
  const [fragPartition, setFragPartition] = useState<'becke' | 'hirshfeld'>('becke');
  const [fragOriginMode, setFragOriginMode] = useState<'centroid' | 'origin'>('centroid');
  const [fragDipoleRes, setFragDipoleRes] = useState<FragmentDipoleResponse | null>(null);
  const [planarityRes, setPlanarityRes] = useState<PlanarityResult | null>(null);
  const [heavyOnly, setHeavyOnly] = useState(true);
  const [espRes, setEspRes] = useState<EspSurfaceResult | null>(null);
  const [espSpacing, setEspSpacing] = useState(0.25);
  const [show3dDipole, setShow3dDipole] = useState(true);
  const [show3dPlanarity, setShow3dPlanarity] = useState(false);
  const [dipoleStyleOpen, setDipoleStyleOpen] = useState(false);
  const [planarityStyleOpen, setPlanarityStyleOpen] = useState(false);
  const [dipoleStyle, setDipoleStyle] = useState<DipoleArrowStyleConfig>(DEFAULT_DIPOLE_STYLE);
  const [fragDipoleOverrides, setFragDipoleOverrides] = useState<
    Record<
      string,
      {
        visible?: boolean;
        color?: string;
        scale?: number;
        shaftRadius?: number;
        headRadius?: number;
        headLengthRatio?: number;
        showLabel?: boolean;
      }
    >
  >({});
  const FRAG_DIPOLE_PALETTE = ['#06b6d4', '#ec4899', '#8b5cf6', '#10b981', '#eab308', '#f97316'];
  const [planarityStyle, setPlanarityStyle] = useState<PlanarityVisualConfig>(DEFAULT_PLANARITY_VISUAL);
  const [reuseBanner, setReuseBanner] = useState<string | null>(null);
  const [browsingBatchDir, setBrowsingBatchDir] = useState(false);
  const [batchScanDir, setBatchScanDir] = useState('');
  const [batchRecursive, setBatchRecursive] = useState(false);
  const [batchPathsText, setBatchPathsText] = useState(
    '/path/to/mol01.fchk\n/path/to/mol02.fchk\n/path/to/mol03.fchk'
  );
  const [batchIncludeDipole, setBatchIncludeDipole] = useState(true);
  const [batchIncludeMpp, setBatchIncludeMpp] = useState(true);
  const [batchIncludeEsp, setBatchIncludeEsp] = useState(false);
  const [batchConcurrency, setBatchConcurrency] = useState(2);
  const [batchJobId, setBatchJobId] = useState<string | null>(null);
  const [batchJobStatus, setBatchJobStatus] = useState<string>('');
  const [batchSnapshots, setBatchSnapshots] = useState<BatchJobSnapshot[]>([]);
  const [persistedBatchJobs, setPersistedBatchJobs] = useState<BatchJobRecord[]>([]);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number; succeeded: number; failed: number }>({
    done: 0,
    total: 0,
    succeeded: 0,
    failed: 0,
  });
  const [batchRows, setBatchRows] = useState<
    (BatchWorkflowRow & { status?: string; error?: string | null; duration_ms?: number })[]
  >([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPersistedJobIntoUi = (job: BatchJobRecord) => {
    setBatchJobId(job.job_id);
    setBatchJobStatus(job.status);
    setBatchRows(job.rows);
    setBatchSnapshots(job.snapshots || []);
    setBatchProgress({
      done: job.done,
      total: job.total,
      succeeded: job.succeeded,
      failed: job.failed,
    });
    setBatchPathsText(job.rows.map((r) => r.file_path).join('\n'));
    if (job.include_dipole !== undefined) setBatchIncludeDipole(job.include_dipole);
    if (job.include_mpp !== undefined) setBatchIncludeMpp(job.include_mpp);
    if (job.include_esp !== undefined) setBatchIncludeEsp(job.include_esp);
    setBatchConcurrency(job.concurrency || 2);
  };

  // Restore persisted queue state on startup so restarting WaveCraft never loses batch jobs!
  useEffect(() => {
    api
      .listBatchJobs()
      .then((res) => {
        const list = res.jobs || [];
        setPersistedBatchJobs(list);
        if (list.length > 0 && !batchJobId) {
          loadPersistedJobIntoUi(list[0]);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!batchJobId || batchJobStatus !== 'running') return;
    const timer = window.setInterval(async () => {
      try {
        const snap = await api.getBatchJob(batchJobId);
        setBatchRows(snap.rows);
        setBatchJobStatus(snap.status);
        setBatchSnapshots(snap.snapshots || []);
        setBatchProgress({
          done: snap.done,
          total: snap.total,
          succeeded: snap.succeeded,
          failed: snap.failed,
        });
        if (snap.status !== 'running') {
          setBusy(false);
          api.listBatchJobs().then((r) => setPersistedBatchJobs(r.jobs || [])).catch(() => {});
        }
      } catch {
        // transient poll error
      }
    }, 900);
    return () => window.clearInterval(timer);
  }, [batchJobId, batchJobStatus]);

  const handleRollbackBatch = async (
    mode: 'reset_failed' | 'reset_all' | 'restore_snapshot',
    snapshotIndex?: number
  ) => {
    if (!batchJobId) return;
    setError(null);
    try {
      const updated = await api.rollbackBatchJob(batchJobId, mode, snapshotIndex);
      loadPersistedJobIntoUi(updated);
      setBatchNotice(
        mode === 'reset_all'
          ? '已回滚队列全部条目至初始待运行状态（回滚前自动保存了备份快照）'
          : mode === 'restore_snapshot'
            ? `已回滚恢复至历史快照 #${(snapshotIndex ?? 0) + 1}`
            : '已将失败/跳过项回滚重置为 pending，可随时断点续跑'
      );
      setTimeout(() => setBatchNotice(null), 4000);
      api.listBatchJobs().then((r) => setPersistedBatchJobs(r.jobs || [])).catch(() => {});
    } catch (e: any) {
      setError(e.message || '队列状态回滚失败');
    }
  };

  const handleExportBatchWorkflowScript = (fmt: 'py' | 'sh' | 'bat' | 'json') => {
    const filePaths = batchPathsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (filePaths.length === 0) return;

    let content = '';
    let filename = `wavecraft_batch_workflow.${fmt}`;
    if (fmt === 'json') {
      content = JSON.stringify(
        {
          version: 1,
          exported_at: new Date().toISOString(),
          include_dipole: batchIncludeDipole,
          include_mpp: batchIncludeMpp,
          include_esp: batchIncludeEsp,
          concurrency: batchConcurrency,
          file_paths: filePaths,
          rows: batchRows,
        },
        null,
        2
      );
      filename = 'wavecraft_batch_queue_state.json';
    } else if (fmt === 'py') {
      const pyFiles = JSON.stringify(filePaths, null, 2);
      content = `#!/usr/bin/env python3
"""WaveCraft Reproducible Multiwfn Batch Workflow Script"""
import os, subprocess, sys
from pathlib import Path

MULTIWFN = os.environ.get("MULTIWFN_BIN", "Multiwfn")
FILES = ${pyFiles}

def run_mwfn(f: str, cmds: list[str], tag: str):
    p = subprocess.run([MULTIWFN, f], input="\\n".join(cmds) + "\\n", text=True, capture_output=True)
    out_log = Path(f).with_suffix(f".{tag}.mwfn.log")
    out_log.write_text(p.stdout, encoding="utf-8", errors="replace")
    print(f"[{tag}] {Path(f).name}: exit={p.returncode} -> {out_log.name}")

for fp in FILES:
    if not Path(fp).is_file():
        print(f"[SKIP] Not found: {fp}")
        continue
${batchIncludeDipole ? '    run_mwfn(fp, ["300", "5", "0", "q"], "dipole")\n' : ''}${batchIncludeMpp ? '    run_mwfn(fp, ["200", "21", "a", "q"], "mpp")\n' : ''}${batchIncludeEsp ? '    run_mwfn(fp, ["12", "3", "0.35", "0", "-1", "q"], "esp")\n' : ''}print("Batch workflow completed.")
`;
    } else if (fmt === 'sh') {
      const bashArr = filePaths.map((f) => `  "${f.replace(/"/g, '\\"')}"`).join('\n');
      content = `#!/bin/bash
# WaveCraft Reproducible Multiwfn Batch Workflow (Linux / HPC)
set -e
MULTIWFN="\${MULTIWFN_BIN:-Multiwfn}"
FILES=(
${bashArr}
)
for fp in "\${FILES[@]}"; do
  echo "=== Processing: $fp ==="
${batchIncludeDipole ? '  printf "300\\n5\\n0\\nq\\n" | "$MULTIWFN" "$fp" > "${fp}.dipole.log"\n' : ''}${batchIncludeMpp ? '  printf "200\\n21\\na\\nq\\n" | "$MULTIWFN" "$fp" > "${fp}.mpp.log"\n' : ''}${batchIncludeEsp ? '  printf "12\\n3\\n0.35\\n0\\n-1\\nq\\n" | "$MULTIWFN" "$fp" > "${fp}.esp.log"\n' : ''}done
echo "All molecules completed."
`;
    } else {
      const lines = [
        '@echo off',
        'chcp 65001 >nul',
        'setlocal enabledelayedexpansion',
        'if "%MULTIWFN_BIN%"=="" set "MULTIWFN_BIN=Multiwfn.exe"',
        ...filePaths.flatMap((fp) => {
          const safe = fp.replace(/"/g, '');
          const blk = [`echo === Processing: ${safe} ===`];
          if (batchIncludeDipole) blk.push(`(echo 300& echo 5& echo 0& echo q) | "%MULTIWFN_BIN%" "${safe}" > "${safe}.dipole.log"`);
          if (batchIncludeMpp) blk.push(`(echo 200& echo 21& echo a& echo q) | "%MULTIWFN_BIN%" "${safe}" > "${safe}.mpp.log"`);
          if (batchIncludeEsp) blk.push(`(echo 12& echo 3& echo 0.35& echo 0& echo -1& echo q) | "%MULTIWFN_BIN%" "${safe}" > "${safe}.esp.log"`);
          return blk;
        }),
        'echo Batch workflow completed.',
      ];
      content = lines.join('\r\n') + '\r\n';
    }
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportBatchJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (Array.isArray(parsed.file_paths) && parsed.file_paths.length > 0) {
        setBatchPathsText(parsed.file_paths.join('\n'));
      }
      if (typeof parsed.include_dipole === 'boolean') setBatchIncludeDipole(parsed.include_dipole);
      if (typeof parsed.include_mpp === 'boolean') setBatchIncludeMpp(parsed.include_mpp);
      if (typeof parsed.include_esp === 'boolean') setBatchIncludeEsp(parsed.include_esp);
      if (typeof parsed.concurrency === 'number') setBatchConcurrency(parsed.concurrency);
      if (Array.isArray(parsed.rows)) setBatchRows(parsed.rows);
      setBatchNotice('已从 JSON 快照恢复批量队列配置与状态');
      setTimeout(() => setBatchNotice(null), 3500);
    } catch (err: any) {
      setError(`导入队列快照失败: ${err?.message || 'JSON 格式错误'}`);
    }
  };

  const handleScanBatchDir = async () => {
    if (!batchScanDir.trim()) return;
    setError(null);
    try {
      const res = await api.scanBatchDir({
        dir_path: batchScanDir.trim(),
        recursive: batchRecursive,
      });
      if (res.file_paths.length === 0) {
        setError('指定目录未发现支持的波函数文件 (.fchk/.fch/.wfn/.wfx/.molden/.gbw/.chk)');
        return;
      }
      setBatchPathsText(res.file_paths.join('\n'));
    } catch (e: any) {
      setError(e.message || '目录扫描失败');
    }
  };

  // Auto-ingest reused JSON artifact loaded from Export Hub (zero recomputation!)
  useEffect(() => {
    if (!reusedPayload) return;
    const { kind, data, source_name } = reusedPayload;
    if (kind === 'planarity_json') {
      const pl = data.planarity || data;
      setPlanarityRes(pl as PlanarityResult);
      setShow3dPlanarity(true);
      if (typeof data.heavy_only === 'boolean') setHeavyOnly(data.heavy_only);
    } else if (kind === 'multipole_json') {
      setMultipoleRes(data as MultipoleResult);
      setShow3dDipole(true);
    } else if (kind === 'fragment_dipole_json') {
      setFragDipoleRes(data as FragmentDipoleResponse);
      setShow3dDipole(true);
    } else if (kind === 'esp_surface_json') {
      setEspRes(data as EspSurfaceResult);
    } else if (kind === 'aim_json' && Array.isArray(data.critical_points)) {
      setCps(data.critical_points as CriticalPoint[]);
    }
    setReuseBanner(`已直接复用历史结果：${source_name}（零重算，已同步载入图表与 3D 视口）`);
    const t = window.setTimeout(() => setReuseBanner(null), 5000);
    onReusedPayloadConsumed?.();
    return () => window.clearTimeout(t);
  }, [reusedPayload, onReusedPayloadConsumed]);

  const handleBrowseBatchDir = async () => {
    setBrowsingBatchDir(true);
    setError(null);
    try {
      const res = await api.openNativeFolderDialog();
      if (!res.cancelled && res.dir_path) {
        setBatchScanDir(res.dir_path);
      }
    } catch (e: any) {
      setError(e.message || '打开目录选择窗口失败');
    } finally {
      setBrowsingBatchDir(false);
    }
  };

  const handleExportPlanarityVmdScript = () => {
    const autoMax =
      planarityRes && planarityRes.atom_deviations.length > 0
        ? Math.max(0.5, ...planarityRes.atom_deviations.map((d) => Math.abs(d.deviation_angstrom)))
        : 2.0;
    const lim = planarityStyle.autoLimit ? autoMax : Math.max(0.05, planarityStyle.limitAngstrom);
    const stem = (inspection?.file_name || 'molecule').replace(/\.[^.]+$/, '');
    const vmdScript = [
      '# WaveCraft MPP/SDP Planarity Publication VMD Script',
      `# Workflow: load ${stem}.pqr (generated by Multiwfn 26 -> 3 -> export pqr) in VMD, then: source ${stem}_mpp.vmd`,
      'set molid [molinfo top]',
      'if {$molid == -1} {',
      `    puts "Please load ${stem}.pqr into VMD first!"`,
      '    return',
      '}',
      'mol delrep all $molid',
      'mol representation CPK 1.0 0.3 24 24',
      'mol color Charge',
      'mol selection all',
      'mol material Opaque',
      'mol addrep $molid',
      `mol scaleminmax 0 $molid -${lim.toFixed(3)} ${lim.toFixed(3)}`,
      'color scale method BWR',
      'color Display Background white',
      'material change ambient Opaque 0.08',
      'material change mirror Opaque 0.0',
      'material change outline Opaque 4.0',
      'material change outlinewidth Opaque 0.5',
      'light 3 on',
      'display update',
      `puts "MPP/SDP BWR range applied: -${lim.toFixed(3)} to +${lim.toFixed(3)} Angstrom"`,
    ].join('\n');
    const blob = new Blob([vmdScript + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${stem}_mpp.vmd`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const runFragmentDipole = async () => {
    if (!inspection) return;
    const fragments = fragExpr
      .split(/[;；\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (fragments.length === 0) {
      setError('请先填写片段原子范围（用分号分隔多个片段，例如: 1-12; 13-25）');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.calculateFragmentMultipole({
        file_path: inspection.file_path,
        fragments,
        partition: fragPartition,
        origin_mode: fragOriginMode,
      });
      setFragDipoleRes(res);
      setShow3dDipole(true);
      setStdout(res.stdout);
    } catch (e: any) {
      setError(e.message || '片段偶极矩计算失败');
    } finally {
      setBusy(false);
    }
  };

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

  const runBatchWorkflow = async (retryFailedOnly = false) => {
    const file_paths = batchPathsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (file_paths.length === 0) return;
    const skip_paths = retryFailedOnly
      ? batchRows.filter((r) => r.status === 'done').map((r) => r.file_path)
      : [];
    setBusy(true);
    setError(null);
    try {
      const created = await api.createBatchJob({
        file_paths,
        include_dipole: batchIncludeDipole,
        include_mpp: batchIncludeMpp,
        include_esp: batchIncludeEsp,
        esp_grid_spacing: 0.35,
        concurrency: batchConcurrency,
        skip_paths,
      });
      setBatchJobId(created.job_id);
      setBatchJobStatus('running');
      setBatchProgress({ done: skip_paths.length, total: created.total, succeeded: skip_paths.length, failed: 0 });
      const snap = await api.getBatchJob(created.job_id);
      setBatchRows(snap.rows);
    } catch (e: any) {
      setError(e.message || '提交异步多分子批量队列失败');
      setBusy(false);
    }
  };

  const cancelBatchJob = async () => {
    if (!batchJobId) return;
    try {
      await api.cancelBatchJob(batchJobId);
      setBatchJobStatus('cancelled');
      setBusy(false);
    } catch {
      // ignore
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
      <CapabilityNotice
        inspection={inspection}
        needs={['advanced']}
        title="当前文件不含完整波函数：AIM 拓扑、芳香性、CDFT 等高级波函数分析不可用"
      />
      {reuseBanner && (
        <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{reuseBanner}</span>
        </div>
      )}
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

            <div className="flex flex-wrap items-center gap-2.5 px-1 text-[11px] text-slate-300">
              {(multipoleRes?.dipole_xyz_debye || (fragDipoleRes && fragDipoleRes.fragments.length > 0)) && (
                <>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={show3dDipole}
                      onChange={(e) => setShow3dDipole(e.target.checked)}
                      className="accent-amber-400"
                    />
                    <span>
                      3D 偶极箭头
                      {multipoleRes?.dipole_debye != null ? ` (总 ${multipoleRes.dipole_debye.toFixed(2)} D)` : ''}
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setDipoleStyleOpen(true)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-200 cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3 h-3" />
                    <span>偶极箭头样式</span>
                  </button>
                </>
              )}
              {planarityRes && planarityRes.atom_deviations.length > 0 && (
                <>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={show3dPlanarity}
                      onChange={(e) => setShow3dPlanarity(e.target.checked)}
                      className="accent-cyan-400"
                    />
                    <span>3D 平面性 BWR 着色 (MPP={planarityRes.mpp_angstrom?.toFixed(3)} Å)</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setPlanarityStyleOpen(true)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 text-cyan-200 cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3 h-3" />
                    <span>平面性 VMD 样式</span>
                  </button>
                </>
              )}
            </div>

            <FloatingPlotCard
              open={dipoleStyleOpen}
              title="3D 偶极矩箭头可视化参数"
              subtitle="拖动标题栏移动 · 实时预览"
              storageKey="dipole_style_card"
              onClose={() => setDipoleStyleOpen(false)}
              onReset={() => {
                setDipoleStyle(DEFAULT_DIPOLE_STYLE);
                setFragDipoleOverrides({});
              }}
            >
                <div className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="text-slate-400 block">总偶极箭头颜色</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={dipoleStyle.color}
                        onChange={(e) => setDipoleStyle((s) => ({ ...s, color: e.target.value }))}
                        className="w-8 h-7 rounded bg-transparent cursor-pointer border border-slate-700"
                      />
                      <span className="font-mono text-slate-200">{dipoleStyle.color}</span>
                    </div>
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">长度缩放 ({dipoleStyle.scale.toFixed(2)}×)</span>
                    <input
                      type="range"
                      min={0.3}
                      max={2.5}
                      step={0.05}
                      value={dipoleStyle.scale}
                      onChange={(e) => setDipoleStyle((s) => ({ ...s, scale: Number(e.target.value) }))}
                      className="w-full accent-amber-400"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">箭杆半径 ({dipoleStyle.shaftRadius.toFixed(2)})</span>
                    <input
                      type="range"
                      min={0.04}
                      max={0.28}
                      step={0.01}
                      value={dipoleStyle.shaftRadius}
                      onChange={(e) => setDipoleStyle((s) => ({ ...s, shaftRadius: Number(e.target.value) }))}
                      className="w-full accent-amber-400"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">箭头锥体半径 ({dipoleStyle.headRadius.toFixed(2)})</span>
                    <input
                      type="range"
                      min={0.12}
                      max={0.55}
                      step={0.02}
                      value={dipoleStyle.headRadius}
                      onChange={(e) => setDipoleStyle((s) => ({ ...s, headRadius: Number(e.target.value) }))}
                      className="w-full accent-amber-400"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">箭头长度占比 ({Math.round(dipoleStyle.headLengthRatio * 100)}%)</span>
                    <input
                      type="range"
                      min={0.14}
                      max={0.45}
                      step={0.02}
                      value={dipoleStyle.headLengthRatio}
                      onChange={(e) => setDipoleStyle((s) => ({ ...s, headLengthRatio: Number(e.target.value) }))}
                      className="w-full accent-amber-400"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">总偶极起点</span>
                    <select
                      value={dipoleStyle.originMode}
                      onChange={(e) =>
                        setDipoleStyle((s) => ({ ...s, originMode: e.target.value as 'centroid' | 'origin' }))
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-slate-100"
                    >
                      <option value="centroid">分子几何中心（推荐）</option>
                      <option value="origin">笛卡尔坐标原点 (0,0,0)</option>
                    </select>
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-4 pt-3 mt-3 border-t border-slate-800 text-xs text-slate-200">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dipoleStyle.showLabel}
                      onChange={(e) => setDipoleStyle((s) => ({ ...s, showLabel: e.target.checked }))}
                      className="accent-amber-400"
                    />
                    <span>显示 Debye 数值角标</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dipoleStyle.showComponents}
                      onChange={(e) => setDipoleStyle((s) => ({ ...s, showComponents: e.target.checked }))}
                      className="accent-amber-400"
                    />
                    <span>叠加 X/Y/Z 分量箭头</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dipoleStyle.showFragments}
                      onChange={(e) => setDipoleStyle((s) => ({ ...s, showFragments: e.target.checked }))}
                      className="accent-cyan-400"
                    />
                    <span>显示片段偶极箭头</span>
                  </label>
                </div>
                {fragDipoleRes && fragDipoleRes.fragments.length > 0 && (
                  <div className="pt-3 mt-3 border-t border-slate-800 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-cyan-300">各片段独立样式（颜色 / 长度 / 粗细 / 文字）</span>
                      <button
                        type="button"
                        onClick={() => setFragDipoleOverrides({})}
                        className="text-slate-400 hover:text-slate-200 underline cursor-pointer"
                      >
                        重置全部片段
                      </button>
                    </div>
                    <div className="space-y-2 max-h-[240px] overflow-y-auto pr-1">
                      {fragDipoleRes.fragments.map((f, idx) => {
                        const ov = fragDipoleOverrides[f.label] || {};
                        const defaultCol = FRAG_DIPOLE_PALETTE[idx % FRAG_DIPOLE_PALETTE.length];
                        const effCol = ov.color ?? defaultCol;
                        const effVisible = ov.visible !== false;
                        const effLabel = ov.showLabel !== undefined ? ov.showLabel : dipoleStyle.showLabel;
                        const effScale = ov.scale ?? dipoleStyle.scale;
                        const effShaft = ov.shaftRadius ?? Number((dipoleStyle.shaftRadius * 0.85).toFixed(2));
                        const effHead = ov.headRadius ?? Number((dipoleStyle.headRadius * 0.85).toFixed(2));
                        const updateOv = (patch: Partial<typeof ov>) =>
                          setFragDipoleOverrides((prev) => ({
                            ...prev,
                            [f.label]: { ...(prev[f.label] || {}), ...patch },
                          }));
                        return (
                          <div
                            key={f.label}
                            className="rounded-lg bg-slate-950/80 border border-slate-800 p-2 space-y-1.5 text-[11px]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={effVisible}
                                  onChange={(e) => updateOv({ visible: e.target.checked })}
                                  className="accent-cyan-400"
                                  title="显示/隐藏该片段箭头"
                                />
                                <input
                                  type="color"
                                  value={effCol}
                                  onChange={(e) => updateOv({ color: e.target.value })}
                                  className="w-6 h-5 rounded bg-transparent cursor-pointer border border-slate-700"
                                  title="该片段箭头颜色"
                                />
                                <span className="font-semibold text-slate-200">{f.label}</span>
                                <span className="text-slate-500 font-mono">
                                  ({f.atom_expr}) · {(f.dipole_debye ?? 0).toFixed(2)} D
                                </span>
                              </div>
                              <label className="flex items-center gap-1 cursor-pointer text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={effLabel}
                                  onChange={(e) => updateOv({ showLabel: e.target.checked })}
                                  className="accent-cyan-400"
                                />
                                <span>文字角标</span>
                              </label>
                            </div>
                            <div className="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-2">
                              <label className="space-y-0.5">
                                <span className="text-slate-400 block">长度 ({effScale.toFixed(2)}×)</span>
                                <input
                                  type="range"
                                  min={0.3}
                                  max={3.0}
                                  step={0.05}
                                  value={effScale}
                                  onChange={(e) => updateOv({ scale: Number(e.target.value) })}
                                  className="w-full accent-cyan-400"
                                />
                              </label>
                              <label className="space-y-0.5">
                                <span className="text-slate-400 block">箭杆 ({effShaft.toFixed(2)})</span>
                                <input
                                  type="range"
                                  min={0.04}
                                  max={0.28}
                                  step={0.01}
                                  value={effShaft}
                                  onChange={(e) => updateOv({ shaftRadius: Number(e.target.value) })}
                                  className="w-full accent-cyan-400"
                                />
                              </label>
                              <label className="space-y-0.5">
                                <span className="text-slate-400 block">箭头 ({effHead.toFixed(2)})</span>
                                <input
                                  type="range"
                                  min={0.12}
                                  max={0.55}
                                  step={0.02}
                                  value={effHead}
                                  onChange={(e) => updateOv({ headRadius: Number(e.target.value) })}
                                  className="w-full accent-cyan-400"
                                />
                              </label>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </FloatingPlotCard>

            <FloatingPlotCard
              open={planarityStyleOpen}
              title="平面性 (MPP/SDP) VMD 出版级着色参数"
              subtitle="参考 CPK + BWR + 轮廓描边工作流"
              storageKey="planarity_style_card"
              onClose={() => setPlanarityStyleOpen(false)}
              onReset={() => setPlanarityStyle(DEFAULT_PLANARITY_VISUAL)}
            >
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer pt-4">
                    <input
                      type="checkbox"
                      checked={planarityStyle.autoLimit}
                      onChange={(e) => setPlanarityStyle((s) => ({ ...s, autoLimit: e.target.checked }))}
                      className="accent-cyan-400"
                    />
                    <span>自动对称色标范围 (±max|d_s|)</span>
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">
                      手动色标上限 (±{planarityStyle.limitAngstrom.toFixed(2)} Å)
                    </span>
                    <input
                      type="number"
                      min={0.1}
                      max={15}
                      step={0.1}
                      disabled={planarityStyle.autoLimit}
                      value={planarityStyle.limitAngstrom}
                      onChange={(e) =>
                        setPlanarityStyle((s) => ({ ...s, limitAngstrom: Math.max(0.1, Number(e.target.value) || 2.0) }))
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 font-mono text-slate-100 disabled:opacity-40"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">拟合平面透明度 ({Math.round(planarityStyle.planeOpacity * 100)}%)</span>
                    <input
                      type="range"
                      min={0.05}
                      max={0.65}
                      step={0.03}
                      value={planarityStyle.planeOpacity}
                      onChange={(e) => setPlanarityStyle((s) => ({ ...s, planeOpacity: Number(e.target.value) }))}
                      className="w-full accent-cyan-400"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">拟合平面颜色</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={planarityStyle.planeColor}
                        onChange={(e) => setPlanarityStyle((s) => ({ ...s, planeColor: e.target.value }))}
                        className="w-8 h-7 rounded bg-transparent cursor-pointer border border-slate-700"
                      />
                      <span className="font-mono text-slate-200">{planarityStyle.planeColor}</span>
                    </div>
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-4 pt-3 mt-3 border-t border-slate-800 text-xs text-slate-200">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={planarityStyle.vmdOutline}
                      onChange={(e) => setPlanarityStyle((s) => ({ ...s, vmdOutline: e.target.checked }))}
                      className="accent-cyan-400"
                    />
                    <span>VMD 风格深色描边轮廓</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={planarityStyle.showPlane}
                      onChange={(e) => setPlanarityStyle((s) => ({ ...s, showPlane: e.target.checked }))}
                      className="accent-cyan-400"
                    />
                    <span>叠加最小二乘拟合平面</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={planarityStyle.overflowBlack}
                      onChange={(e) => setPlanarityStyle((s) => ({ ...s, overflowBlack: e.target.checked }))}
                      className="accent-amber-400"
                    />
                    <span>|d_s| 超限深色溢出 (对齐 VMD MPP.vmd)</span>
                  </label>
                </div>
              </FloatingPlotCard>

            <Molecule3DCanvas
              atoms={inspection?.atoms || []}
              bonds={inspection?.bonds || []}
              criticalPoints={cps}
              dipoleVector={
                show3dDipole && multipoleRes?.dipole_xyz_debye
                  ? {
                      x: multipoleRes.dipole_xyz_debye[0],
                      y: multipoleRes.dipole_xyz_debye[1],
                      z: multipoleRes.dipole_xyz_debye[2],
                      total: multipoleRes.dipole_debye ?? undefined,
                    }
                  : null
              }
              fragmentDipoles={
                show3dDipole && fragDipoleRes
                  ? fragDipoleRes.fragments
                      .filter((f) => f.dipole_xyz_debye)
                      .map((f, idx) => {
                        const ov = fragDipoleOverrides[f.label] || {};
                        return {
                          label: f.label,
                          x: f.dipole_xyz_debye![0],
                          y: f.dipole_xyz_debye![1],
                          z: f.dipole_xyz_debye![2],
                          total: f.dipole_debye ?? undefined,
                          origin: f.origin_angstrom,
                          color: ov.color ?? FRAG_DIPOLE_PALETTE[idx % FRAG_DIPOLE_PALETTE.length],
                          visible: ov.visible,
                          scale: ov.scale,
                          shaftRadius: ov.shaftRadius,
                          headRadius: ov.headRadius,
                          headLengthRatio: ov.headLengthRatio,
                          showLabel: ov.showLabel,
                        };
                      })
                  : undefined
              }
              dipoleStyle={dipoleStyle}
              atomDeviations={show3dPlanarity ? planarityRes?.atom_deviations : undefined}
              planeEquation={show3dPlanarity ? planarityRes?.plane_equation : undefined}
              planarityStyle={planarityStyle}
              title={`3D 高级量子图谱 (${cps.length} 个临界点${show3dDipole && multipoleRes?.dipole_xyz_debye ? ' · 偶极矢量' : ''}${show3dDipole && fragDipoleRes?.fragments?.length ? ` · ${fragDipoleRes.fragments.length}片段偶极` : ''}${show3dPlanarity && planarityRes ? ' · MPP BWR着色' : ''})`}
              heightClass="h-[420px]"
            />

            <div className="glass-panel rounded-2xl p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-slate-200">
                  临界点数据明细 ({cps.length} 个)
                </h4>
                <ExportToolbar
                  title={`${inspection?.file_name || 'mol'}_aim_critical_points`}
                  rows={cps.map((cp) => ({
                    CP: `#${cp.index}`,
                    类型: cp.cp_type_label,
                    X_A: Number(cp.x.toFixed(5)),
                    Y_A: Number(cp.y.toFixed(5)),
                    Z_A: Number(cp.z.toFixed(5)),
                    rho: cp.rho !== undefined && cp.rho !== null ? Number(cp.rho.toFixed(6)) : '',
                    laplacian: cp.laplacian !== undefined && cp.laplacian !== null ? Number(cp.laplacian.toFixed(6)) : '',
                    ELF: cp.elf !== undefined && cp.elf !== null ? Number(cp.elf.toFixed(6)) : '',
                  }))}
                  rawText={stdout}
                />
              </div>
              <div className="min-h-[160px] max-h-[70vh] resize-y overflow-y-auto rounded-xl border border-slate-800">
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

      {/* Fuzzy Atomic Space (Menu 15) & CDFT + Total/Fragment Dipole (Menu 22 / 300 / 15) */}
      <ResizableSplitPane
        storageKey="adv_fuzzy_cdft"
        defaultSplit={46}
        left={
          <ResizablePanel
            storageKey="adv_fuzzy_panel"
            defaultHeight={360}
            minHeight={200}
            header={
              <div className="flex items-center justify-between gap-2 flex-wrap w-full">
                <h3 className="text-sm font-bold text-slate-100">
                  Fuzzy 模糊原子空间 · 局域/离域指数 (Menu 15)
                </h3>
                <div className="flex items-center gap-2">
                  <ExportToolbar
                    title={`${inspection?.file_name || 'mol'}_fuzzy_li`}
                    rows={fuzzyRes?.li_entries}
                  />
                  <button
                    disabled={busy || !inspection}
                    onClick={runFuzzy}
                    className="px-3.5 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-400/35 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    计算 LI / DI 矩阵
                  </button>
                </div>
              </div>
            }
            bodyClassName="p-4 space-y-3"
          >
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
                  <div className="overflow-auto rounded-xl border border-slate-800">
                    <table className="w-full text-[11px] font-mono">
                      <thead className="bg-slate-900 text-slate-400 sticky top-0">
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
          </ResizablePanel>
        }
        right={
          <ResizablePanel
            storageKey="adv_cdft_dipole_panel"
            defaultHeight={360}
            minHeight={220}
            header={
              <div className="flex items-center justify-between gap-2 flex-wrap w-full">
                <h3 className="text-sm font-bold text-slate-100">
                  概念 DFT (OW-Fukui) 与总/片段电偶极矩 (Menu 22 / 300 / 15)
                </h3>
                <div className="flex items-center gap-2">
                  <ExportToolbar
                    title={`${inspection?.file_name || 'mol'}_cdft_multipole`}
                    rows={
                      cdftEntries.length > 0
                        ? cdftEntries
                        : multipoleRes
                          ? [
                              {
                                Dipole_Debye: multipoleRes.dipole_debye,
                                Mu_X: multipoleRes.dipole_xyz_debye?.[0],
                                Mu_Y: multipoleRes.dipole_xyz_debye?.[1],
                                Mu_Z: multipoleRes.dipole_xyz_debye?.[2],
                                R2_au: multipoleRes.spatial_extent_r2,
                              },
                            ]
                          : undefined
                    }
                  />
                  <button
                    disabled={busy || !inspection}
                    onClick={runCdftAndMultipole}
                    className="px-3.5 py-1.5 rounded-xl bg-violet-500/20 hover:bg-violet-500/30 text-violet-200 border border-violet-400/35 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    计算反应性与总偶极矩
                  </button>
                </div>
              </div>
            }
            bodyClassName="p-4 space-y-3"
          >
            {multipoleRes && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs font-mono">
                <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                  总偶极矩:{' '}
                  <b className="text-sky-300">
                    {multipoleRes.dipole_debye !== undefined && multipoleRes.dipole_debye !== null
                      ? `${multipoleRes.dipole_debye.toFixed(4)} Debye`
                      : '—'}
                  </b>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                  分量 (X, Y, Z):{' '}
                  <b className="text-amber-300">
                    {multipoleRes.dipole_xyz_debye
                      ? multipoleRes.dipole_xyz_debye.map((v) => v.toFixed(2)).join(', ')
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

            {/* Fragment Dipole Moment (Multiwfn Menu 15 -> -5 -> 2 -> 1) */}
            <div className="rounded-xl bg-slate-950/75 border border-slate-800 p-3 space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-xs font-semibold text-cyan-200">
                  片段偶极矩 (Multiwfn Menu 15 模糊原子空间积分)
                </span>
                <div className="flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    disabled={!inspection || inspection.atoms.length < 2}
                    onClick={() => {
                      const atoms = inspection!.atoms;
                      const bonds = inspection!.bonds || [];
                      // BFS connected-component detection so dimers/complexes (e.g. C2H4_HF -> 1-6; 7-8)
                      // never get split blindly in half across covalent bonds.
                      const adj = new Map<number, number[]>();
                      for (const a of atoms) adj.set(a.index, []);
                      for (const b of bonds) {
                        if (adj.has(b.atom1) && adj.has(b.atom2)) {
                          adj.get(b.atom1)!.push(b.atom2);
                          adj.get(b.atom2)!.push(b.atom1);
                        }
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
                          for (const nb of adj.get(cur) || []) {
                            if (!visited.has(nb)) {
                              visited.add(nb);
                              q.push(nb);
                            }
                          }
                        }
                        comp.sort((x, y) => x - y);
                        comps.push(comp);
                      }
                      const toRanges = (ids: number[]) => {
                        if (ids.length === 0) return '';
                        const out: string[] = [];
                        let s = ids[0];
                        let e = ids[0];
                        for (let i = 1; i < ids.length; i++) {
                          if (ids[i] === e + 1) e = ids[i];
                          else {
                            out.push(s === e ? `${s}` : `${s}-${e}`);
                            s = e = ids[i];
                          }
                        }
                        out.push(s === e ? `${s}` : `${s}-${e}`);
                        return out.join(',');
                      };
                      if (comps.length >= 2) {
                        setFragExpr(comps.slice(0, 8).map(toRanges).join('; '));
                      } else {
                        const n = atoms.length;
                        const half = Math.floor(n / 2);
                        setFragExpr(`1-${half}; ${half + 1}-${n}`);
                      }
                    }}
                    className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 hover:text-white cursor-pointer disabled:opacity-40"
                    title="优先按共价键连通分子自动识别独立片段（如 C2H4_HF → 1-6; 7-8）；单连通分子则按原子序号对半拆分"
                  >
                    自动分片
                  </button>
                  <button
                    type="button"
                    onClick={() => setDipoleStyle((s) => ({ ...s, showLabel: !s.showLabel }))}
                    className={`px-2 py-0.5 rounded border cursor-pointer ${
                      dipoleStyle.showLabel
                        ? 'bg-cyan-500/20 border-cyan-400/45 text-cyan-200'
                        : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                    }`}
                    title="一键显示或隐藏 3D 偶极矩 Debye 数值文字角标"
                  >
                    {dipoleStyle.showLabel ? '隐藏角标' : '显示角标'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDipoleStyleOpen(true)}
                    className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/35 text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                  >
                    箭头样式
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <input
                  value={fragExpr}
                  onChange={(e) => setFragExpr(e.target.value)}
                  placeholder="输入片段原子范围（分号分隔多个，如 1-12; 13-25）"
                  className="flex-1 min-w-[200px] bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-slate-100"
                />
                <select
                  value={fragPartition}
                  onChange={(e) => setFragPartition(e.target.value as 'becke' | 'hirshfeld')}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-slate-200"
                >
                  <option value="becke">Becke 分区</option>
                  <option value="hirshfeld">Hirshfeld 分区</option>
                </select>
                <select
                  value={fragOriginMode}
                  onChange={(e) => setFragOriginMode(e.target.value as 'centroid' | 'origin')}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-slate-200"
                  title="带电片段偶极矩依赖参考原点，推荐使用片段质心"
                >
                  <option value="centroid">参考原点: 片段质心</option>
                  <option value="origin">参考原点: (0,0,0)</option>
                </select>
                <button
                  type="button"
                  disabled={busy || !inspection}
                  onClick={runFragmentDipole}
                  className="px-3 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 font-semibold cursor-pointer disabled:opacity-50"
                >
                  计算片段偶极矩
                </button>
              </div>
              {fragDipoleRes && fragDipoleRes.fragments.length > 0 && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] text-slate-400">
                      注：片段净电荷非零时，偶极矩值随参考原点变化（当前：{fragDipoleRes.origin_mode === 'centroid' ? '各片段质心' : '坐标原点 (0,0,0)'} · {fragDipoleRes.partition}）
                    </span>
                    <ExportToolbar
                      title={`${inspection?.file_name || 'mol'}_fragment_dipoles`}
                      rows={fragDipoleRes.fragments.map((f) => ({
                        片段: f.label,
                        原子范围: f.atom_expr,
                        净电荷: f.net_charge != null ? Number(f.net_charge.toFixed(4)) : '',
                        总偶极_Debye: f.dipole_debye != null ? Number(f.dipole_debye.toFixed(4)) : '',
                        Mu_X: f.dipole_xyz_debye?.[0] != null ? Number(f.dipole_xyz_debye[0].toFixed(4)) : '',
                        Mu_Y: f.dipole_xyz_debye?.[1] != null ? Number(f.dipole_xyz_debye[1].toFixed(4)) : '',
                        Mu_Z: f.dipole_xyz_debye?.[2] != null ? Number(f.dipole_xyz_debye[2].toFixed(4)) : '',
                        R2_au: f.spatial_extent_r2 != null ? Number(f.spatial_extent_r2.toFixed(2)) : '',
                      }))}
                    />
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-slate-800">
                    <table className="w-full text-[11px] font-mono">
                      <thead className="bg-slate-900 text-slate-400">
                        <tr>
                          <th className="py-1 px-2 text-left">片段</th>
                          <th className="py-1 px-2 text-left">范围</th>
                          <th className="py-1 px-2 text-right">净电荷</th>
                          <th className="py-1 px-2 text-right">|μ| (D)</th>
                          <th className="py-1 px-2 text-right">μx, μy, μz (D)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {fragDipoleRes.fragments.map((f) => (
                          <tr key={f.label}>
                            <td className="py-1 px-2 text-cyan-300 font-semibold">{f.label}</td>
                            <td className="py-1 px-2 text-slate-400">{f.atom_expr}</td>
                            <td className="py-1 px-2 text-right text-slate-200">
                              {f.net_charge?.toFixed(4) ?? '—'}
                            </td>
                            <td className="py-1 px-2 text-right text-amber-300 font-bold">
                              {f.dipole_debye?.toFixed(4) ?? '—'}
                            </td>
                            <td className="py-1 px-2 text-right text-slate-300">
                              {f.dipole_xyz_debye
                                ? f.dipole_xyz_debye.map((v) => v.toFixed(2)).join(', ')
                                : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {fragDipoleRes.pairwise_angles.length > 0 && (
                    <div className="flex flex-wrap gap-2 text-[11px] font-mono">
                      {fragDipoleRes.pairwise_angles.map((pa) => (
                        <span
                          key={pa.pair}
                          className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-emerald-300"
                        >
                          {pa.pair} 夹角: {pa.angle_deg.toFixed(2)}°
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {cdftEntries.length > 0 ? (
              <div className="overflow-y-auto rounded-xl border border-slate-800">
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
              <div className="py-6 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
                点击「计算反应性与总偶极矩」一键获取轨道权重 Fukui 指标及偶极矩/空间范围
              </div>
            )}
          </ResizablePanel>
        }
      />

      {/* MPP/SDP 平面性 (Menu 26-3) & ESP 表面定量描述符 (Menu 12) */}
      <ResizableSplitPane
        storageKey="adv_mpp_esp"
        defaultSplit={50}
        left={
          <ResizablePanel
            storageKey="adv_mpp_panel"
            defaultHeight={340}
            minHeight={200}
            header={
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <h3 className="text-sm font-bold text-slate-100">
                  分子平面性 MPP / SDP (Menu 26-3)
                </h3>
                <div className="flex items-center gap-2 flex-wrap">
                  <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={heavyOnly}
                      onChange={(e) => setHeavyOnly(e.target.checked)}
                    />
                    <span>仅重原子</span>
                  </label>
                  <button
                    type="button"
                    onClick={handleExportPlanarityVmdScript}
                    className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 text-[11px] text-cyan-200 cursor-pointer"
                    title="导出 CPK + BWR d_s 着色与轮廓描边的 VMD 脚本（无硬编码路径）"
                  >
                    导出 VMD 脚本
                  </button>
                  <ExportToolbar
                    title={`${inspection?.file_name || 'mol'}_mpp_planarity`}
                    rows={planarityRes?.atom_deviations}
                  />
                  <button
                    disabled={busy || !inspection}
                    onClick={runPlanarity}
                    className="px-3.5 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-400/35 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    计算 MPP / SDP
                  </button>
                </div>
              </div>
            }
            bodyClassName="p-4 space-y-3"
          >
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
                {planarityRes.plane_equation && (
                  <div className="flex items-center justify-between flex-wrap gap-2 text-[11px] font-mono text-slate-400 px-2 py-1 rounded-lg bg-slate-900/60 border border-slate-800">
                    <span>
                      拟合平面: {planarityRes.plane_equation[0].toFixed(4)}x + {planarityRes.plane_equation[1].toFixed(4)}y + {planarityRes.plane_equation[2].toFixed(4)}z + {planarityRes.plane_equation[3].toFixed(4)} = 0
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setShow3dPlanarity(true);
                        setPlanarityStyleOpen(true);
                      }}
                      className="text-cyan-300 hover:underline cursor-pointer"
                    >
                      调色与平面样式
                    </button>
                  </div>
                )}
                {planarityRes.atom_deviations.length > 0 && (
                  <div className="overflow-y-auto rounded-xl border border-slate-800">
                    <table className="w-full text-xs font-mono">
                      <thead className="bg-slate-900 text-slate-400 sticky top-0">
                        <tr>
                          <th className="py-1.5 px-2 text-left">原子</th>
                          <th className="py-1.5 px-2 text-right">平面偏离 d_s (Å)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {planarityRes.atom_deviations.map((a) => (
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
          </ResizablePanel>
        }
        right={
          <ResizablePanel
            storageKey="adv_esp_surface_panel"
            defaultHeight={340}
            minHeight={200}
            header={
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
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
                  <ExportToolbar
                    title={`${inspection?.file_name || 'mol'}_esp_surface_stats`}
                    rows={espRes ? [espRes as Record<string, any>] : undefined}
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
            }
            bodyClassName="p-4 space-y-3"
          >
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
          </ResizablePanel>
        }
      />

      {/* 异步多分子批量处理队列引擎（最多 500 分子 · 并发控制 · 取消/断点续跑） */}
      <ResizablePanel
        storageKey="adv_batch_queue_panel"
        defaultHeight={420}
        minHeight={240}
        header={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <div>
              <h3 className="text-sm font-bold text-slate-100">
                异步多分子批量分析队列（支持 500 分子 · 并发控制 · 目录扫描 · 断点续跑）
              </h3>
              <p className="text-xs text-slate-400">
                后台非阻塞队列执行（永不因大批量超时断连），单分子错误独立隔离并显示原因，支持一键三线表导出
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1 text-slate-300 cursor-pointer">
              <input type="checkbox" checked={batchIncludeDipole} onChange={(e) => setBatchIncludeDipole(e.target.checked)} />
              <span>偶极矩</span>
            </label>
            <label className="flex items-center gap-1 text-slate-300 cursor-pointer">
              <input type="checkbox" checked={batchIncludeMpp} onChange={(e) => setBatchIncludeMpp(e.target.checked)} />
              <span>MPP/SDP</span>
            </label>
            <label className="flex items-center gap-1 text-slate-300 cursor-pointer">
              <input type="checkbox" checked={batchIncludeEsp} onChange={(e) => setBatchIncludeEsp(e.target.checked)} />
              <span>ESP(耗时)</span>
            </label>
            <select
              value={batchConcurrency}
              onChange={(e) => setBatchConcurrency(Number(e.target.value))}
              className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-200"
            >
              {[1, 2, 3, 4].map((c) => (
                <option key={c} value={c}>
                  {c} 并发
                </option>
              ))}
            </select>
            {batchJobStatus === 'running' ? (
              <button
                onClick={cancelBatchJob}
                className="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs cursor-pointer"
              >
                中止队列
              </button>
            ) : (
              <>
                <button
                  disabled={busy}
                  onClick={() => runBatchWorkflow(false)}
                  className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-500 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  <span>启动异步批量队列</span>
                </button>
                {batchRows.some((r) => r.status === 'error' || r.status === 'skipped') && (
                  <button
                    disabled={busy}
                    onClick={() => runBatchWorkflow(true)}
                    className="px-3 py-1.5 rounded-xl bg-amber-500/20 border border-amber-400/40 text-amber-200 font-semibold text-xs cursor-pointer"
                  >
                    断点续跑/重试失败
                  </button>
                )}
              </>
            )}
            <ExportToolbar title="wavecraft_batch_summary" rows={batchRows} />
          </div>
        </div>
        }
        bodyClassName="p-4 space-y-3 flex flex-col"
      >

        {/* Folder scanner */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <input
            value={batchScanDir}
            onChange={(e) => setBatchScanDir(e.target.value)}
            placeholder="输入包含波函数文件的文件夹路径，或点击右侧「浏览目录」/「扫描目录」..."
            className="flex-1 min-w-[240px] bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-200"
          />
          <button
            type="button"
            disabled={browsingBatchDir}
            onClick={handleBrowseBatchDir}
            className="px-3 py-1.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-xs text-sky-200 cursor-pointer flex items-center gap-1.5 font-semibold disabled:opacity-50"
          >
            {browsingBatchDir ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderOpen className="w-3.5 h-3.5" />}
            <span>浏览目录</span>
          </button>
          <label className="flex items-center gap-1 text-xs text-slate-400 cursor-pointer">
            <input type="checkbox" checked={batchRecursive} onChange={(e) => setBatchRecursive(e.target.checked)} />
            <span>递归子目录</span>
          </label>
          <button
            type="button"
            onClick={handleScanBatchDir}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-sky-200 cursor-pointer"
          >
            扫描目录
          </button>
        </div>

        {/* Queue Persistence, Rollback Snapshots & Reproducible Workflow Script Export Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-900/75 border border-slate-800 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-slate-300 font-semibold">
              <History className="w-3.5 h-3.5 text-sky-400" />
              <span>状态持久化与回滚:</span>
            </span>
            {persistedBatchJobs.length > 0 && (
              <select
                value={batchJobId || ''}
                onChange={(e) => {
                  const found = persistedBatchJobs.find((j) => j.job_id === e.target.value);
                  if (found) loadPersistedJobIntoUi(found);
                }}
                className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-0.5 text-[11px] text-slate-200"
                title="自动从磁盘恢复历史队列记录"
              >
                {persistedBatchJobs.map((j) => (
                  <option key={j.job_id} value={j.job_id}>
                    {j.job_id} ({j.status} · {j.succeeded}/{j.total})
                  </option>
                ))}
              </select>
            )}
            {batchJobId && batchJobStatus !== 'running' && (
              <>
                <button
                  type="button"
                  onClick={() => handleRollbackBatch('reset_failed')}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-200 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>回滚失败项</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleRollbackBatch('reset_all')}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>重置全部</span>
                </button>
                {batchSnapshots.length > 0 && (
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      if (e.target.value !== '') {
                        handleRollbackBatch('restore_snapshot', Number(e.target.value));
                        e.target.value = '';
                      }
                    }}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-0.5 text-[11px] text-cyan-200"
                  >
                    <option value="">恢复检查点快照 ({batchSnapshots.length})...</option>
                    {batchSnapshots.map((s, idx) => (
                      <option key={idx} value={idx}>
                        #{idx + 1} {s.label} ({s.succeeded}/{s.rows.length})
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-slate-400">
              <FileCode className="w-3.5 h-3.5 text-emerald-400" />
              <span>导出工作流脚本:</span>
            </span>
            {(['py', 'sh', 'bat', 'json'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => handleExportBatchWorkflowScript(fmt)}
                className="px-2 py-0.5 rounded-lg bg-slate-950 hover:bg-emerald-500/20 border border-slate-700 hover:border-emerald-400/40 text-slate-200 font-mono cursor-pointer"
              >
                .{fmt}
              </button>
            ))}
            <label className="px-2 py-0.5 rounded-lg bg-slate-950 hover:bg-sky-500/20 border border-slate-700 hover:border-sky-400/40 text-sky-300 cursor-pointer">
              导入JSON
              <input type="file" accept=".json,application/json" onChange={handleImportBatchJson} className="hidden" />
            </label>
          </div>
        </div>

        {batchNotice && (
          <div className="px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-xs text-emerald-200">
            {batchNotice}
          </div>
        )}

        {batchProgress.total > 0 && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-300">
              <span>
                队列状态: <b className="text-sky-300">{batchJobStatus || 'ready'}</b> ({batchProgress.done}/{batchProgress.total})
              </span>
              <span>
                成功 <b className="text-emerald-300">{batchProgress.succeeded}</b> · 失败{' '}
                <b className="text-rose-300">{batchProgress.failed}</b>
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-900 overflow-hidden border border-slate-800">
              <div
                className="h-full bg-gradient-to-r from-sky-500 to-emerald-400 transition-all duration-300"
                style={{ width: `${Math.min(100, (batchProgress.done / Math.max(1, batchProgress.total)) * 100)}%` }}
              />
            </div>
          </div>
        )}

        <textarea
          value={batchPathsText}
          onChange={(e) => setBatchPathsText(e.target.value)}
          rows={3}
          className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs font-mono text-slate-200"
          placeholder="每行输入一个波函数文件绝对路径 (.fchk / .wfn / .gbw / .molden / .chk)..."
        />

        {batchRows.length > 0 && (
          <div className="flex-1 min-h-[140px] overflow-auto rounded-xl border border-slate-800">
            <table className="w-full text-xs font-mono">
              <thead className="bg-slate-900 text-slate-400 sticky top-0">
                <tr>
                  <th className="py-2 px-3 text-left">分子</th>
                  <th className="py-2 px-2 text-center">状态</th>
                  <th className="py-2 px-3 text-right">原子数</th>
                  <th className="py-2 px-3 text-right">HOMO (eV)</th>
                  <th className="py-2 px-3 text-right">LUMO (eV)</th>
                  <th className="py-2 px-3 text-right">Gap (eV)</th>
                  <th className="py-2 px-3 text-right">Dipole (D)</th>
                  <th className="py-2 px-3 text-right">MPP (Å)</th>
                  <th className="py-2 px-3 text-right">SDP (Å)</th>
                  {batchIncludeEsp && <th className="py-2 px-3 text-right">Vs,min / Vs,max / MPI</th>}
                  <th className="py-2 px-3 text-left">备注 / 错误</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {batchRows.map((r) => (
                  <tr key={r.file_path} className="hover:bg-slate-900/50">
                    <td className="py-1.5 px-3 text-slate-100 font-semibold">{r.name}</td>
                    <td className="py-1.5 px-2 text-center">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] ${
                          r.status === 'done'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : r.status === 'error'
                              ? 'bg-rose-500/15 text-rose-300'
                              : r.status === 'running'
                                ? 'bg-sky-500/20 text-sky-300'
                                : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {r.status || 'done'}
                      </span>
                    </td>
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
                    <td className="py-1.5 px-3 text-left text-[11px] text-rose-300 max-w-[220px] truncate" title={r.error || ''}>
                      {r.error || (r.duration_ms ? `${(r.duration_ms / 1000).toFixed(1)}s` : '—')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ResizablePanel>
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
  const [rawGeneratedFiles, setRawGeneratedFiles] = useState<string[]>([]);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isTerminalMaximized, setIsTerminalMaximized] = useState(false);

  // Embedded Live Interactive Multiwfn Console state
  const [consoleMode, setConsoleMode] = useState<'batch' | 'interactive'>('interactive');
  const [intSessionId, setIntSessionId] = useState<string | null>(null);
  const [intAlive, setIntAlive] = useState(false);
  const [intOutput, setIntOutput] = useState('');
  const [intCursor, setIntCursor] = useState(0);
  const [intInput, setIntInput] = useState('');
  const [intHistory, setIntHistory] = useState<string[]>([]);
  const [intFiles, setIntFiles] = useState<GeneratedFileInfo[]>([]);
  const [intExportDir, setIntExportDir] = useState('');
  const [intBusy, setIntBusy] = useState(false);
  const intPreRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (!inspection?.file_path) return;
    const lastSlash = Math.max(inspection.file_path.lastIndexOf('\\'), inspection.file_path.lastIndexOf('/'));
    if (lastSlash !== -1) setIntExportDir(inspection.file_path.substring(0, lastSlash));
  }, [inspection?.file_path]);

  // Poll live output & generated files from active interactive Multiwfn process
  useEffect(() => {
    if (!intSessionId || !intAlive) return;
    let active = true;
    const timer = window.setInterval(async () => {
      try {
        const res = await api.pollInteractiveSession(intSessionId, intCursor);
        if (!active) return;
        if (res.chunk) {
          setIntOutput((prev) => prev + res.chunk);
          setIntCursor(res.next_cursor);
        }
        setIntAlive(res.alive);
        setIntHistory(res.command_history || []);
        setIntFiles(res.generated_files || []);
      } catch {
        // ignore transient poll error
      }
    }, 550);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [intSessionId, intAlive, intCursor]);

  useEffect(() => {
    if (intPreRef.current) {
      intPreRef.current.scrollTop = intPreRef.current.scrollHeight;
    }
  }, [intOutput]);

  const startInteractive = async (withTemplatePrefix: boolean) => {
    if (!inspection) return;
    setIntBusy(true);
    setError(null);
    setConsoleMode('interactive');
    try {
      if (intSessionId && intAlive) {
        await api.stopInteractiveSession(intSessionId).catch(() => {});
      }
      const prefix = withTemplatePrefix
        ? customCmdText
            .split(/\r?\n/)
            .map((s) => s.trimEnd())
            .filter((s, idx, arr) => !(idx === arr.length - 1 && s.trim().toLowerCase() === 'q'))
        : [];
      const res = await api.startInteractiveSession(inspection.file_path, prefix);
      setIntSessionId(res.session_id);
      setIntAlive(res.alive);
      setIntOutput(res.chunk || '');
      setIntCursor(res.next_cursor || 0);
      setIntHistory(res.command_history || []);
      setIntFiles(res.generated_files || []);
    } catch (e: any) {
      setError(e.message || '启动交互式 Multiwfn 终端失败');
    } finally {
      setIntBusy(false);
    }
  };

  const sendInteractiveLine = async (override?: string) => {
    if (!intSessionId) return;
    const val = override !== undefined ? override : intInput;
    if (override === undefined) setIntInput('');
    setError(null);
    try {
      await api.sendInteractiveInput(intSessionId, val);
      window.setTimeout(async () => {
        try {
          const res = await api.pollInteractiveSession(intSessionId, intCursor);
          if (res.chunk) {
            setIntOutput((prev) => prev + res.chunk);
            setIntCursor(res.next_cursor);
          }
          setIntAlive(res.alive);
          setIntHistory(res.command_history || []);
          setIntFiles(res.generated_files || []);
        } catch {
          // ignore
        }
      }, 220);
    } catch (e: any) {
      setError(e.message || '发送指令失败');
    }
  };

  const stopInteractive = async () => {
    if (!intSessionId) return;
    try {
      await api.stopInteractiveSession(intSessionId);
      setIntAlive(false);
    } catch {
      // ignore
    }
  };

  const handleExportInteractiveFiles = async () => {
    if (!intSessionId || !intExportDir.trim()) return;
    try {
      const res = await api.exportInteractiveFiles(intSessionId, intExportDir.trim());
      setSaveNotice(`已导出 ${res.count} 个 Multiwfn 交互产出文件至: ${res.target_dir}`);
      setTimeout(() => setSaveNotice(null), 4000);
    } catch (e: any) {
      setError(e.message || '导出交互产出文件失败');
    }
  };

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

  const handleExportCustomTemplatesJson = () => {
    if (customTemplates.length === 0) return;
    const blob = new Blob([JSON.stringify({ version: 1, templates: customTemplates }, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'wavecraft_custom_templates.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportCustomTemplatesJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list: CustomMenuTemplate[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.templates)
          ? parsed.templates
          : [];
      const valid = list.filter(
        (t) => t && typeof t.name === 'string' && Array.isArray(t.commands) && t.commands.length > 0
      );
      if (valid.length === 0) {
        alert('未在 JSON 文件中检测到有效的自定义模板。');
        return;
      }
      const existingNames = new Set(customTemplates.map((t) => t.name));
      const merged = [
        ...valid
          .filter((t) => !existingNames.has(t.name))
          .map((t, i) => ({
            id: t.id || `imported_${Date.now()}_${i}`,
            name: t.name,
            description: t.description || '导入的自定义模板',
            commands: t.commands.map(String),
            created_at: t.created_at || new Date().toLocaleDateString(),
          })),
        ...customTemplates,
      ];
      setCustomTemplates(merged);
      await api.saveCustomMenuTemplates(merged);
      setSaveNotice(`成功导入 ${merged.length - customTemplates.length} 个新模板`);
      setTimeout(() => setSaveNotice(null), 3000);
    } catch (err: any) {
      alert(`导入模板失败: ${err?.message || 'JSON 格式错误'}`);
    }
  };

  const handleExportScript = (type: 'sh' | 'bat') => {
    if (!customCmdText.trim()) return;
    const molName = inspection?.file_name || 'molecule';
    const lines = customCmdText.split(/\r?\n/).map((s) => s.trimEnd());
    let content = '';
    if (type === 'sh') {
      content = `#!/bin/bash\n# WaveCraft Multiwfn Custom Command Script\n# Target: ${molName}\nMultiwfn "${molName}" << 'EOF'\n${lines.join('\n')}\nEOF\n`;
    } else {
      // Safe Windows CMD script preserving empty lines (Enter key) via echo.
      const batEchoLines = lines
        .map((l) => (l === '' ? '  echo.' : `  echo ${l.replace(/([&|<>^%])/g, '^$1')}`))
        .join('\r\n');
      content = `@echo off\r\n:: WaveCraft Multiwfn Custom Command Batch Script\r\n:: Target: ${molName}\r\n(\r\n${batEchoLines}\r\n) | Multiwfn "${molName}"\r\n`;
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
    const paramTypeByKey = new Map(
      selectedTemplate.params.map((p) => [p.key, p.param_type]),
    );
    return selectedTemplate.command_template.map((cmd) =>
      cmd.replace(/\{([A-Za-z0-9_]+)\}/g, (_match, key: string) => {
        const val = paramValues[key] ?? '';
        if (
          paramTypeByKey.get(key) === 'select' &&
          val.includes(':')
        ) {
          return val.split(':')[0];
        }
        return val;
      }),
    );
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
      setRawGeneratedFiles(res.generated_files || []);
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
    <div className="space-y-3">
      <CapabilityNotice
        inspection={inspection}
        needs={['advanced']}
        title="当前文件不含完整波函数：Multiwfn 多数高级菜单功能需要 .fchk/.wfn/.molden 等波函数文件"
      />
      <ResizableSplitPane
        storageKey="all_menus_main"
        defaultSplit={33}
        left={
          <ResizablePanel
            storageKey="all_menus_catalog"
            defaultHeight={680}
            minHeight={260}
            header={
              <div className="flex items-center justify-between w-full gap-2 text-xs font-bold text-slate-200">
                <span>Multiwfn 3.8 功能目录</span>
                <span className="text-[10.5px] font-mono text-slate-400">
                  {categories.reduce((acc, c) => acc + c.items.length, 0)} 项
                </span>
              </div>
            }
            bodyClassName="p-3 flex flex-col gap-2.5 h-full"
          >
            <div className="relative shrink-0">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="过滤 Multiwfn 功能 (如 电荷/ELF/AIM/NCI)..."
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-8 pr-3 py-2 text-xs text-slate-100"
              />
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-1">
          {/* Custom Templates Section */}
          <div className="space-y-1 pb-2 border-b border-slate-800/80">
            <div className="flex items-center justify-between text-[11px] font-bold text-amber-400 px-1 gap-1">
              <span className="flex items-center gap-1">
                <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                <span>我的自定义模板 ({customTemplates.length})</span>
              </span>
              <div className="flex items-center gap-1">
                {customTemplates.length > 0 && (
                  <button
                    type="button"
                    onClick={handleExportCustomTemplatesJson}
                    title="导出全部自定义模板为 .json 分享包"
                    className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] text-amber-200 hover:border-amber-400 cursor-pointer"
                  >
                    导出JSON
                  </button>
                )}
                <label
                  title="从 .json 模板包导入自定义命令流"
                  className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] text-sky-200 hover:border-sky-400 cursor-pointer"
                >
                  导入JSON
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={handleImportCustomTemplatesJson}
                    className="hidden"
                  />
                </label>
              </div>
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
          </ResizablePanel>
        }
        right={
          <div className="space-y-4 min-w-0">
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

          {/* Mode Switcher: Live Interactive Multiwfn Terminal vs Batch Script Runner */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
            <div className="inline-flex rounded-xl bg-slate-950 border border-slate-800 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setConsoleMode('interactive')}
                className={`px-3 py-1.5 rounded-lg font-semibold transition cursor-pointer ${
                  consoleMode === 'interactive'
                    ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                交互式 Multiwfn 原生终端 (自由操控)
              </button>
              <button
                type="button"
                onClick={() => setConsoleMode('batch')}
                className={`px-3 py-1.5 rounded-lg font-semibold transition cursor-pointer ${
                  consoleMode === 'batch'
                    ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                批处理命令脚本模式
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                disabled={intBusy || !inspection}
                onClick={() => startInteractive(true)}
                className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                title="自动执行当前模板前置步骤并停留在子菜单中，随后由您自由键入任意后续指令或导出文件！"
              >
                {intBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Terminal className="w-3.5 h-3.5" />}
                <span>以当前模板进入交互窗口</span>
              </button>
              <button
                type="button"
                disabled={intBusy || !inspection}
                onClick={() => startInteractive(false)}
                className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-sky-200 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                打开空白主菜单
              </button>
            </div>
          </div>

          {consoleMode === 'interactive' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full font-mono ${
                      intAlive
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35'
                        : 'bg-slate-800 text-slate-400 border border-slate-700'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${intAlive ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
                    <span>{intAlive ? `交互会话运行中 (${intSessionId})` : intSessionId ? '会话已结束（产出文件仍可下载）' : '尚未启动交互会话'}</span>
                  </span>
                  {intHistory.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCustomCmdText([...intHistory, 'q'].join('\n'));
                        setSaveModalOpen(true);
                      }}
                      className="px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-400/35 text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                    >
                      将本次操作 ({intHistory.length} 步) 存为自定义模板
                    </button>
                  )}
                </div>

                {intAlive && (
                  <button
                    type="button"
                    onClick={stopInteractive}
                    className="px-2.5 py-0.5 rounded-lg bg-rose-600/80 hover:bg-rose-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>结束会话</span>
                  </button>
                )}
              </div>

              {/* Live Multiwfn Terminal Screen */}
              <pre
                ref={intPreRef}
                className="min-h-[180px] h-[340px] max-h-[75vh] resize-y overflow-auto rounded-xl bg-[#05080f] border border-slate-800 p-3.5 text-xs font-mono text-emerald-100/90 whitespace-pre-wrap leading-relaxed"
              >
                {intOutput ||
                  '点击上方「以当前模板进入交互窗口」或「打开空白主菜单」，即可在 WaveCraft 内实时操作原版 Multiwfn 命令行窗口。\n\n• 可先选左侧任意模板自动进入对应子菜单，再自由键入任意后续指令（如修改参数、导出 Cube/TXT/XYZ/WFN）；\n• Multiwfn 运行期间生成的所有文件将自动出现在下方「实时产出文件区」，支持一键下载或保存到本地目录！'}
              </pre>

              {/* Interactive Keyboard Input + Quick Shortcut Keys */}
              <div className="space-y-2">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendInteractiveLine();
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    value={intInput}
                    onChange={(e) => setIntInput(e.target.value)}
                    disabled={!intAlive}
                    placeholder={
                      intAlive
                        ? '输入 Multiwfn 菜单数字/指令后按 Enter 发送（留空直接按 Enter 表示回车默认）...'
                        : '请先点击上方按钮启动 Multiwfn 交互会话...'
                    }
                    className="flex-1 bg-slate-950 border border-slate-700 focus:border-emerald-400 rounded-xl px-3 py-2 text-xs font-mono text-emerald-200 disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={!intAlive}
                    className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>发送</span>
                  </button>
                </form>

                {intAlive && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-slate-500">快捷指令:</span>
                    {[
                      { label: 'Enter (默认)', cmd: '' },
                      { label: '0 返回上级', cmd: '0' },
                      { label: '-10 回主菜单', cmd: '-10' },
                      { label: 'y (确认)', cmd: 'y' },
                      { label: 'n (否)', cmd: 'n' },
                      { label: '2 导出/保存', cmd: '2' },
                      { label: 'q 安全退出', cmd: 'q' },
                    ].map((btn) => (
                      <button
                        key={btn.label}
                        type="button"
                        onClick={() => sendInteractiveLine(btn.cmd)}
                        className="px-2 py-0.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-emerald-200 font-mono cursor-pointer"
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Live Generated Files Panel for Interactive Session */}
              <div className="p-3 rounded-xl bg-slate-950/90 border border-slate-800 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-cyan-300 flex items-center gap-1.5">
                    <FolderOutput className="w-3.5 h-3.5" />
                    <span>本次交互实时生成的 Multiwfn 文件 ({intFiles.length})</span>
                  </span>
                  {intFiles.length > 0 && (
                    <div className="flex items-center gap-1.5">
                      <input
                        value={intExportDir}
                        onChange={(e) => setIntExportDir(e.target.value)}
                        placeholder="导出目标目录"
                        className="w-48 bg-slate-900 border border-slate-700 rounded-lg px-2 py-0.5 text-[11px] font-mono text-slate-200"
                      />
                      <button
                        type="button"
                        onClick={handleExportInteractiveFiles}
                        className="px-2.5 py-0.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 text-[11px] font-semibold cursor-pointer"
                      >
                        全部保存到目录
                      </button>
                    </div>
                  )}
                </div>
                {intFiles.length === 0 ? (
                  <div className="text-[11px] text-slate-500">
                    在交互窗口中执行任意导出指令（如导出 .cub / .txt / .chg / .xyz / .wfn）后，生成的文件将自动显示于此并支持一键下载。
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {intFiles.map((f) => (
                      <a
                        key={f.path}
                        href={api.downloadUrl(f.path)}
                        download={f.name}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-xs font-mono text-emerald-200"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{f.name}</span>
                        <span className="text-[10px] text-slate-400">
                          ({(f.size_bytes / 1024).toFixed(1)} KB)
                        </span>
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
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

              <div className="md:col-span-8 space-y-2">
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
                {rawGeneratedFiles.length > 0 && (
                  <div className="p-2.5 rounded-xl bg-slate-950/90 border border-slate-800 flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-[11px] text-cyan-300 font-semibold">本次产出文件:</span>
                    {rawGeneratedFiles.map((fp) => {
                      const fname = fp.split(/[\\/]/).pop() || fp;
                      return (
                        <a
                          key={fp}
                          href={api.downloadUrl(fp)}
                          download={fname}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 font-mono text-[11px] text-emerald-200"
                        >
                          <Download className="w-3 h-3" />
                          <span>{fname}</span>
                        </a>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Fullscreen Terminal Modal */}
          {isTerminalMaximized && (
            <div className="fixed inset-0 z-50 bg-[#070b12] p-6 flex flex-col">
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
          <div className="min-h-[140px] max-h-[70vh] resize-y overflow-y-auto space-y-1.5">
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
        }
      />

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

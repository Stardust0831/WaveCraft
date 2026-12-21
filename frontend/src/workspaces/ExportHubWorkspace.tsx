import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownUp,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  DownloadCloud,
  FileBox,
  FileCode,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  History,
  Info,
  Loader2,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Sparkles,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  ArchiveExportRecord,
  ExistingArchiveItem,
  GeneratedFileInfo,
  MoleculeInspection,
  ReusedAnalysisPayload,
  TaskRecord,
} from '../types/quantum';

function formatShortTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 19).replace('T', ' ');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}:${ss}`;
}

interface ExportHubWorkspaceProps {
  inspection: MoleculeInspection | null;
  tasks?: TaskRecord[];
  onReuseAnalysis?: (payload: ReusedAnalysisPayload) => void;
}

function buildDeterministicScientificReport(
  inspection: MoleculeInspection,
  artifacts: GeneratedFileInfo[],
  tasks: TaskRecord[]
): string {
  const s = inspection.summary;
  const now = new Date().toLocaleString();
  const lines: string[] = [
    `# ${inspection.file_name} 量子化学定量分析报告`,
    '',
    '> 本报告由 WaveCraft 本地离线引擎基于真实 Multiwfn 3.8 计算结果自动汇总生成（无需外部 AI API 即可生成完整量化摘要；如需 AI 文献级润色解读，可在「AI 量子智能体」中配置 API / 本地 Ollama / Prompt 接力）。',
    '',
    '## 1. 分子体系与波函数概览',
    '',
    '| 属性 | 数值 |',
    '| :--- | ---: |',
    `| 源文件 | \`${inspection.file_name}\` |`,
    `| 绝对路径 | \`${inspection.file_path}\` |`,
    `| 分子式 | ${s.formula || '—'} |`,
    `| 点群对称性 | ${s.point_group || '—'} |`,
    `| 原子数 / 共价键数 | ${inspection.atoms.length} / ${inspection.bonds.length} |`,
    `| 基函数数 / 电子数 | ${s.num_basis_functions ?? '—'} / ${s.num_electrons ?? '—'} |`,
    `| 总能量 (Hartree) | ${s.total_energy_hartree != null ? s.total_energy_hartree.toFixed(6) : '—'} |`,
    `| HOMO 轨道与能量 | ${s.homo_index ? `#${s.homo_index}` : '—'} (${s.homo_energy_ev != null ? `${s.homo_energy_ev.toFixed(4)} eV` : '—'}) |`,
    `| LUMO 轨道与能量 | ${s.lumo_index ? `#${s.lumo_index}` : '—'} (${s.lumo_energy_ev != null ? `${s.lumo_energy_ev.toFixed(4)} eV` : '—'}) |`,
    `| HOMO-LUMO 带隙 (Eg) | ${s.homo_lumo_gap_ev != null ? `${s.homo_lumo_gap_ev.toFixed(4)} eV` : '—'} |`,
    `| 导出时间 | ${now} |`,
    '',
  ];

  // Frontier orbitals table (HOMO-4 .. LUMO+4)
  if (inspection.orbitals.length > 0 && s.homo_index) {
    const frontier = inspection.orbitals.filter(
      (o) => o.index >= Math.max(1, s.homo_index! - 4) && o.index <= s.homo_index! + 5
    );
    if (frontier.length > 0) {
      lines.push('## 2. 前线分子轨道能级表 (HOMO-4 ~ LUMO+4)', '');
      lines.push('| MO 序号 | 标识 | 自旋 | 能量 (Hartree) | 能量 (eV) | 占据数 |');
      lines.push('| :---: | :---: | :---: | ---: | ---: | ---: |');
      for (const o of frontier) {
        lines.push(
          `| #${o.index} | ${o.label || '—'} | ${o.spin_type || 'Alpha'} | ${o.energy_hartree.toFixed(6)} | ${o.energy_ev.toFixed(4)} | ${o.occupancy.toFixed(2)} |`
        );
      }
      lines.push('');
    }
  }

  // Executed Multiwfn tasks audit
  if (tasks.length > 0) {
    lines.push('## 3. 本次会话已执行的 Multiwfn 计算记录', '');
    lines.push('| 任务名称 | 状态 | 耗时 | 产出文件数 |');
    lines.push('| :--- | :---: | ---: | ---: |');
    for (const t of tasks.slice(0, 20)) {
      const dur = t.duration_ms != null ? `${(t.duration_ms / 1000).toFixed(2)}s` : '—';
      lines.push(`| ${t.name} | ${t.status} | ${dur} | ${t.generated_files.length} |`);
    }
    lines.push('');
  }

  // Generated raw Multiwfn files list
  if (artifacts.length > 0) {
    lines.push('## 4. Multiwfn 计算生成的原始数据文件清单', '');
    for (const f of artifacts) {
      lines.push(`- **${f.name}** (${(f.size_bytes / 1024).toFixed(1)} KB) — 来源：${f.task_name}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function buildXyzFromInspection(inspection: MoleculeInspection): string {
  return (
    [
      String(inspection.atoms.length),
      `${inspection.file_name} exported by WaveCraft (Angstrom)`,
      ...inspection.atoms.map(
        (a) =>
          `${a.symbol.padEnd(4, ' ')} ${a.x.toFixed(6).padStart(13, ' ')} ${a.y.toFixed(6).padStart(13, ' ')} ${a.z.toFixed(6).padStart(13, ' ')}`
      ),
    ].join('\n') + '\n'
  );
}

export const ExportHubWorkspace: React.FC<ExportHubWorkspaceProps> = ({
  inspection,
  tasks = [],
  onReuseAnalysis,
}) => {
  const defaultDir = useMemo(() => {
    if (!inspection?.file_path) return './wavecraft_exports';
    const lastSlash = Math.max(
      inspection.file_path.lastIndexOf('\\'),
      inspection.file_path.lastIndexOf('/')
    );
    return lastSlash !== -1
      ? inspection.file_path.substring(0, lastSlash)
      : './wavecraft_exports';
  }, [inspection?.file_path]);

  const [targetDir, setTargetDir] = useState(defaultDir);
  useEffect(() => {
    setTargetDir(defaultDir);
  }, [defaultDir]);

  const [exportXyz, setExportXyz] = useState(true);
  const [exportLog, setExportLog] = useState(true);
  const [exportReport, setExportReport] = useState(true);

  const [artifacts, setArtifacts] = useState<GeneratedFileInfo[]>([]);
  const [selectedArtifacts, setSelectedArtifacts] = useState<Set<string>>(new Set());
  const [loadingArtifacts, setLoadingArtifacts] = useState(false);
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');
  const [moleculeFilter, setMoleculeFilter] = useState<string>('ALL');

  const [archiveHistory, setArchiveHistory] = useState<ArchiveExportRecord[]>([]);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [expandedSnapId, setExpandedSnapId] = useState<string | null>(null);
  const [hideRolledBack, setHideRolledBack] = useState(false);

  const [existingItems, setExistingItems] = useState<ExistingArchiveItem[]>([]);
  const [scanningExisting, setScanningExisting] = useState(false);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [browsingFolder, setBrowsingFolder] = useState(false);

  const [busy, setBusy] = useState(false);
  const [resultMessage, setResultMessage] = useState<string | null>(null);
  const [filesWritten, setFilesWritten] = useState<string[]>([]);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  const handleBrowseTargetDir = async () => {
    setBrowsingFolder(true);
    try {
      const res = await api.openNativeFolderDialog();
      if (!res.cancelled && res.dir_path) {
        setTargetDir(res.dir_path);
      }
    } catch (e: any) {
      setResultMessage(`打开目录选择窗口失败: ${e.message}`);
    } finally {
      setBrowsingFolder(false);
    }
  };

  const handleScanExisting = async (dirToScan?: string) => {
    const dir = (dirToScan ?? targetDir).trim();
    if (!dir) return;
    setScanningExisting(true);
    setScanNotice(null);
    try {
      const res = await api.scanExistingArchiveDir(dir);
      setExistingItems(res.items || []);
      setScanNotice(
        res.count > 0
          ? `已从目录发现 ${res.count} 个已有分析产物（可直接载入复用，避免重复调用 Multiwfn 计算）`
          : '该目录暂未发现可复用的 WaveCraft 分析产物（.json / .csv / .cub / .xyz / .report.md）'
      );
    } catch (e: any) {
      setExistingItems([]);
      setScanNotice(`扫描失败: ${e.message}`);
    } finally {
      setScanningExisting(false);
    }
  };

  const visibleArchiveHistory = useMemo(() => {
    if (!hideRolledBack) return archiveHistory;
    return archiveHistory.filter((r) => !r.rolled_back);
  }, [archiveHistory, hideRolledBack]);

  const rolledBackCount = useMemo(
    () => archiveHistory.filter((r) => r.rolled_back).length,
    [archiveHistory]
  );

  const refreshArchiveHistory = useCallback(async () => {
    try {
      const res = await api.getArchiveHistory();
      setArchiveHistory(res.history || []);
    } catch {
      // ignore
    }
  }, []);

  const refreshArtifacts = useCallback(async () => {
    setLoadingArtifacts(true);
    try {
      const res = await api.listSessionArtifacts();
      setArtifacts(res.files || []);
      setSelectedArtifacts(new Set((res.files || []).map((f) => f.path)));
    } catch {
      // ignore
    } finally {
      setLoadingArtifacts(false);
    }
    refreshArchiveHistory();
  }, [refreshArchiveHistory]);

  useEffect(() => {
    refreshArtifacts();
  }, [refreshArtifacts, tasks.length]);

  const moleculeOptions = useMemo(() => {
    const set = new Set<string>();
    for (const a of artifacts) {
      if (a.molecule_name) set.add(a.molecule_name);
    }
    return Array.from(set);
  }, [artifacts]);

  const displayedArtifacts = useMemo(() => {
    const filtered =
      moleculeFilter === 'ALL'
        ? artifacts
        : artifacts.filter((a) => (a.molecule_name || '') === moleculeFilter);
    return [...filtered].sort((a, b) => {
      const ta = a.created_at || '';
      const tb = b.created_at || '';
      const cmp = sortOrder === 'newest' ? tb.localeCompare(ta) : ta.localeCompare(tb);
      return cmp !== 0 ? cmp : a.name.localeCompare(b.name);
    });
  }, [artifacts, moleculeFilter, sortOrder]);

  const handleRollbackArchive = async (snapshotId: string) => {
    setRollingBackId(snapshotId);
    try {
      const res = await api.rollbackArchiveExport(snapshotId);
      setResultMessage(res.message);
      await refreshArchiveHistory();
    } catch (e: any) {
      setResultMessage(`回滚失败: ${e.message}`);
    } finally {
      setRollingBackId(null);
    }
  };

  const toggleArtifact = (path: string) => {
    setSelectedArtifacts((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleExport = async () => {
    if (!inspection) return;
    setBusy(true);
    setResultMessage(null);
    setFilesWritten([]);

    try {
      const reportMd = buildDeterministicScientificReport(inspection, artifacts, tasks);
      const res = await api.exportSave({
        file_path: inspection.file_path,
        target_dir: targetDir || undefined,
        export_csv: false,
        export_obj: false,
        export_cubes: false,
        export_log: exportLog,
        export_report: exportReport,
        export_xyz: exportXyz,
        xyz_content: exportXyz ? buildXyzFromInspection(inspection) : undefined,
        artifact_paths: Array.from(selectedArtifacts),
        log_content: inspection.raw_output,
        report_markdown: reportMd,
      });

      setResultMessage(res.message);
      setFilesWritten(res.files_written);
      await refreshArchiveHistory();
    } catch (e: any) {
      setResultMessage(`导出失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const copyPath = (path: string, idx: number) => {
    navigator.clipboard.writeText(path);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 2000);
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 bg-gradient-to-r from-slate-950 via-sky-950/20 to-slate-950 border-sky-500/20">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-400 to-cyan-600 flex items-center justify-center text-slate-950 font-bold shadow-lg shadow-emerald-500/25">
            <DownloadCloud className="w-6 h-6 text-slate-950" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-100 flex items-center gap-2 flex-wrap">
              <span>全量产物导出与本地归档中心</span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono">
                零遗漏归档 · 自动汇集全部 Multiwfn 产出文件
              </span>
            </h2>
            <p className="text-xs text-slate-300 mt-0.5">
              自动追踪本次会话全部计算模块产物（含平面性 MPP/SDP、电偶极/多极矩、电荷、键级、轨道成分、DOS、光谱、ESP、AIM、芳香性、弱相互作用及交互终端文件），按时间排序并支持导出批次记录与一键回滚
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={refreshArtifacts}
          className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 hover:border-sky-400 text-xs text-sky-300 flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingArtifacts ? 'animate-spin' : ''}`} />
          <span>刷新产出清单 ({artifacts.length})</span>
        </button>
      </div>

      {/* Directory Configuration Card */}
      <div className="glass-panel rounded-2xl p-4 space-y-3">
        <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
          <Folder className="w-3.5 h-3.5 text-sky-400" />
          <span>导出存储路径设置</span>
        </h3>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400 gap-2 flex-wrap">
            <span>当前分析分子绝对路径:</span>
            <span className="font-mono text-slate-300 truncate max-w-xl">
              {inspection?.file_path || '未选择分子文件'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              value={targetDir}
              onChange={(e) => setTargetDir(e.target.value)}
              placeholder="请输入导出目录 (如 ./wavecraft_exports 或 /path/to/exports)"
              className="flex-1 min-w-[220px] bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs font-mono text-slate-200 placeholder-slate-600 focus:outline-none focus:border-sky-500/60"
            />
            <button
              type="button"
              onClick={handleBrowseTargetDir}
              disabled={browsingFolder}
              className="px-3 py-2.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-xs text-sky-200 transition cursor-pointer shrink-0 font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              {browsingFolder ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderOpen className="w-3.5 h-3.5" />}
              <span>浏览目录</span>
            </button>
            <button
              type="button"
              onClick={() => handleScanExisting()}
              disabled={scanningExisting || !targetDir.trim()}
              className="px-3 py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/40 text-xs text-emerald-200 transition cursor-pointer shrink-0 font-semibold flex items-center gap-1.5 disabled:opacity-50"
              title="扫描该目录中已有的计算结果，跳过重复 Multiwfn 计算直接复用"
            >
              {scanningExisting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanSearch className="w-3.5 h-3.5" />}
              <span>扫描并复用已有结果</span>
            </button>
            <button
              type="button"
              onClick={() => setTargetDir(defaultDir)}
              className="px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-300 hover:text-white transition cursor-pointer shrink-0 font-medium"
            >
              恢复分子同目录
            </button>
          </div>
          {scanNotice && (
            <div className="px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200">
              {scanNotice}
            </div>
          )}
          {existingItems.length > 0 && (
            <div className="space-y-1.5 pt-1 min-h-[100px] max-h-[45vh] resize-y overflow-y-auto pr-1">
              {existingItems.map((item) => {
                const canReuseToUi =
                  item.reusable_json &&
                  (item.kind === 'planarity_json' ||
                    item.kind === 'multipole_json' ||
                    item.kind === 'fragment_dipole_json' ||
                    item.kind === 'esp_surface_json' ||
                    item.kind === 'aim_json');
                return (
                  <div
                    key={item.path}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/85 border border-slate-800 text-xs"
                  >
                    <div className="min-w-0 flex-1 flex items-center gap-2 flex-wrap">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span className="font-mono text-slate-100 truncate">{item.name}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-cyan-300 font-mono shrink-0">
                        {item.kind}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400 shrink-0">
                        {(item.size_bytes / 1024).toFixed(1)} KB
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {canReuseToUi && onReuseAnalysis && (
                        <button
                          type="button"
                          onClick={() =>
                            onReuseAnalysis({
                              kind: item.kind as ReusedAnalysisPayload['kind'],
                              source_path: item.path,
                              source_name: item.name,
                              data: item.reusable_json!,
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 text-[11px] font-semibold cursor-pointer"
                        >
                          载入复用（免重算）
                        </button>
                      )}
                      <a
                        href={api.downloadUrl(item.path)}
                        download={item.name}
                        className="px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-[11px] flex items-center gap-1"
                      >
                        <Download className="w-3 h-3" />
                        <span>下载</span>
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Built-in Core Exports */}
      <div className="glass-panel rounded-2xl p-4 space-y-3">
        <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
          <FileCode className="w-3.5 h-3.5 text-indigo-400" />
          <span>基础分析报告与结构导出</span>
        </h3>
        <p className="text-[11px] text-slate-400">3D 视口 → 出版出图 → 交互式 3D HTML</p>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-950/80 border border-slate-800 cursor-pointer hover:border-slate-700 transition">
            <input
              type="checkbox"
              checked={exportReport}
              onChange={(e) => setExportReport(e.target.checked)}
              className="mt-0.5 accent-sky-400"
            />
            <div>
              <div className="font-semibold text-slate-200 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-rose-400" />
                <span>离线量化分析完整报告 (.md)</span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                无需配置 AI API！自动汇总能量、HOMO/LUMO/带隙、前线轨道表、任务记录与全部产出清单
              </p>
            </div>
          </label>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-950/80 border border-slate-800 cursor-pointer hover:border-slate-700 transition">
            <input
              type="checkbox"
              checked={exportXyz}
              onChange={(e) => setExportXyz(e.target.checked)}
              className="mt-0.5 accent-sky-400"
            />
            <div>
              <div className="font-semibold text-slate-200 flex items-center gap-1.5">
                <FileBox className="w-3.5 h-3.5 text-cyan-400" />
                <span>标准笛卡尔坐标文件 (.xyz)</span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                导出当前分子全部 {inspection?.atoms.length || 0} 个原子精确坐标（Å）
              </p>
            </div>
          </label>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-950/80 border border-slate-800 cursor-pointer hover:border-slate-700 transition">
            <input
              type="checkbox"
              checked={exportLog}
              onChange={(e) => setExportLog(e.target.checked)}
              className="mt-0.5 accent-sky-400"
            />
            <div>
              <div className="font-semibold text-slate-200 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-amber-400" />
                <span>Multiwfn 原始终端日志 (.log)</span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                保存波函数解析完整标准输出，便于论文溯源与复核
              </p>
            </div>
          </label>
        </div>
      </div>

      {/* All Real Multiwfn Generated Artifacts from This Session */}
      <div className="glass-panel rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
            <HardDrive className="w-3.5 h-3.5 text-violet-400" />
            <span>
              本次会话 Multiwfn 已生成的全部计算文件 ({selectedArtifacts.size}/{artifacts.length} 已选)
            </span>
          </h3>
          {artifacts.length > 0 && (
            <div className="flex items-center gap-2 text-[11px] flex-wrap">
              {moleculeOptions.length > 1 && (
                <select
                  value={moleculeFilter}
                  onChange={(e) => setMoleculeFilter(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-200 focus:outline-none focus:border-sky-500"
                >
                  <option value="ALL">全部体系 ({artifacts.length})</option>
                  {moleculeOptions.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))}
                className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 hover:border-sky-500/60 flex items-center gap-1 cursor-pointer"
                title="按计算生成时间排序"
              >
                <ArrowDownUp className="w-3 h-3 text-sky-400" />
                <span>{sortOrder === 'newest' ? '时间：最新优先' : '时间：最早优先'}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setSelectedArtifacts(new Set(displayedArtifacts.map((a) => a.path)))
                }
                className="text-sky-300 hover:underline cursor-pointer"
              >
                全选当前
              </button>
              <button
                type="button"
                onClick={() => setSelectedArtifacts(new Set())}
                className="text-slate-400 hover:underline cursor-pointer"
              >
                全不选
              </button>
            </div>
          )}
        </div>

        {displayedArtifacts.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-400 border border-dashed border-slate-700 rounded-xl">
            当前会话尚未产生可归档计算文件。执行任意分析模块（平面性 MPP/SDP、电偶极/多极矩、电荷、键级、轨道、DOS、光谱、弱相互作用、AIM、ESP 等）后，系统会自动将结构化 CSV/JSON 与 Multiwfn 原始文件同步汇总于此。
          </div>
        ) : (
          <div className="min-h-[180px] max-h-[70vh] resize-y overflow-y-auto space-y-1.5 pr-1">
            {displayedArtifacts.map((art) => {
              const checked = selectedArtifacts.has(art.path);
              return (
                <div
                  key={art.path}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs transition ${
                    checked
                      ? 'bg-sky-500/12 border-sky-500/40 text-slate-100'
                      : 'bg-slate-950/80 border-slate-800 text-slate-300'
                  }`}
                >
                  <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer flex-wrap">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleArtifact(art.path)}
                      className="accent-sky-400 shrink-0"
                    />
                    <FileSpreadsheet className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    <span className="font-mono font-semibold truncate">{art.name}</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-sky-300 shrink-0">
                      {art.task_name}
                    </span>
                    {art.molecule_name && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-200 font-mono shrink-0">
                        {art.molecule_name}
                      </span>
                    )}
                    {art.created_at && (
                      <span className="text-[10px] text-slate-400 font-mono flex items-center gap-1 shrink-0">
                        <Clock className="w-2.5 h-2.5" />
                        {formatShortTime(art.created_at)}
                      </span>
                    )}
                  </label>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] font-mono text-slate-300">
                      {art.size_bytes >= 1024 * 1024
                        ? `${(art.size_bytes / (1024 * 1024)).toFixed(2)} MB`
                        : `${(art.size_bytes / 1024).toFixed(1)} KB`}
                    </span>
                    <a
                      href={api.downloadUrl(art.path)}
                      download={art.name}
                      className="px-2 py-0.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 text-[11px] flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      <span>下载</span>
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="pt-2 flex items-center justify-end">
          <button
            disabled={busy || !inspection}
            onClick={handleExport}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 text-slate-950 font-bold text-xs flex items-center gap-2 cursor-pointer disabled:opacity-50 shadow-lg shadow-emerald-500/20 hover:brightness-110 transition"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <DownloadCloud className="w-4 h-4" />}
            <span>
              一键归档已选全部文件至本地目录 ({selectedArtifacts.size + (exportReport ? 1 : 0) + (exportXyz ? 1 : 0) + (exportLog ? 1 : 0)} 项)
            </span>
          </button>
        </div>
      </div>

      {/* Export Result Notification & Files List */}
      {resultMessage && (
        <div className="glass-panel rounded-2xl p-4 space-y-3 border-emerald-500/30">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
            <CheckCircle2 className="w-4 h-4" />
            <span>{resultMessage}</span>
          </div>

          {filesWritten.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <span className="text-[11px] text-slate-400 font-semibold">已写入磁盘的完整文件列表:</span>
              <div className="space-y-1">
                {filesWritten.map((filePath, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-950 border border-slate-800 font-mono text-[11px] text-slate-200"
                  >
                    <span className="truncate">{filePath}</span>
                    <button
                      onClick={() => copyPath(filePath, idx)}
                      className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-[10px] text-slate-400 hover:text-white transition cursor-pointer flex items-center gap-1 shrink-0"
                    >
                      {copiedIdx === idx ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedIdx === idx ? '已复制' : '复制路径'}</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      {/* Persistent Archive Export History & One-Click Rollback */}
      <div className="glass-panel rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-amber-400" />
            <span>
              本地归档历史记录与一键回滚 ({visibleArchiveHistory.length}/{archiveHistory.length} 批次)
            </span>
          </h3>
          <div className="flex items-center gap-2 flex-wrap">
            {rolledBackCount > 0 && (
              <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer px-2 py-0.5 rounded-lg bg-slate-900 border border-slate-700">
                <input
                  type="checkbox"
                  checked={hideRolledBack}
                  onChange={(e) => setHideRolledBack(e.target.checked)}
                  className="accent-amber-400"
                />
                <span>隐藏已回滚记录 ({rolledBackCount})</span>
              </label>
            )}
          </div>
        </div>

        <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-slate-900/70 border border-slate-800 text-[11px] text-slate-300 leading-relaxed">
          <Info className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
          <span>
            <b className="text-slate-100">回滚与复用说明：</b>
            「回滚此次归档」仅<b className="text-amber-300">撤销该批次写入到导出目录的文件并恢复被覆盖前的旧文件</b>（保护磁盘不被误覆盖），不会删除源波函数；如需直接读取目录中已经算好的 <span className="font-mono text-cyan-300">MPP/SDP、偶极矩、AIM、ESP</span> 结果以避免重复计算，请使用上方「<b className="text-emerald-300">扫描并复用已有结果</b>」。
          </span>
        </div>

        {visibleArchiveHistory.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-400 border border-dashed border-slate-700 rounded-xl">
            {archiveHistory.length === 0
              ? '暂无归档批次记录。点击上方「一键归档」后，系统会持久化保存完整操作日志与覆盖前备份快照。'
              : '所有记录均已回滚并被当前筛选隐藏，取消勾选上方「隐藏已回滚记录」即可查看。'}
          </div>
        ) : (
          <div className="space-y-2 min-h-[180px] max-h-[70vh] resize-y overflow-y-auto pr-1">
            {visibleArchiveHistory.map((rec) => {
              const isExpanded = expandedSnapId === rec.snapshot_id;
              return (
                <div
                  key={rec.snapshot_id}
                  className={`rounded-xl border p-3 text-xs space-y-2 ${
                    rec.rolled_back
                      ? 'bg-slate-950/60 border-slate-800 text-slate-400'
                      : 'bg-slate-950/90 border-slate-700/80 text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-[11px] text-sky-300 font-semibold">
                        {formatShortTime(rec.timestamp)}
                      </span>
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300">
                        {rec.snapshot_id}
                      </span>
                      <span className="text-[11px] font-semibold text-indigo-200">
                        {rec.molecule_name}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        写入 {rec.files_written.length} 项
                        {rec.overwritten_backups.length > 0
                          ? `（备份 ${rec.overwritten_backups.length} 个旧文件）`
                          : ''}
                      </span>
                      {rec.rolled_back && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300">
                          已回滚 {rec.rolled_back_at ? formatShortTime(rec.rolled_back_at) : ''}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSnapId(isExpanded ? null : rec.snapshot_id)
                        }
                        className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-[11px] text-slate-300 hover:text-white cursor-pointer"
                      >
                        {isExpanded ? '收起明细' : '查看明细'}
                      </button>
                      {!rec.rolled_back && (
                        <button
                          type="button"
                          disabled={rollingBackId === rec.snapshot_id}
                          onClick={() => handleRollbackArchive(rec.snapshot_id)}
                          className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-[11px] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          {rollingBackId === rec.snapshot_id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RotateCcw className="w-3 h-3" />
                          )}
                          <span>回滚此次归档</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 truncate">
                    目录：{rec.target_dir}
                  </div>
                  {isExpanded && (
                    <div className="pt-1 border-t border-slate-800 space-y-1">
                      {rec.files_written.map((fp, i) => (
                        <div key={i} className="font-mono text-[11px] text-slate-300 truncate">
                          • {fp}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

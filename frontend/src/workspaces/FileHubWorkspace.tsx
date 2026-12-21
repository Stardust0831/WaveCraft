import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Database,
  Download,
  ExternalLink,
  FileCode2,
  FolderOpen,
  History,
  Loader2,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import type {
  ExampleFileInfo,
  HealthInfo,
  MoleculeInspection,
  MultiwfnAutodetectResult,
  WaveCraftConfig,
} from '../types/quantum';
import { Molecule3DCanvas } from '../components/Molecule3DCanvas';
import { ResizableSplitPane } from '../components/ResizableSplitPane';
import { ResizablePanel } from '../components/ResizablePanel';
import { api } from '../api/client';
import { buildCapabilitySummary } from '../utils/formatCapabilities';

interface FileHubWorkspaceProps {
  health: HealthInfo | null;
  config: WaveCraftConfig | null;
  examples: ExampleFileInfo[];
  inspection: MoleculeInspection | null;
  loading: boolean;
  onSelectFile: (path: string) => void;
  onUploadFile: (file: File) => void;
  onSaveConfig: (cfg: WaveCraftConfig) => Promise<void>;
  onRefreshEngineState?: () => Promise<void>;
}

export const FileHubWorkspace: React.FC<FileHubWorkspaceProps> = ({
  health,
  config,
  examples,
  inspection,
  loading,
  onSelectFile,
  onUploadFile,
  onSaveConfig,
  onRefreshEngineState,
}) => {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('ALL');
  const [manualPath, setManualPath] = useState('');
  const [mwfnPathInput, setMwfnPathInput] = useState(config?.multiwfn_path || '');
  const [threadsInput, setThreadsInput] = useState(config?.default_threads || 8);
  const [timeoutInput, setTimeoutInput] = useState(config?.multiwfn_timeout_secs ?? 0);
  const [savedNotice, setSavedNotice] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [autoDetectBusy, setAutoDetectBusy] = useState(false);
  const [autoDetectResult, setAutoDetectResult] =
    useState<MultiwfnAutodetectResult | null>(null);
  const [autoDetectError, setAutoDetectError] = useState<string | null>(null);
  const [copiedEnv, setCopiedEnv] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [showCapabilities, setShowCapabilities] = useState(false);
  const nativeFallbackInputRef = React.useRef<HTMLInputElement>(null);

  const envSnippetWin =
    '[Environment]::SetEnvironmentVariable("WAVECRAFT_MULTIWFN_PATH", "X:\\Multiwfn\\Multiwfn_3.8_bin_Win64\\Multiwfn.exe", "User")';
  const envSnippetUnix = 'export WAVECRAFT_MULTIWFN_PATH=/opt/Multiwfn/Multiwfn_noGUI';

  React.useEffect(() => {
    if (config) {
      setMwfnPathInput(config.multiwfn_path || '');
      setThreadsInput(config.default_threads || 8);
      setTimeoutInput(config.multiwfn_timeout_secs ?? 0);
    }
  }, [config]);

  const categories = useMemo(() => {
    const set = new Set<string>(['ALL']);
    for (const ex of examples) set.add(ex.category);
    return Array.from(set);
  }, [examples]);

  const filteredExamples = useMemo(() => {
    const q = search.trim().toLowerCase();
    return examples.filter((ex) => {
      const catOk = category === 'ALL' || ex.category === category;
      const qOk =
        !q ||
        ex.name.toLowerCase().includes(q) ||
        ex.relative_path.toLowerCase().includes(q) ||
        ex.extension.toLowerCase().includes(q);
      return catOk && qOk;
    });
  }, [examples, search, category]);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) onUploadFile(f);
  };

  const handleBrowseMultiwfn = async () => {
    try {
      const res = await api.openNativeFileDialog();
      if (!res.cancelled && res.file_path) {
        setMwfnPathInput(res.file_path);
      }
    } catch (e: any) {
      setAutoDetectError(e?.message || '打开系统文件选择框失败，请手动输入 Multiwfn 路径');
    }
  };

  const handleSaveSettings = async () => {
    if (!config) return;
    await onSaveConfig({
      ...config,
      multiwfn_path: mwfnPathInput.trim() || null,
      default_threads: Math.max(1, Number(threadsInput) || 8),
      multiwfn_timeout_secs: Math.max(0, Math.floor(Number(timeoutInput) || 0)),
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2500);
  };

  const handleAutodetect = async () => {
    setAutoDetectBusy(true);
    setAutoDetectError(null);
    try {
      const res = await api.autodetectMultiwfn({ apply: true });
      setAutoDetectResult(res);
      if (res.found && res.multiwfn_path) {
        setMwfnPathInput(res.multiwfn_path);
      }
      if (res.applied && onRefreshEngineState) {
        await onRefreshEngineState();
      }
    } catch (e: any) {
      setAutoDetectError(e?.message || '自动扫描 Multiwfn 失败，请检查后端日志或手动填写路径');
    } finally {
      setAutoDetectBusy(false);
    }
  };

  const handleCopyEnv = async () => {
    try {
      await navigator.clipboard.writeText(
        `# Windows PowerShell\n${envSnippetWin}\n\n# Linux / macOS\n${envSnippetUnix}`
      );
      setCopiedEnv(true);
      setTimeout(() => setCopiedEnv(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const s = inspection?.summary;
  const capabilitySummary = buildCapabilitySummary(inspection);
  const caps = capabilitySummary?.caps;
  const availableCount =
    capabilitySummary?.items.filter((it) => it.available).length ?? 0;
  const unavailableHints = Array.from(
    new Set(
      (capabilitySummary?.items || [])
        .filter((it) => !it.available && it.hint)
        .map((it) => it.hint as string)
    )
  );

  return (
    <div className="space-y-5">
      {/* Top KPI + Quick Drop Row */}
      <ResizableSplitPane
        storageKey="file_hub_main"
        defaultSplit={46}
        left={
          <ResizablePanel
            storageKey="file_hub_entry"
            defaultHeight={504}
            minHeight={280}
            header={
              <div className="flex items-center justify-between w-full gap-2">
                <div className="flex items-center gap-2">
                  <UploadCloud className="w-4 h-4 text-sky-400" />
                  <h2 className="text-sm font-bold text-slate-100">
                    波函数与量子化学文件入口
                  </h2>
                </div>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300">
                  13+ 格式支持
                </span>
              </div>
            }
            bodyClassName="p-4"
          >
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
              className={`space-y-3 transition ${
                dragOver ? 'rounded-xl ring-2 ring-sky-400 bg-sky-500/10 p-2' : ''
              }`}
            >
              <p className="text-xs text-slate-400 leading-relaxed">
                支持直接拖拽上传 <code className="text-sky-300">.fch / .fchk / .wfn / .wfx / .mwfn / .molden / .gbw / .chk / .pdb / .xyz / .cub / .cube / .out / .log / .gjf / .com</code>（其中 ORCA <code className="text-sky-300">.gbw</code> / Gaussian <code className="text-sky-300">.chk</code> 需在 Multiwfn 的 <code className="text-sky-300">settings.ini</code> 中配置 <code className="text-sky-300">orca_2mklpath=</code> / <code className="text-sky-300">formchkpath=</code>），或在下方示例库一键加载。
              </p>

              <label className="border-2 border-dashed border-slate-700 hover:border-sky-400/60 rounded-xl p-3.5 text-center cursor-pointer transition bg-slate-950/50 block">
                <input
                  ref={nativeFallbackInputRef}
                  type="file"
                  className="hidden"
                  accept=".fch,.fchk,.wfn,.wfx,.mwfn,.molden,.gbw,.chk,.pdb,.xyz,.cub,.cube,.out,.log,.gjf,.com,.mol,.cml"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) onUploadFile(f);
                    e.target.value = '';
                  }}
                />
                <Sparkles className="w-5 h-5 text-sky-400 mx-auto mb-1" />
                <div className="text-xs font-semibold text-slate-200">
                  点击选择或拖拽量子化学文件到此处
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  自动提取 3D 原子结构、成键拓扑、轨道能量与 HOMO-LUMO 能隙（支持超大文件流式传输）
                </div>
              </label>

              {/* Native Explorer Button for Zero-Copy Multi-GB instant loading */}
              <div className="space-y-1.5">
                <button
                  onClick={async () => {
                    setDialogError(null);
                    try {
                      const res = await api.openNativeFileDialog();
                      if (res.file_path && !res.cancelled) {
                        onSelectFile(res.file_path);
                      }
                    } catch (e: any) {
                      setDialogError(e?.message || '系统文件窗口繁忙，已自动切换为浏览器文件选择器');
                      nativeFallbackInputRef.current?.click();
                    }
                  }}
                  disabled={loading}
                  className="w-full py-2 px-3.5 rounded-xl bg-gradient-to-r from-sky-500/20 via-sky-400/20 to-cyan-500/20 hover:from-sky-500/30 hover:to-cyan-500/30 border border-sky-400/40 text-sky-200 text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer shadow-md shadow-sky-950/40"
                  title="调用系统资源管理器选择任意路径文件，无需网络上传，零拷贝即刻解析数GB大文件"
                >
                  <FolderOpen className="w-4 h-4 text-sky-400" />
                  <span>📁 浏览本地文件打开（零拷贝直读 · 支持几GB大型文件）</span>
                </button>
                {dialogError && (
                  <div className="text-[11px] text-amber-300 px-2">{dialogError}</div>
                )}
              </div>

              <div className="flex items-center gap-2 min-w-0">
                <input
                  type="text"
                  value={manualPath}
                  onChange={(e) => setManualPath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && manualPath.trim()) {
                      const p = manualPath.trim().replace(/^["']|["']$/g, '');
                      if (p) onSelectFile(p);
                    }
                  }}
                  placeholder="输入本地波函数路径 (如 /path/to/molecule.fchk 或 examples/CH3Cl.fchk)"
                  className="flex-1 min-w-0 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus:border-sky-500"
                />
                <button
                  disabled={loading || !manualPath.trim()}
                  onClick={() => {
                    const p = manualPath.trim().replace(/^["']|["']$/g, '');
                    if (p) onSelectFile(p);
                  }}
                  className="shrink-0 px-3.5 py-1.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  载入/解析
                </button>
              </div>

              {inspection?.file_path && (
                <div className="flex items-center gap-2 min-w-0 rounded-xl bg-slate-950/75 border border-slate-800/90 px-2.5 py-1.5 text-[11px]">
                  <span className="text-slate-400 shrink-0">当前文件:</span>
                  <input
                    type="text"
                    readOnly
                    value={inspection.file_path}
                    onFocus={(e) => e.currentTarget.select()}
                    title={inspection.file_path}
                    className="flex-1 min-w-0 bg-transparent font-mono text-sky-200 focus:outline-none select-all"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(inspection.file_path);
                        setCopiedPath(true);
                        setTimeout(() => setCopiedPath(false), 1800);
                      } catch {
                        // ignore clipboard failure
                      }
                    }}
                    className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
                    title="复制当前已载入文件的完整路径"
                  >
                    {copiedPath ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-300" />
                        <span className="text-emerald-300">已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>复制路径</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* Engine Config */}
              <div className="pt-3 border-t border-slate-800/80 space-y-2.5 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-300 flex items-center gap-1.5 whitespace-nowrap">
                    <Cpu className="w-3.5 h-3.5 text-cyan-400 shrink-0" /> Multiwfn 3.8 核心配置
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-[11px] whitespace-nowrap ${
                        health?.multiwfn_found ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {health?.multiwfn_found
                        ? `● 可执行文件已连接${health.multiwfn_version ? ` · ${health.multiwfn_version}` : ''}`
                        : '● 未检测到'}
                    </span>
                    <button
                      type="button"
                      onClick={handleAutodetect}
                      disabled={autoDetectBusy}
                      title="扫描环境变量、系统 PATH、用户目录与本地磁盘常见位置并自动连接"
                      className="shrink-0 px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 text-cyan-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      {autoDetectBusy ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      <span>{autoDetectBusy ? '正在扫描…' : health?.multiwfn_found ? '重新扫描并连接' : '自动扫描并连接'}</span>
                    </button>
                  </div>
                </div>

                {!health?.multiwfn_found && (
                  <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 p-3 space-y-2 text-[11px] text-slate-300">
                    <div className="flex items-center gap-1.5 text-amber-200 font-semibold">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>首次使用：连接 Multiwfn 3.8 后可解锁全部波函数分析</span>
                    </div>
                    <ol className="space-y-1 pl-4 list-decimal leading-relaxed">
                      <li>
                        从官方下载页获取 Multiwfn 3.8 压缩包，解压到不含中文和空格的目录（如{' '}
                        <code className="text-sky-300">X:\Multiwfn\Multiwfn_3.8_bin_Win64\</code>，确认内含 <code className="text-sky-300">Multiwfn.exe</code>）。
                      </li>
                      <li>
                        点击上方「自动扫描并连接」：将依次检查环境变量、系统 PATH、程序目录、用户 Downloads/Desktop/Documents/software 等目录以及 C~H 盘常见安装目录；找到后自动保存配置并连接。
                      </li>
                      <li>
                        若仍未找到，可在下方路径框粘贴 <code className="text-sky-300">Multiwfn.exe</code> 完整路径后点击「保存」，或设置环境变量后重启 WaveCraft：
                      </li>
                    </ol>
                    <div className="relative rounded-lg bg-slate-950/70 border border-slate-800 p-2 pr-9 font-mono text-[10px] leading-relaxed text-emerald-200 whitespace-pre-wrap break-all">
                      {`# Windows PowerShell\n${envSnippetWin}\n# Linux / macOS\n${envSnippetUnix}`}
                      <button
                        type="button"
                        onClick={handleCopyEnv}
                        title="复制环境变量示例"
                        className="absolute top-1.5 right-1.5 p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      >
                        {copiedEnv ? (
                          <Check className="w-3 h-3 text-emerald-300" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <a
                        href="http://sobereva.com/multiwfn/download.html"
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-semibold"
                      >
                        <Download className="w-3 h-3" />
                        <span>下载 Multiwfn 3.8</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <a
                        href="http://sobereva.com/multiwfn/manual/"
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sky-200"
                      >
                        <BookOpen className="w-3 h-3" />
                        <span>Multiwfn 官方手册</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <a
                        href="https://yangdw2024.github.io/WaveCraft/manual.html#multiwfn"
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sky-200"
                      >
                        <BookOpen className="w-3 h-3" />
                        <span>WaveCraft 配置教程</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                )}

                {autoDetectError && (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-200 flex items-start gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{autoDetectError}</span>
                  </div>
                )}

                {autoDetectResult && (
                  <div
                    className={`rounded-lg border px-2.5 py-2 text-[11px] space-y-1 ${
                      autoDetectResult.found
                        ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                        : 'border-amber-400/35 bg-amber-500/10 text-amber-100'
                    }`}
                  >
                    <div className="flex items-start gap-1.5">
                      {autoDetectResult.found ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      )}
                      <span>{autoDetectResult.message}</span>
                    </div>
                    {autoDetectResult.found && (
                      <div className="text-[10.5px] text-slate-300 font-mono break-all">
                        {autoDetectResult.multiwfn_path}
                        {autoDetectResult.source ? `  ·  来源：${autoDetectResult.source}` : ''}
                      </div>
                    )}
                    {!autoDetectResult.found && autoDetectResult.hints.length > 0 && (
                      <ul className="space-y-1 text-[10.5px] text-slate-300">
                        {autoDetectResult.hints.map((h, idx) => (
                          <li key={idx}>• {h}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {health?.multiwfn_found && health.multiwfn_path && (
                  <div className="text-[10.5px] text-slate-400 flex flex-wrap gap-x-3 gap-y-0.5">
                    <span className="break-all">
                      当前路径：<code className="text-slate-300 font-mono">{health.multiwfn_path}</code>
                    </span>
                    {health.multiwfn_release_date && (
                      <span>发布日期：{health.multiwfn_release_date}</span>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <input
                    value={mwfnPathInput}
                    onChange={(e) => setMwfnPathInput(e.target.value)}
                    placeholder="Multiwfn.exe 完整路径"
                    className="flex-1 min-w-[160px] bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus:border-sky-500"
                  />
                  <button
                    type="button"
                    onClick={handleBrowseMultiwfn}
                    title="打开系统窗口直接选择 Multiwfn.exe / Multiwfn_noGUI 可执行文件（支持任意嵌套目录）"
                    className="shrink-0 whitespace-nowrap px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 text-xs font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <FileCode2 className="w-3.5 h-3.5 text-sky-400" />
                    <span>浏览</span>
                  </button>
                  <div className="flex items-center gap-1 shrink-0" title="并发线程数">
                    <span className="text-[10px] text-slate-500">线程</span>
                    <input
                      type="number"
                      min={1}
                      max={64}
                      value={threadsInput}
                      onChange={(e) => setThreadsInput(Number(e.target.value))}
                      className="w-14 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-xs font-mono text-slate-200 text-center"
                    />
                  </div>
                  <div
                    className="flex items-center gap-1 shrink-0"
                    title="Multiwfn 单任务超时秒数；0 表示无限制（与原生 Multiwfn 一致，可随时手动取消）"
                  >
                    <span className="text-[10px] text-slate-500">超时(s)</span>
                    <input
                      type="number"
                      min={0}
                      value={timeoutInput}
                      onChange={(e) => setTimeoutInput(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                      placeholder="0=无限制"
                      className="w-16 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-xs font-mono text-slate-200 text-center"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveSettings}
                    className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-400/30 text-xs font-medium flex items-center gap-1 cursor-pointer"
                  >
                    {savedNotice ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
                    <span>{savedNotice ? '已保存' : '保存'}</span>
                  </button>
                </div>
                <div className="text-[10px] text-slate-500 leading-relaxed">
                  超时设为 0 表示无限制（与原生 Multiwfn 一致，可随时点击取消）；仅任务运行期间生效。路径仅允许指向 Multiwfn / Multiwfn_noGUI 可执行文件；完整说明见右侧「当前格式能力」与在线中文手册。
                </div>
              </div>
            </div>
          </ResizablePanel>
        }
        right={
          <div className="space-y-4">
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5">
              <div className="glass-card rounded-xl p-3 min-w-0 overflow-hidden">
                <div className="text-[11px] text-slate-400 truncate">分子式 / 点群</div>
                <div
                  className="text-sm font-bold text-sky-300 mt-0.5 truncate"
                  title={`${s?.formula || '—'}${s?.point_group ? ` (${s.point_group})` : ''}`}
                >
                  {s?.formula || '—'}{' '}
                  <span className="text-xs font-mono text-slate-400">
                    {s?.point_group ? `(${s.point_group})` : ''}
                  </span>
                </div>
              </div>
              <div className="glass-card rounded-xl p-3 min-w-0 overflow-hidden">
                <div className="text-[11px] text-slate-400 truncate">总能量 (Hartree)</div>
                <div
                  className="text-base font-bold font-mono text-emerald-300 mt-0.5 truncate"
                  title={
                    s?.total_energy_hartree !== undefined && s?.total_energy_hartree !== null
                      ? s.total_energy_hartree.toFixed(5)
                      : '—'
                  }
                >
                  {s?.total_energy_hartree !== undefined && s?.total_energy_hartree !== null
                    ? s.total_energy_hartree.toFixed(5)
                    : '—'}
                </div>
              </div>
              <div className="glass-card rounded-xl p-3 min-w-0 overflow-hidden">
                <div className="text-[11px] text-slate-400 truncate">基函数 / 电子数</div>
                <div className="text-base font-bold font-mono text-cyan-300 mt-0.5 truncate">
                  {s?.num_basis_functions ?? '—'} / {s?.num_electrons ?? '—'}
                </div>
              </div>
              <div className="glass-card rounded-xl p-3 min-w-0 overflow-hidden">
                <div className="text-[11px] text-slate-400 truncate">HOMO-LUMO Gap</div>
                <div className="text-base font-bold font-mono text-violet-300 mt-0.5 truncate">
                  {s?.homo_lumo_gap_ev !== undefined && s?.homo_lumo_gap_ev !== null
                    ? `${s.homo_lumo_gap_ev.toFixed(3)} eV`
                    : '—'}
                </div>
              </div>
            </div>

            {inspection && capabilitySummary && caps && (
              <div className="glass-card rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] min-w-0">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span
                    className={`inline-flex items-center gap-1 font-semibold ${
                      caps.has_wavefunction ? 'text-emerald-300' : 'text-amber-300'
                    }`}
                  >
                    {caps.has_wavefunction ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{caps.format_family}</span>
                  </span>
                  <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700/80 text-slate-300">
                    {availableCount}/{capabilitySummary.items.length} 项可用
                  </span>
                  {caps.converted_from && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/30 text-emerald-200">
                      {caps.converted_from}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowCapabilities((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/35 text-sky-200 font-medium transition cursor-pointer"
                  >
                    <BookOpen className="w-3 h-3" />
                    <span>{showCapabilities ? '收起能力矩阵' : '格式能力详情'}</span>
                    {showCapabilities ? (
                      <ChevronUp className="w-3 h-3" />
                    ) : (
                      <ChevronDown className="w-3 h-3" />
                    )}
                  </button>
                  <a
                    href="https://yangdw2024.github.io/WaveCraft/manual.html#formats"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300"
                    title="打开在线中文手册格式能力矩阵"
                  >
                    <span>手册</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>
            )}

            <Molecule3DCanvas
              atoms={inspection?.atoms || []}
              bonds={inspection?.bonds || []}
              unitCell={inspection?.summary?.unit_cell}
              title={
                inspection
                  ? `三维预览 · ${inspection.file_name}${inspection.summary?.unit_cell ? ` · 晶胞 ${inspection.summary.unit_cell.a.toFixed(2)}×${inspection.summary.unit_cell.b.toFixed(2)}×${inspection.summary.unit_cell.c.toFixed(2)} Å` : ''}`
                  : '三维量子分子预览视口'
              }
              defaultHeight={320}
              resizable={true}
            />
          </div>
        }
      />

      {showCapabilities && inspection && capabilitySummary && caps && (
        <ResizablePanel
          storageKey="file_hub_capability_matrix"
          defaultHeight={280}
          minHeight={160}
          header={
            <div className="flex flex-wrap items-center justify-between w-full gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-100">
                <BookOpen className="w-4 h-4 text-sky-400" />
                <span>当前格式能力矩阵</span>
                <span className="text-[10px] font-mono font-normal px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                  {caps.format_family}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[10.5px] text-slate-400">
                <span>
                  {availableCount} / {capabilitySummary.items.length} 项可用 · {inspection.file_name}
                </span>
                <button
                  type="button"
                  onClick={() => setShowCapabilities(false)}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  收起
                </button>
              </div>
            </div>
          }
          bodyClassName="p-3 space-y-2.5"
        >
          {caps.wavefunction_note && (
            <p className="text-[11px] text-slate-300 leading-relaxed">
              {caps.wavefunction_note}
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-1.5">
            {capabilitySummary.items.map((item) => (
              <div
                key={item.key}
                className={`rounded-lg border px-2 py-1.5 text-[10.5px] min-w-0 ${
                  item.available
                    ? 'border-emerald-500/25 bg-emerald-500/5'
                    : 'border-slate-700/70 bg-slate-950/40'
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  {item.available ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  )}
                  <span
                    className={`truncate ${
                      item.available ? 'text-slate-200 font-medium' : 'text-slate-400'
                    }`}
                    title={item.label}
                  >
                    {item.label}
                  </span>
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5 break-words">
                  {item.detail}
                </div>
              </div>
            ))}
          </div>
          {unavailableHints.length > 0 && (
            <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-2 space-y-1">
              <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>不可用项的原因与补救步骤</span>
              </div>
              {unavailableHints.map((h, idx) => (
                <p key={idx} className="text-[10.5px] leading-relaxed text-slate-300 break-words">
                  • {h}
                </p>
              ))}
            </div>
          )}
        </ResizablePanel>
      )}

      {/* Built-in Multiwfn Example Library & Recent Files (Freely Resizable Both Horizontally & Vertically) */}
      <ResizableSplitPane
        storageKey="file_hub_bottom"
        defaultSplit={66}
        showPresets={false}
        left={
          <ResizablePanel
            storageKey="file_hub_examples"
            defaultHeight={380}
            minHeight={200}
            header={
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-sky-400" />
                  <h3 className="text-sm font-bold text-slate-100">
                    Multiwfn 内置量子化学示例库 ({filteredExamples.length})
                  </h3>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="过滤文件名 / 格式..."
                      className="bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-3 py-1 text-xs text-slate-200 focus:outline-none focus:border-sky-500"
                    />
                  </div>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1 text-xs text-slate-200"
                  >
                    {categories.map((c) => (
                      <option key={c} value={c}>
                        {c === 'ALL' ? '全部分类' : c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            }
            bodyClassName="p-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {filteredExamples.map((ex) => {
                const active = inspection?.file_path === ex.path;
                return (
                  <button
                    key={ex.path}
                    disabled={loading}
                    onClick={() => onSelectFile(ex.path)}
                    className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border text-left transition cursor-pointer ${
                      active
                        ? 'bg-sky-500/15 border-sky-400/50 text-sky-100'
                        : 'bg-slate-900/70 border-slate-800 hover:border-sky-500/35 text-slate-300'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{ex.name}</div>
                      <div className="text-[10.5px] text-slate-500 truncate mt-0.5">
                        {ex.category} · {(ex.size_bytes / 1024).toFixed(1)} KB
                      </div>
                    </div>
                    <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 shrink-0">
                      {ex.extension}
                    </span>
                  </button>
                );
              })}
            </div>
          </ResizablePanel>
        }
        right={
          <ResizablePanel
            storageKey="file_hub_recent"
            defaultHeight={380}
            minHeight={200}
            header={
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-violet-400" />
                <h3 className="text-sm font-bold text-slate-100">最近加载记录</h3>
              </div>
            }
            bodyClassName="p-3"
          >
            <div className="space-y-1.5">
              {(config?.recent_files || []).length === 0 ? (
                <div className="text-xs text-slate-500 py-8 text-center">
                  暂无历史记录
                </div>
              ) : (
                config?.recent_files.map((fp) => {
                  const name = fp.split(/[\\/]/).pop() || fp;
                  return (
                    <button
                      key={fp}
                      onClick={() => onSelectFile(fp)}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl bg-slate-900/60 hover:bg-slate-800 border border-slate-800/80 text-left transition cursor-pointer"
                    >
                      <FileCode2 className="w-4 h-4 text-sky-400 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-slate-200 truncate">
                          {name}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono truncate">
                          {fp}
                        </div>
                      </div>
                      <FolderOpen className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    </button>
                  );
                })
              )}
            </div>
          </ResizablePanel>
        }
      />
    </div>
  );
};

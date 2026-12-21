import { getErrorMessage } from '../utils/error';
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
import { autoSplitFragmentExpr } from '../utils/fragments';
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
    } catch (e: unknown) {
      setError(getErrorMessage(e) || '启动交互式 Multiwfn 终端失败');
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
    } catch (e: unknown) {
      setError(getErrorMessage(e) || '发送指令失败');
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
    } catch (e: unknown) {
      setError(getErrorMessage(e) || '导出交互产出文件失败');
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
    } catch (e: unknown) {
      alert(`保存失败: ${getErrorMessage(e)}`);
    }
  };

  const handleDeleteCustomTemplate = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('确定要删除此自定义命令流模板吗？')) return;
    const updated = customTemplates.filter((t) => t.id !== id);
    setCustomTemplates(updated);
    try {
      await api.saveCustomMenuTemplates(updated);
    } catch (e: unknown) {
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
    } catch (err: unknown) {
      alert(`导入模板失败: ${getErrorMessage(err, '') || 'JSON 格式错误'}`);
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
    } catch (e: unknown) {
      setError(getErrorMessage(e) || '执行 Multiwfn 指令失败');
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

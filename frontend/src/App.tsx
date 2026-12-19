import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api/client';
import type {
  ActiveTaskProgress,
  ExampleFileInfo,
  HealthInfo,
  MenuCategory,
  MenuFunctionTemplate,
  MoleculeInspection,
  RealspaceFunctionDef,
  ReusedAnalysisPayload,
  TaskRecord,
  WaveCraftConfig,
  WorkspaceId,
} from './types/quantum';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { Loader2, PanelLeftOpen, Square } from 'lucide-react';
import { CommandPalette } from './components/CommandPalette';
import { ManualDrawer } from './components/ManualDrawer';
import { FileHubWorkspace } from './workspaces/FileHubWorkspace';
import { StructureOrbitalWorkspace } from './workspaces/StructureOrbitalWorkspace';
import { RealSpaceWorkspace } from './workspaces/RealSpaceWorkspace';
import {
  BondOrderWorkspace,
  ChargeAnalysisWorkspace,
  OrbitalAnalysisWorkspace,
} from './workspaces/ChargeBondOrbitalsWorkspaces';
import {
  DosWorkspace,
  SpectrumWorkspace,
  WeakInteractionWorkspace,
} from './workspaces/DosSpectrumWeakWorkspaces';
import {
  AdvancedToolsWorkspace,
  FunctionMenuWorkspace,
} from './workspaces/AdvancedAndMenuWorkspaces';
import { AiAgentWorkspace } from './workspaces/AiAgentWorkspace';
import { ExportHubWorkspace } from './workspaces/ExportHubWorkspace';
import { LinuxServerWorkspace } from './workspaces/LinuxServerWorkspace';

export function App() {
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceId>('file-hub');
  const [visitedWorkspaces, setVisitedWorkspaces] = useState<Set<WorkspaceId>>(
    () => new Set<WorkspaceId>(['file-hub', 'weak-interaction'])
  );

  useEffect(() => {
    setVisitedWorkspaces((prev) => {
      if (prev.has(activeWorkspace)) return prev;
      const next = new Set(prev);
      next.add(activeWorkspace);
      return next;
    });
  }, [activeWorkspace]);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [config, setConfig] = useState<WaveCraftConfig | null>(null);
  const [examples, setExamples] = useState<ExampleFileInfo[]>([]);
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [realspaceFunctions, setRealspaceFunctions] = useState<RealspaceFunctionDef[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [inspection, setInspection] = useState<MoleculeInspection | null>(null);
  const [loading, setLoading] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [reusedPayload, setReusedPayload] = useState<ReusedAnalysisPayload | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [liveTasks, setLiveTasks] = useState<ActiveTaskProgress[]>([]);
  const [selectedMenuTemplate, setSelectedMenuTemplate] =
    useState<MenuFunctionTemplate | null>(null);

  // Poll live running Multiwfn calculations so users always see elapsed time, stdout progress, and Cancel button!
  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await api.getLiveTasks();
        if (active) setLiveTasks(res.active || []);
      } catch {
        // ignore transient network errors
      }
    };
    poll();
    const timer = window.setInterval(poll, 900);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const refreshTasks = useCallback(async () => {
    try {
      const list = await api.listTasks();
      setTasks(list);
    } catch {
      // ignore
    }
  }, []);

  const loadFile = useCallback(
    async (filePath: string) => {
      setLoading(true);
      setGlobalError(null);
      try {
        const res = await api.inspectMolecule(filePath);
        setInspection(res);
        const updatedCfg = await api.getConfig();
        setConfig(updatedCfg);
        await refreshTasks();
      } catch (e: any) {
        setGlobalError(e.message || `加载文件失败: ${filePath}`);
      } finally {
        setLoading(false);
      }
    },
    [refreshTasks]
  );

  const handleUploadFile = useCallback(
    async (file: File) => {
      setLoading(true);
      setGlobalError(null);
      try {
        const uploaded = await api.uploadFile(file);
        await loadFile(uploaded.file_path);
      } catch (e: any) {
        setGlobalError(e.message || '上传失败');
        setLoading(false);
      }
    },
    [loadFile]
  );

  const handleSaveConfig = useCallback(async (newCfg: WaveCraftConfig) => {
    const saved = await api.updateConfig(newCfg);
    setConfig(saved);
    const h = await api.health();
    setHealth(h);
  }, []);

  const refreshEngineState = useCallback(async () => {
    const [h, cfg] = await Promise.all([api.health(), api.getConfig()]);
    setHealth(h);
    setConfig(cfg);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [h, cfg, exList, catalog, taskList] = await Promise.all([
          api.health(),
          api.getConfig(),
          api.listExamples(),
          api.getMenuCatalog(),
          api.listTasks(),
        ]);
        setHealth(h);
        setConfig(cfg);
        setExamples(exList);
        setCategories(catalog.categories);
        setRealspaceFunctions(catalog.realspace_functions);
        setTasks(taskList);

        // Auto-load CH3Cl.fchk or first example for instant out-of-box 3D experience
        const defaultEx =
          exList.find((e) => e.name.toLowerCase() === 'ch3cl.fchk') ||
          exList.find((e) => e.name.toLowerCase() === 'benzene.fch') ||
          exList[0];
        if (defaultEx) {
          await loadFile(defaultEx.path);
        }
      } catch (e: any) {
        setGlobalError(
          e.message || '无法连接 WaveCraft Rust 核心后端，请确认服务已启动'
        );
      }
    })();
  }, [loadFile]);

  // Ctrl+K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const mainRef = useRef<HTMLElement>(null);
  const runningTasksCount = tasks.filter((t) => t.status === 'running').length;

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
    // Notify 3D viewports to adapt and center squarely when tab switches
    window.dispatchEvent(new CustomEvent('wavecraft-workspace-switch'));
  }, [activeWorkspace]);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#06090f] text-slate-100 quantum-grid-bg overflow-hidden relative">
      <TopBar
        health={health}
        inspection={inspection}
        examples={examples}
        loading={loading}
        onSelectFile={loadFile}
        onUploadFile={handleUploadFile}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenManual={() => setManualOpen(true)}
        onJumpToFileHub={() => setActiveWorkspace('file-hub')}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        <Sidebar
          active={activeWorkspace}
          onSelect={setActiveWorkspace}
          runningTasksCount={runningTasksCount}
          totalTasksCount={tasks.length}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        />

        {sidebarCollapsed && (
          <button
            onClick={() => setSidebarCollapsed(false)}
            className="absolute left-3 top-2.5 z-30 px-3 py-1.5 rounded-xl bg-[#0f172a] border border-sky-400/60 text-sky-100 shadow-2xl flex items-center gap-1.5 text-xs font-semibold hover:bg-slate-800 transition cursor-pointer hover:border-sky-300"
            title="展开侧边导航 (Ctrl+B)"
          >
            <PanelLeftOpen className="w-4 h-4 text-sky-400" />
            <span className="text-[11px]">展开导航</span>
          </button>
        )}

        <main
          ref={mainRef}
          className={`flex-1 min-w-0 overflow-y-auto p-3 sm:p-4 lg:p-5 transition-all ${sidebarCollapsed ? 'pt-14' : ''}`}
        >
          {/* Live Multiwfn Computation Status & Progress Banner (Zero "Is It Frozen?" Anxiety!) */}
          {liveTasks.length > 0 && (
            <div className="mb-4 space-y-2">
              {liveTasks.map((lt) => (
                <div
                  key={lt.task_id}
                  className="px-4 py-3 rounded-2xl bg-sky-950/75 border border-sky-400/45 shadow-lg shadow-sky-950/50 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-3 flex-wrap text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <Loader2 className="w-4 h-4 text-sky-300 animate-spin shrink-0" />
                      <span className="font-bold text-sky-100 truncate">
                        Multiwfn 正在计算：{lt.name}
                      </span>
                      <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-sky-500/20 text-sky-200 shrink-0">
                        已运行 {(lt.elapsed_ms / 1000).toFixed(1)}s
                        {lt.progress_pct != null ? ` · ${lt.progress_pct.toFixed(1)}%` : ''}
                      </span>
                      {lt.low_mem_retry && (
                        <span className="text-[10px] px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-200 shrink-0">
                          低内存保护引擎 (iESPcode=1)
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => api.cancelTask(lt.task_id).catch(() => {})}
                      className="px-2.5 py-1 rounded-lg bg-rose-600/90 hover:bg-rose-500 text-white font-semibold text-[11px] flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Square className="w-3 h-3 fill-current" />
                      <span>中止计算</span>
                    </button>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-slate-900 overflow-hidden">
                    <div
                      className={`h-full bg-gradient-to-r from-sky-400 via-cyan-300 to-emerald-400 transition-all duration-300 ${
                        lt.progress_pct == null ? 'animate-pulse w-2/3' : ''
                      }`}
                      style={lt.progress_pct != null ? { width: `${Math.min(100, Math.max(4, lt.progress_pct))}%` } : undefined}
                    />
                  </div>
                  <div className="text-[11px] font-mono text-slate-300 truncate" title={lt.latest_line}>
                    实时引擎状态: {lt.latest_line || '正在执行量化积分运算，请稍候...'}
                  </div>
                </div>
              ))}
            </div>
          )}
          {globalError && (
            <div className="mb-4 px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200 flex items-center justify-between">
              <span>{globalError}</span>
              <button
                onClick={() => setGlobalError(null)}
                className="text-rose-300 hover:text-white underline cursor-pointer"
              >
                关闭
              </button>
            </div>
          )}

          {visitedWorkspaces.has('file-hub') && (
            <div style={{ display: activeWorkspace === 'file-hub' ? 'block' : 'none' }}>
              <FileHubWorkspace
                health={health}
                config={config}
                examples={examples}
                inspection={inspection}
                loading={loading}
                onSelectFile={loadFile}
                onUploadFile={handleUploadFile}
                onSaveConfig={handleSaveConfig}
                onRefreshEngineState={refreshEngineState}
              />
            </div>
          )}

          {visitedWorkspaces.has('structure-orbital') && (
            <div style={{ display: activeWorkspace === 'structure-orbital' ? 'block' : 'none' }}>
              <StructureOrbitalWorkspace
                key={inspection?.file_path || 'none'}
                inspection={inspection}
              />
            </div>
          )}

          {visitedWorkspaces.has('realspace') && (
            <div style={{ display: activeWorkspace === 'realspace' ? 'block' : 'none' }}>
              <RealSpaceWorkspace
                key={inspection?.file_path || 'none'}
                inspection={inspection}
                functions={realspaceFunctions}
              />
            </div>
          )}

          {visitedWorkspaces.has('charges') && (
            <div style={{ display: activeWorkspace === 'charges' ? 'block' : 'none' }}>
              <ChargeAnalysisWorkspace
                key={inspection?.file_path || 'none'}
                inspection={inspection}
              />
            </div>
          )}

          {visitedWorkspaces.has('bonds') && (
            <div style={{ display: activeWorkspace === 'bonds' ? 'block' : 'none' }}>
              <BondOrderWorkspace
                key={inspection?.file_path || 'none'}
                inspection={inspection}
              />
            </div>
          )}

          {visitedWorkspaces.has('orbitals') && (
            <div style={{ display: activeWorkspace === 'orbitals' ? 'block' : 'none' }}>
              <OrbitalAnalysisWorkspace
                key={inspection?.file_path || 'none'}
                inspection={inspection}
              />
            </div>
          )}

          {visitedWorkspaces.has('dos') && (
            <div style={{ display: activeWorkspace === 'dos' ? 'block' : 'none' }}>
              <DosWorkspace
                key={inspection?.file_path || 'none'}
                inspection={inspection}
              />
            </div>
          )}

          {visitedWorkspaces.has('spectrum') && (
            <div style={{ display: activeWorkspace === 'spectrum' ? 'block' : 'none' }}>
              <SpectrumWorkspace
                key={inspection?.file_path || 'none'}
                inspection={inspection}
                examples={examples}
                onSelectFile={loadFile}
              />
            </div>
          )}

          {visitedWorkspaces.has('weak-interaction') && (
            <div style={{ display: activeWorkspace === 'weak-interaction' ? 'block' : 'none' }}>
              <WeakInteractionWorkspace
                key={inspection?.file_path || 'none'}
                inspection={inspection}
              />
            </div>
          )}

          {visitedWorkspaces.has('ai-agent') && (
            <div style={{ display: activeWorkspace === 'ai-agent' ? 'block' : 'none' }}>
              <AiAgentWorkspace inspection={inspection} />
            </div>
          )}

          {visitedWorkspaces.has('export-hub') && (
            <div style={{ display: activeWorkspace === 'export-hub' ? 'block' : 'none' }}>
              <ExportHubWorkspace
                inspection={inspection}
                tasks={tasks}
                onReuseAnalysis={(payload) => {
                  setReusedPayload(payload);
                  setActiveWorkspace('advanced');
                }}
              />
            </div>
          )}

          {visitedWorkspaces.has('linux-server') && (
            <div style={{ display: activeWorkspace === 'linux-server' ? 'block' : 'none' }}>
              <LinuxServerWorkspace
                inspection={inspection}
                onSelectFile={loadFile}
              />
            </div>
          )}

          {visitedWorkspaces.has('advanced') && (
            <div style={{ display: activeWorkspace === 'advanced' ? 'block' : 'none' }}>
              <AdvancedToolsWorkspace
                key={inspection?.file_path || 'none'}
                inspection={inspection}
                reusedPayload={reusedPayload}
                onReusedPayloadConsumed={() => setReusedPayload(null)}
              />
            </div>
          )}

          {visitedWorkspaces.has('menu-explorer') && (
            <div style={{ display: activeWorkspace === 'menu-explorer' ? 'block' : 'none' }}>
              <FunctionMenuWorkspace
                inspection={inspection}
                categories={categories}
                tasks={tasks}
                selectedTemplate={selectedMenuTemplate}
                onSelectTemplate={setSelectedMenuTemplate}
                onRefreshTasks={refreshTasks}
              />
            </div>
          )}
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        categories={categories}
        onClose={() => setPaletteOpen(false)}
        onJumpWorkspace={(ws) => setActiveWorkspace(ws)}
        onSelectMenuFunction={(_cat, item) => {
          setSelectedMenuTemplate(item);
          setActiveWorkspace('menu-explorer');
        }}
      />
      <ManualDrawer open={manualOpen} onClose={() => setManualOpen(false)} />
    </div>
  );
}

export default App;

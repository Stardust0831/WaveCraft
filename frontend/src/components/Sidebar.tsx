import React from 'react';
import {
  Activity,
  Atom,
  Bot,
  Box,
  ChevronLeft,
  ChevronRight,
  Compass,
  DownloadCloud,
  FolderKanban,
  GitMerge,
  Layers,
  Link2,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  Server,
  Terminal,
  Waves,
  Zap,
} from 'lucide-react';
import type { WorkspaceId } from '../types/quantum';

interface NavItem {
  id: WorkspaceId;
  label: string;
  sublabel: string;
  icon: React.FC<{ className?: string }>;
  badge?: string;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'file-hub', label: '波函数中心', sublabel: '文件库 · 引擎配置', icon: FolderKanban },
  { id: 'structure-orbital', label: '3D 结构与轨道', sublabel: '几何测量 · MO 等值面', icon: Atom },
  { id: 'realspace', label: '实空间分析', sublabel: '2D 热图 · 3D 体渲染', icon: Box, badge: '14' },
  { id: 'charges', label: '原子电荷', sublabel: '16 种布居与对比', icon: Zap, badge: '16' },
  { id: 'bonds', label: '键级分析', sublabel: 'Mayer · Wiberg · Fuzzy', icon: Link2 },
  { id: 'orbitals', label: '轨道成分', sublabel: '能级阶梯 · 原子贡献', icon: Layers },
  { id: 'dos', label: 'DOS 态密度', sublabel: 'TDOS · HOMO/LUMO', icon: Activity },
  { id: 'spectrum', label: '光谱分析', sublabel: 'IR · Raman · UV-Vis', icon: Waves },
  { id: 'weak-interaction', label: '弱相互作用', sublabel: 'NCI · IGM · DORI', icon: Sparkles },
  { id: 'ai-agent', label: 'AI 量子智能体', sublabel: '文献复刻 · 自动报告', icon: Bot, badge: 'AI' },
  { id: 'linux-server', label: 'Linux 智算中心', sublabel: '远程超算 · SSH · 文件同步', icon: Server, badge: 'SSH' },
  { id: 'export-hub', label: '导出与归档', sublabel: '同目录导出 · OBJ · 报告', icon: DownloadCloud },
  { id: 'advanced', label: '高级量子工具', sublabel: 'AIM · 芳香性 · 格式导出', icon: GitMerge },
  { id: 'menu-explorer', label: '全功能菜单', sublabel: 'Multiwfn 交互终端 · 120+ 指令', icon: Terminal, badge: 'CLI' },
];

interface SidebarProps {
  active: WorkspaceId;
  onSelect: (id: WorkspaceId) => void;
  runningTasksCount: number;
  totalTasksCount: number;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  active,
  onSelect,
  runningTasksCount,
  totalTasksCount,
  collapsed = false,
  onToggleCollapse,
}) => {
  const [sidebarWidth, setSidebarWidth] = React.useState<number>(() => {
    try {
      const saved = localStorage.getItem('wavecraft_sidebar_width_v1');
      if (saved) {
        const n = parseInt(saved, 10);
        if (!isNaN(n) && n >= 180 && n <= 360) return n;
      }
    } catch {
      // ignore
    }
    return typeof window !== 'undefined' && window.innerWidth < 1360 ? 210 : 240;
  });
  const [resizing, setResizing] = React.useState(false);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setResizing(true);
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(180, Math.min(360, startW + (ev.clientX - startX)));
      setSidebarWidth(next);
      try {
        localStorage.setItem('wavecraft_sidebar_width_v1', String(next));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      setResizing(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <aside
      style={collapsed ? undefined : { width: `${sidebarWidth}px` }}
      className={`shrink-0 border-r border-slate-800/80 bg-[#080c14]/95 flex flex-col justify-between py-3 overflow-y-auto relative z-20 ${
        resizing ? '' : 'transition-all duration-200'
      } ${
        collapsed
          ? 'w-0 opacity-0 overflow-hidden p-0 border-r-0 pointer-events-none'
          : 'px-2.5 opacity-100'
      }`}
    >
      {!collapsed && (
        <div
          onMouseDown={startResize}
          title="左右拖拽自由调节侧边栏宽度"
          className={`absolute top-0 right-0 bottom-0 w-1.5 cursor-col-resize z-30 transition-colors ${
            resizing ? 'bg-sky-400/70' : 'hover:bg-sky-400/40'
          }`}
        />
      )}
      <div className="space-y-1">
        <div className="px-2 pb-2 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-800/60 mb-1">
          <span className="flex items-center gap-1.5 text-slate-400">
            <Compass className="w-3.5 h-3.5 text-sky-400" />
            <span>分析工作台</span>
          </span>
          {onToggleCollapse && (
            <button
              onClick={onToggleCollapse}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
              title="完全折叠侧边栏 (Ctrl+B)"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
        </div>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          const isMenuHighlight = item.id === 'menu-explorer';
          return (
            <button
              key={item.id}
              onClick={() => onSelect(item.id)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition cursor-pointer group ${
                isActive
                  ? isMenuHighlight
                    ? 'bg-gradient-to-r from-emerald-500/25 via-cyan-500/20 to-sky-500/15 border border-emerald-400/60 text-emerald-50 shadow-[0_0_24px_rgba(16,185,129,0.22)]'
                    : 'bg-gradient-to-r from-sky-500/20 to-cyan-500/10 border border-sky-400/35 text-slate-100 shadow-[0_0_20px_rgba(14,165,233,0.12)]'
                  : isMenuHighlight
                    ? 'mt-1.5 bg-gradient-to-r from-emerald-950/60 to-cyan-950/45 border border-emerald-500/40 text-emerald-100 hover:border-emerald-400/70 hover:from-emerald-500/20 hover:to-cyan-500/15 shadow-[0_0_16px_rgba(16,185,129,0.12)]'
                    : 'border border-transparent text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
              }`}
            >
              <div
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition ${
                  isActive
                    ? isMenuHighlight
                      ? 'bg-emerald-500/30 text-emerald-200'
                      : 'bg-sky-500/20 text-sky-300'
                    : isMenuHighlight
                      ? 'bg-emerald-500/20 text-emerald-300 group-hover:bg-emerald-500/30'
                      : 'bg-slate-900/90 text-slate-500 group-hover:text-sky-400'
                }`}
              >
                <Icon className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <span className={`text-xs font-semibold truncate ${isMenuHighlight ? 'text-emerald-100 font-bold' : ''}`}>
                    {item.label}
                  </span>
                  {item.badge && (
                    <span
                      className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono ${
                        isMenuHighlight
                          ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40 font-bold'
                          : isActive
                            ? 'bg-sky-400/20 text-sky-200'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </div>
                <div className={`text-[10.5px] truncate mt-0.5 ${isMenuHighlight ? 'text-emerald-200/80' : 'text-slate-500'}`}>
                  {item.sublabel}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Bottom Task Telemetry */}
      <div className="mt-4 pt-3 border-t border-slate-800/80 px-2">
        <div
          onClick={() => onSelect('menu-explorer')}
          className="cursor-pointer rounded-xl bg-slate-900/80 border border-slate-800/90 p-2.5 hover:border-sky-500/30 transition"
        >
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400 font-medium">计算任务队列</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                runningTasksCount > 0
                  ? 'bg-sky-500/20 text-sky-300 animate-pulse'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              {runningTasksCount > 0 ? `${runningTasksCount} 运行中` : `${totalTasksCount} 已记录`}
            </span>
          </div>
          <div className="text-[10.5px] text-slate-500 mt-1">
            Rust Tokio 异步进程池 · GBK 自动转码
          </div>
        </div>
      </div>
    </aside>
  );
};

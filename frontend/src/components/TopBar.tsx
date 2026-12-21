import React, { useEffect, useRef, useState } from 'react';
import {
  Atom,
  BookOpen,
  Check,
  CheckCircle2,
  Cpu,
  FolderOpen,
  Palette,
  RotateCcw,
  Search,
  Sparkles,
  Type,
  AlertTriangle,
} from 'lucide-react';
import type { ExampleFileInfo, HealthInfo, MoleculeInspection } from '../types/quantum';
import { Tooltip } from './Tooltip';
import { api } from '../api/client';
import {
  FONT_PRESETS,
  FONT_SIZE_DEFAULT,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  THEME_PRESETS,
  loadAppearance,
  saveAppearance,
  type AppAppearance,
} from '../utils/appearance';

interface TopBarProps {
  health: HealthInfo | null;
  inspection: MoleculeInspection | null;
  examples: ExampleFileInfo[];
  loading: boolean;
  onSelectFile: (path: string) => void;
  onUploadFile: (file: File) => void;
  onOpenPalette: () => void;
  onOpenManual?: () => void;
  onJumpToFileHub: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  health,
  inspection,
  examples,
  loading,
  onSelectFile,
  onUploadFile,
  onOpenPalette,
  onOpenManual,
  onJumpToFileHub,
}) => {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const exampleGroups = React.useMemo(() => {
    const groups: { label: string; patterns: string[] }[] = [
      {
        label: '① 基础闭壳层波函数 (ESP/轨道/电荷/键级)',
        patterns: ['ch3cl.fchk', 'h2o.fch', 'co.fch', 'benzene.fch', 'oxirane.fchk'],
      },
      {
        label: '② 开壳层 / 重原子 / ECP',
        patterns: ['ethanol_triplet.fch', 'au_def2tzvp.fch', 'c4h8-uno.wfn'],
      },
      {
        label: '③ 弱相互作用 / 二聚体 (IGMH/NCI/EDA)',
        patterns: ['phenoldimer.wfn', '2-pyridoxine_2-aminopyridine.wfn', 'c2h4_hf.wfn'],
      },
      {
        label: '④ 光谱分析 (IR/Raman/UV/ECD/VCD/ROA/NMR)',
        patterns: [
          'nh3bf3_freq.out',
          '2-methyloxirane_raman.out',
          'acetic_acid_tddft.out',
          'indigo_td-b3lyp_water.out',
          'asn_tddft.out',
          's-methyloxirane_vcd.out',
          's-methyloxirane_roa.out',
          'acetaldehyde.out',
        ],
      },
      {
        label: '⑤ 激发态 / 极化率 / AdNDP / 高级分析',
        patterns: ['d-pi-a.fchk', 'd-pi-a.out', 'dft_polar_freq.out', 'li5+.47'],
      },
    ];
    const used = new Set<string>();
    const out: { label: string; items: ExampleFileInfo[] }[] = [];
    for (const g of groups) {
      const items: ExampleFileInfo[] = [];
      for (const pat of g.patterns) {
        const hit = examples.find(
          (e) => !used.has(e.path) && e.name.toLowerCase() === pat
        );
        if (hit) {
          used.add(hit.path);
          items.push(hit);
        }
      }
      if (items.length > 0) out.push({ label: g.label, items });
    }
    if (out.length === 0 && examples.length > 0) {
      out.push({ label: '内置示例', items: examples.slice(0, 16) });
    }
    return out;
  }, [examples]);
  const summary = inspection?.summary;
  const [appearance, setAppearance] = useState<AppAppearance>(() => loadAppearance());
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const appearanceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!appearanceOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (appearanceRef.current && !appearanceRef.current.contains(ev.target as Node)) {
        setAppearanceOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setAppearanceOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [appearanceOpen]);

  const updateAppearance = (partial: Partial<AppAppearance>) => {
    const next = { ...appearance, ...partial };
    setAppearance(next);
    saveAppearance(next);
  };

  return (
    <header className="relative h-14 shrink-0 border-b border-slate-800 bg-[#080c14] px-4 flex items-center justify-between gap-3 z-[60]">
      {/* Brand */}
      <div className="flex items-center gap-3 min-w-0">
        <div
          onClick={onJumpToFileHub}
          className="cursor-pointer flex items-center gap-2.5 group"
        >
          <div className="relative w-9 h-9 rounded-xl bg-gradient-to-br from-sky-500/25 via-cyan-500/15 to-violet-500/25 border border-sky-400/35 flex items-center justify-center shadow-[0_0_20px_rgba(56,189,248,0.22)] group-hover:border-sky-300 transition">
            <Atom className="w-5 h-5 text-sky-400 group-hover:rotate-45 transition-transform duration-500" />
          </div>
          <div className="whitespace-nowrap">
            <div className="flex items-center gap-1.5">
              <span className="font-bold tracking-tight text-slate-100 text-sm">
                WaveCraft
              </span>
              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-400/25">
                v4.0 Rust
              </span>
            </div>
            <p className="text-[11px] text-slate-400 leading-none mt-0.5">
              Multiwfn 量子分析台
            </p>
          </div>
        </div>

        {/* Active Molecule Pill */}
        {inspection ? (
          <div className="hidden xl:flex items-center gap-2 ml-2 px-2.5 py-1 rounded-xl bg-slate-900/90 border border-slate-700/70 text-xs whitespace-nowrap min-w-0 max-w-[560px] overflow-hidden">
            <span className="px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-300 font-semibold border border-cyan-500/25">
              {summary?.formula || inspection.file_name}
            </span>
            <span className="text-slate-300 font-mono truncate max-w-[240px]" title={inspection.file_path}>
              {inspection.file_name}
            </span>
            {summary?.point_group && (
              <span className="hidden xl:inline text-slate-400 border-l border-slate-700 pl-2">
                点群 <b className="text-slate-200">{summary.point_group}</b>
              </span>
            )}
            {summary?.total_energy_hartree !== undefined &&
              summary?.total_energy_hartree !== null && (
                <span className="text-slate-400 border-l border-slate-700 pl-2 font-mono">
                  E = <b className="text-emerald-300">{summary.total_energy_hartree.toFixed(4)}</b> Ha
                </span>
              )}
            {summary?.homo_lumo_gap_ev !== undefined &&
              summary?.homo_lumo_gap_ev !== null && (
                <span className="hidden xl:inline text-slate-400 border-l border-slate-700 pl-2 font-mono">
                  Gap = <b className="text-violet-300">{summary.homo_lumo_gap_ev.toFixed(2)}</b> eV
                </span>
              )}
          </div>
        ) : (
          <div className="hidden xl:flex items-center gap-2 ml-3 px-3 py-1.5 rounded-xl bg-slate-900/50 border border-slate-800 text-xs text-slate-400">
            <Sparkles className="w-3.5 h-3.5 text-sky-400" />
            <span>请选择左侧示例分子或上传波函数文件开始分析</span>
          </div>
        )}
      </div>

      {/* Controls */}
      <div className="flex items-center gap-2.5 shrink-0">
        {/* Quick Example Selector */}
        <div className="hidden md:flex items-center gap-1.5 bg-slate-900/80 border border-slate-700/70 rounded-xl px-2.5 py-1">
          <FolderOpen className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <select
            className="bg-transparent text-xs text-slate-200 focus:outline-none max-w-[185px] cursor-pointer"
            value={inspection?.file_path || ''}
            disabled={loading}
            onChange={(e) => {
              if (e.target.value) onSelectFile(e.target.value);
            }}
          >
            <option value="" className="bg-slate-900">
              快速切换 Multiwfn 典型示例...
            </option>
            {exampleGroups.map((grp) => (
              <optgroup key={grp.label} label={grp.label} className="bg-slate-900 text-sky-300">
                {grp.items.map((ex) => (
                  <option key={ex.path} value={ex.path} className="bg-slate-900 text-slate-200">
                    {ex.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>

        {/* Upload / Native Open Button */}
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          accept=".fch,.fchk,.wfn,.wfx,.mwfn,.molden,.gbw,.chk,.pdb,.xyz,.cub,.cube,.out,.log,.gjf,.com,.mol,.cml"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUploadFile(f);
            e.target.value = '';
          }}
        />
        <button
          onClick={async () => {
            try {
              const res = await api.openNativeFileDialog();
              if (res.file_path && !res.cancelled) {
                onSelectFile(res.file_path);
                return;
              }
            } catch {
              fileInputRef.current?.click();
            }
          }}
          disabled={loading}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-400/30 transition cursor-pointer disabled:opacity-50"
          title="打开本地量子化学文件（零拷贝直读，支持几GB大型文件）"
        >
          <FolderOpen className="w-3.5 h-3.5" />
          <span>打开文件</span>
        </button>

        {/* Multiwfn Official Manual & KB Drawer Trigger */}
        {onOpenManual && (
          <Tooltip content="查看 Multiwfn 3.8 官方在线手册、章节索引与 AI 知识库状态" title="Multiwfn 官方手册" position="bottom">
            <button
              onClick={onOpenManual}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs text-sky-200 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-400/30 transition cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5 text-sky-400" />
              <span className="hidden md:inline">官方手册</span>
            </button>
          </Tooltip>
        )}

        {/* Ctrl+K Command Palette Trigger */}
        <Tooltip content="快速检索 Multiwfn 全部主菜单与子功能模块" title="全局命令调色板" shortcut="Ctrl+K" position="bottom">
          <button
            onClick={onOpenPalette}
            className="flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs text-slate-300 bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 transition cursor-pointer"
          >
            <Search className="w-3.5 h-3.5 text-slate-400" />
            <span className="hidden sm:inline">命令检索</span>
            <kbd className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700 font-mono">
              Ctrl+K
            </kbd>
          </button>
        </Tooltip>

        {/* Global Appearance: font size + font family + color schemes */}
        <div className="relative" ref={appearanceRef}>
          <button
            type="button"
            onClick={() => setAppearanceOpen((v) => !v)}
            title={appearanceOpen ? undefined : '全局字体大小、字体与深浅色配色'}
            aria-expanded={appearanceOpen}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs border transition cursor-pointer ${
              appearanceOpen
                ? 'bg-sky-500/20 border-sky-400/50 text-sky-100'
                : 'bg-slate-900/90 hover:bg-slate-800 border-slate-700/80 text-slate-300'
            }`}
          >
            <Palette className="w-3.5 h-3.5 text-sky-400" />
            <span className="hidden lg:inline">外观</span>
          </button>
          {appearanceOpen && (
            <div className="absolute right-0 top-full mt-2 w-[26rem] max-w-[calc(100vw-1.5rem)] max-h-[85vh] overflow-y-auto glass-panel rounded-2xl p-3.5 space-y-2.5 z-[80] border border-sky-500/35 shadow-2xl">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                  <Type className="w-3.5 h-3.5 text-sky-400" />
                  全局字体大小
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-mono text-sky-300">{appearance.fontSize}px</span>
                  <button
                    type="button"
                    onClick={() =>
                      updateAppearance({
                        fontSize: FONT_SIZE_DEFAULT,
                        theme: 'deep-space',
                        fontFamily: 'system',
                        customFont: '',
                      })
                    }
                    className="text-[10px] px-1.5 py-0.5 rounded border border-slate-700 text-slate-400 hover:text-slate-100 hover:border-slate-500 flex items-center gap-0.5 cursor-pointer"
                    title="恢复默认字号、字体与配色"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    重置
                  </button>
                </div>
              </div>
              <input
                type="range"
                min={FONT_SIZE_MIN}
                max={FONT_SIZE_MAX}
                step={1}
                value={appearance.fontSize}
                onChange={(e) => updateAppearance({ fontSize: Number(e.target.value) })}
                className="w-full accent-sky-400 cursor-pointer"
                aria-label="全局字体大小"
              />
              <div className="flex items-center justify-between gap-1 text-[10.5px]">
                {[
                  { label: '紧凑', px: 14 },
                  { label: '标准', px: 16 },
                  { label: '舒适', px: 18 },
                  { label: '大号', px: 20 },
                  { label: '超大', px: 24 },
                ].map((item) => (
                  <button
                    key={item.px}
                    type="button"
                    onClick={() => updateAppearance({ fontSize: item.px })}
                    className={`flex-1 px-1 py-1 rounded-lg border transition cursor-pointer whitespace-nowrap ${
                      appearance.fontSize === item.px
                        ? 'bg-sky-500/20 border-sky-400/50 text-sky-200 font-semibold'
                        : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {item.px}px
                  </button>
                ))}
              </div>

              {/* Font Family Selector */}
              <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                <div className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                  <Type className="w-3.5 h-3.5 text-sky-400" />
                  全局字体选择
                </div>
                <select
                  aria-label="全局字体选择"
                  value={appearance.fontFamily}
                  onChange={(e) => updateAppearance({ fontFamily: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-sky-400 cursor-pointer"
                >
                  {FONT_PRESETS.map((f) => (
                    <option key={f.id} value={f.id} className="bg-slate-950 text-slate-100">
                      {f.name} — {f.sample}
                    </option>
                  ))}
                  <option value="custom" className="bg-slate-950 text-slate-100">
                    自定义系统字体名…
                  </option>
                </select>
                {appearance.fontFamily === 'custom' && (
                  <input
                    type="text"
                    value={appearance.customFont || ''}
                    onChange={(e) => updateAppearance({ customFont: e.target.value })}
                    placeholder="例如：Noto Serif SC / HarmonyOS Sans SC / Palatino"
                    className="w-full px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-sky-400"
                  />
                )}
              </div>

              <div className="pt-2 border-t border-slate-800/80 space-y-2">
                <div className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                  <Palette className="w-3.5 h-3.5 text-sky-400" />
                  全局配色方案（暗色 6 套 · 亮白 3 套）
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {THEME_PRESETS.map((theme) => {
                    const active = appearance.theme === theme.id;
                    return (
                      <button
                        key={theme.id}
                        type="button"
                        onClick={() => updateAppearance({ theme: theme.id })}
                        className={`p-2 rounded-xl border text-left transition cursor-pointer ${
                          active
                            ? 'bg-sky-500/15 border-sky-400/60'
                            : 'bg-slate-950/60 border-slate-800 hover:border-slate-600'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1">
                            {theme.swatch.map((c) => (
                              <span
                                key={c}
                                className="w-3 h-3 rounded-full border border-slate-500/40"
                                style={{ backgroundColor: c }}
                              />
                            ))}
                          </div>
                          {active && <Check className="w-3 h-3 text-sky-400" />}
                        </div>
                        <div className="mt-1 text-[11px] font-semibold text-slate-200">{theme.name}</div>
                        <div className="text-[10px] text-slate-500 leading-tight">{theme.desc}</div>
                      </button>
                    );
                  })}
                </div>
                <p className="text-[10px] text-slate-500 leading-snug">
                  字体、字号（12–26px）与深浅色主题即时生效并自动保存；导出论文图片始终保持纯净独立背景，不受界面外观影响。
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Engine Status Pill */}
        <Tooltip
          content={health?.multiwfn_path ? `内核路径: ${health.multiwfn_path}` : '未检测到 Multiwfn.exe，请在配置中指定路径'}
          title="计算内核状态"
          position="bottom"
        >
          <div
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs border ${
              health?.multiwfn_found
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
            }`}
          >
            {health?.multiwfn_found ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5" />
            )}
            <span className="hidden lg:inline font-medium">
              {loading ? '计算中...' : health?.multiwfn_found ? 'Multiwfn 3.8 就绪' : '未配置内核'}
            </span>
            <Cpu className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-sky-400' : ''}`} />
          </div>
        </Tooltip>
      </div>
    </header>
  );
};

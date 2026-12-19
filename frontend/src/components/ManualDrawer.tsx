import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Globe,
  GripHorizontal,
  Search,
  Table2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import {
  CAPABILITY_MATRIX,
  WAVECRAFT_MANUAL_SECTIONS,
  type ManualSection,
} from '../data/wavecraftManual';

interface ManualInfo {
  official_links: {
    manual_pdf: string;
    manual_page: string;
    download?: string;
    overview?: string;
    homepage: string;
    forum_zh: string;
    forum_en: string;
    sobereva_blog: string;
  };
  wavecraft_manual_online?: string;
  local_manual_detected: boolean;
  local_manual_path?: string | null;
  sobko_kb_detected: boolean;
  sobko_kb_path?: string | null;
  chapters: Array<{
    section: string;
    title: string;
    menu_path: string;
    summary: string;
    url: string;
  }>;
}

type ManualTab = 'wavecraft' | 'matrix' | 'multiwfn';

const MANUAL_WIDTH_KEY = 'wavecraft.manual.drawerWidth';

function defaultDrawerWidth(): number {
  if (typeof window === 'undefined') return 720;
  return Math.min(760, Math.max(420, Math.round(window.innerWidth * 0.78)));
}

function clampDrawerWidth(w: number): number {
  if (typeof window === 'undefined') return w;
  const min = Math.min(380, window.innerWidth - 24);
  const max = Math.max(min, window.innerWidth - 32);
  return Math.min(max, Math.max(min, w));
}

function sectionMatches(section: ManualSection, q: string): boolean {
  if (!q) return true;
  const haystack = [
    section.tag,
    section.title,
    section.summary,
    ...section.steps,
    ...(section.tips || []),
    ...(section.code || []),
  ]
    .join('\n')
    .toLowerCase();
  return haystack.includes(q);
}

export const ManualDrawer: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const [info, setInfo] = useState<ManualInfo | null>(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<ManualTab>('wavecraft');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ quickstart: true });
  const [copiedSnippet, setCopiedSnippet] = useState<string | null>(null);
  const [drawerWidth, setDrawerWidth] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(MANUAL_WIDTH_KEY);
      if (raw) {
        const n = Number(raw);
        if (Number.isFinite(n) && n > 0) return clampDrawerWidth(n);
      }
    } catch {
      // ignore storage errors
    }
    return defaultDrawerWidth();
  });
  const drawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || info) return;
    api
      .getManualInfo()
      .then((res) => setInfo(res))
      .catch(() => {
        // fallback links are rendered regardless
      });
  }, [open, info]);

  useEffect(() => {
    if (!open) return;
    const onResize = () => setDrawerWidth((w) => clampDrawerWidth(w));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = drawerWidth;
    const onMove = (ev: PointerEvent) => {
      const delta = startX - ev.clientX;
      setDrawerWidth(clampDrawerWidth(startW + delta));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  useEffect(() => {
    if (!open) return;
    try {
      localStorage.setItem(MANUAL_WIDTH_KEY, String(Math.round(drawerWidth)));
    } catch {
      // ignore storage errors
    }
  }, [drawerWidth, open]);

  const q = query.trim().toLowerCase();

  const filteredSections = useMemo(
    () => WAVECRAFT_MANUAL_SECTIONS.filter((s) => sectionMatches(s, q)),
    [q]
  );

  const filteredChapters = useMemo(() => {
    const chapters = info?.chapters || [];
    if (!q) return chapters;
    return chapters.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.section.toLowerCase().includes(q) ||
        c.summary.toLowerCase().includes(q) ||
        c.menu_path.toLowerCase().includes(q)
    );
  }, [info, q]);

  const filteredMatrix = useMemo(() => {
    if (!q) return CAPABILITY_MATRIX;
    return CAPABILITY_MATRIX.filter((row) =>
      Object.values(row).join(' ').toLowerCase().includes(q)
    );
  }, [q]);

  const copySnippet = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSnippet(text);
      window.setTimeout(() => setCopiedSnippet((prev) => (prev === text ? null : prev)), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  if (!open) return null;

  const manualPdf =
    info?.official_links.manual_pdf ||
    'http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf';
  const manualPage = info?.official_links.manual_page || 'http://sobereva.com/multiwfn/manual/';
  const downloadPage = info?.official_links.download || 'http://sobereva.com/multiwfn/download.html';
  const onlineManual = info?.wavecraft_manual_online || 'https://yangdw2024.github.io/WaveCraft/manual.html';

  const tabs: Array<{ id: ManualTab; label: string; icon: React.ReactNode; count: number }> = [
    {
      id: 'wavecraft',
      label: 'WaveCraft 中文手册',
      icon: <BookOpen className="w-3.5 h-3.5" />,
      count: filteredSections.length,
    },
    {
      id: 'matrix',
      label: '格式能力矩阵',
      icon: <Table2 className="w-3.5 h-3.5" />,
      count: filteredMatrix.length,
    },
    {
      id: 'multiwfn',
      label: 'Multiwfn 官方章节',
      icon: <BookOpen className="w-3.5 h-3.5" />,
      count: filteredChapters.length,
    },
  ];

  return (
    <div
      className="fixed inset-0 z-[110] bg-black/60 backdrop-blur-xs flex justify-end"
      onClick={onClose}
    >
      <div
        ref={drawerRef}
        style={{ width: drawerWidth, maxWidth: 'calc(100vw - 16px)' }}
        className="relative h-full bg-[#0b1120] border-l border-slate-700/90 shadow-2xl flex flex-col text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drag-resize handle on left edge */}
        <div
          onPointerDown={startResize}
          title="拖动调整手册面板宽度（自动记忆）"
          className="absolute left-0 top-0 bottom-0 w-2 cursor-col-resize group z-10 flex items-center justify-center hover:bg-sky-500/20 transition"
        >
          <GripHorizontal className="w-3 h-3 text-slate-600 group-hover:text-sky-300 rotate-90" />
        </div>

        {/* Header */}
        <div className="pl-4 pr-3 py-3 border-b border-slate-800 flex items-center justify-between gap-2 bg-slate-900/90">
          <div className="flex items-center gap-2 min-w-0">
            <BookOpen className="w-4 h-4 text-sky-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-100 truncate">
                WaveCraft 使用手册与 Multiwfn 权威资料
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                中文完整手册 · 格式能力矩阵 · 官方章节索引与在线入口（面板宽度可拖拽调整）
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
            aria-label="关闭手册"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Official Links & Status */}
        <div className="p-3.5 border-b border-slate-800/80 space-y-2.5 bg-slate-950/40">
          <div className="flex flex-wrap gap-1.5 text-[11px]">
            <a
              href={onlineManual}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 font-semibold inline-flex items-center gap-1 transition"
            >
              <Globe className="w-3 h-3" />
              <span>WaveCraft 在线手册</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={manualPage}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 font-semibold inline-flex items-center gap-1 transition"
            >
              <span>Multiwfn 官方 HTML 手册</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={manualPdf}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 inline-flex items-center gap-1 transition"
            >
              <span>官方手册 PDF</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={downloadPage}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 inline-flex items-center gap-1 transition"
            >
              <span>Multiwfn 下载页</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={info?.official_links.forum_zh || 'http://bbs.keinsci.com/wfn'}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 inline-flex items-center gap-1 transition"
            >
              <span>思想家公社论坛</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={info?.official_links.sobereva_blog || 'http://sobereva.com/'}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 inline-flex items-center gap-1 transition"
            >
              <span>Sobereva 博客</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
            <span className="inline-flex items-center gap-1 text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>WaveCraft 内置中文手册：已启用</span>
            </span>
            <span className="inline-flex items-center gap-1 text-sky-300">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>AI 官方手册内置索引：已启用</span>
            </span>
            {info?.local_manual_detected && (
              <span
                className="inline-flex items-center gap-1 text-cyan-300"
                title={info.local_manual_path || ''}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>已检测到本地手册 PDF</span>
              </span>
            )}
            {info?.sobko_kb_detected && (
              <span
                className="inline-flex items-center gap-1 text-violet-300"
                title={info.sobko_kb_path || ''}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Sobko 本地知识库已连接</span>
              </span>
            )}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="检索使用步骤、格式能力、报错排查或 Multiwfn 章节（如 formchk / IGMH / CLI / ESP）..."
              className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700/80 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-400"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer transition border ${
                  tab === t.id
                    ? 'bg-sky-500/20 text-sky-200 border-sky-400/50'
                    : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
                <span className="font-mono text-[10px] opacity-70">{t.count}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
          {tab === 'wavecraft' && (
            <>
              {q && (
                <div className="text-[11px] text-slate-400 px-1">
                  在「WaveCraft 中文手册」中匹配到 {filteredSections.length} /{' '}
                  {WAVECRAFT_MANUAL_SECTIONS.length} 节；可切换上方其他标签页继续检索。
                </div>
              )}
              {filteredSections.map((section) => {
                const isOpen = q ? true : !!expanded[section.id];
                return (
                  <div
                    key={section.id}
                    className="rounded-xl bg-slate-900/75 border border-slate-800 hover:border-sky-500/40 transition overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpanded((prev) => ({ ...prev, [section.id]: !isOpen }))
                      }
                      className="w-full text-left p-3 space-y-1.5 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-400/30">
                          {section.tag}
                        </span>
                        <span className="text-slate-400">
                          {isOpen ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                        </span>
                      </div>
                      <div className="text-xs font-bold text-slate-100">{section.title}</div>
                      <p className="text-[11px] text-slate-300 leading-relaxed">
                        {section.summary}
                      </p>
                    </button>
                    {isOpen && (
                      <div className="px-3 pb-3 space-y-2 border-t border-slate-800/80 pt-2.5">
                        <ol className="space-y-1.5">
                          {section.steps.map((step, idx) => (
                            <li
                              key={idx}
                              className="flex gap-2 text-[11px] leading-relaxed text-slate-300"
                            >
                              <span className="shrink-0 mt-0.5 w-4 h-4 rounded bg-slate-800 border border-slate-700 text-[9px] font-mono text-sky-300 flex items-center justify-center">
                                {idx + 1}
                              </span>
                              <span className="break-words">{step}</span>
                            </li>
                          ))}
                        </ol>

                        {section.code && section.code.length > 0 && (
                          <div className="relative rounded-lg bg-[#050a14] border border-slate-800 p-2.5 pr-9">
                            <pre className="text-[10.5px] leading-relaxed font-mono text-emerald-200 whitespace-pre-wrap break-all">
                              {section.code.join('\n')}
                            </pre>
                            <button
                              type="button"
                              onClick={() => copySnippet(section.code!.join('\n'))}
                              title="复制命令"
                              className="absolute top-2 right-2 p-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                            >
                              {copiedSnippet === section.code.join('\n') ? (
                                <Check className="w-3 h-3 text-emerald-300" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                        )}

                        {section.tips && section.tips.length > 0 && (
                          <div className="rounded-lg bg-amber-500/8 border border-amber-400/25 p-2.5 space-y-1">
                            <div className="text-[10px] font-semibold text-amber-300">
                              提示与注意
                            </div>
                            {section.tips.map((tip, idx) => (
                              <p key={idx} className="text-[11px] leading-relaxed text-slate-300">
                                • {tip}
                              </p>
                            ))}
                          </div>
                        )}

                        {section.links && section.links.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            {section.links.map((link) => (
                              <a
                                key={link.url}
                                href={link.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10.5px] text-sky-200"
                              >
                                <span>{link.label}</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              {filteredSections.length === 0 && (
                <div className="text-center text-xs text-slate-500 py-8">
                  未匹配到相关使用说明，请尝试其他关键词，或切换到「Multiwfn 官方章节」/ 打开在线手册。
                </div>
              )}
            </>
          )}

          {tab === 'matrix' && (
            <div className="space-y-2.5">
              <div className="rounded-xl bg-slate-900/75 border border-slate-800 p-3 text-[11px] text-slate-300 leading-relaxed">
                下表概括不同输入格式原生支持的能力。带 * 的项取决于该文件是否实际包含对应结果（例如 Gaussian 日志中存在
                <span className="font-mono text-sky-300"> Frequencies </span>
                或 <span className="font-mono text-sky-300">Excited State </span>
                记录）；文件中心会依据本次真实解析结果给出逐项可用性与补救命令。
              </div>
              <div className="rounded-xl border border-slate-800 overflow-x-auto">
                <table className="w-full text-left text-[10.5px] border-collapse min-w-[640px]">
                  <thead>
                    <tr className="bg-slate-900 text-slate-300">
                      <th className="px-2.5 py-2 font-semibold border-b border-slate-800">格式</th>
                      <th className="px-2.5 py-2 font-semibold border-b border-slate-800">几何</th>
                      <th className="px-2.5 py-2 font-semibold border-b border-slate-800">波函数分析</th>
                      <th className="px-2.5 py-2 font-semibold border-b border-slate-800">轨道能级</th>
                      <th className="px-2.5 py-2 font-semibold border-b border-slate-800">振动光谱</th>
                      <th className="px-2.5 py-2 font-semibold border-b border-slate-800">电子光谱</th>
                      <th className="px-2.5 py-2 font-semibold border-b border-slate-800">热化学</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredMatrix.map((row) => (
                      <tr
                        key={row.format}
                        className="align-top border-b border-slate-800/70 last:border-b-0 hover:bg-slate-900/60"
                      >
                        <td className="px-2.5 py-2 font-mono text-sky-200 whitespace-nowrap">
                          {row.format}
                        </td>
                        <td className="px-2.5 py-2 text-slate-300">{row.geometry}</td>
                        <td className="px-2.5 py-2 text-slate-300">{row.wavefunction}</td>
                        <td className="px-2.5 py-2 text-slate-300">{row.orbitalLevels}</td>
                        <td className="px-2.5 py-2 text-slate-300">{row.vibrational}</td>
                        <td className="px-2.5 py-2 text-slate-300">{row.excited}</td>
                        <td className="px-2.5 py-2 text-slate-300">{row.thermo}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="space-y-1.5">
                {filteredMatrix.map((row) => (
                  <div
                    key={row.format}
                    className="rounded-lg bg-slate-900/60 border border-slate-800 px-3 py-2 text-[10.5px] leading-relaxed"
                  >
                    <span className="font-mono text-sky-300">{row.format}</span>
                    <span className="text-slate-300">：{row.note}</span>
                  </div>
                ))}
              </div>
              {filteredMatrix.length === 0 && (
                <div className="text-center text-xs text-slate-500 py-8">
                  未匹配到格式条目，请尝试格式后缀或关键词（如 fchk / gaussian / orca）。
                </div>
              )}
            </div>
          )}

          {tab === 'multiwfn' && (
            <>
              {filteredChapters.map((ch) => (
                <div
                  key={ch.section}
                  className="p-3 rounded-xl bg-slate-900/75 border border-slate-800 hover:border-sky-500/40 transition space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-400/30">
                      {ch.section}
                    </span>
                    <span className="text-[10px] font-mono text-emerald-300 truncate">
                      {ch.menu_path}
                    </span>
                  </div>
                  <div className="text-xs font-bold text-slate-100">{ch.title}</div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">{ch.summary}</p>
                  <a
                    href={ch.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[10.5px] text-sky-300 hover:text-sky-200"
                  >
                    <span>打开官方手册对应章节</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              ))}
              {filteredChapters.length === 0 && (
                <div className="text-center text-xs text-slate-500 py-8">
                  未匹配到相关章节，请尝试其他关键词或直接打开上方官方 HTML / PDF 手册（路径：
                  sobereva.com/multiwfn/manual/）。
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

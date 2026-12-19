import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, CheckCircle2, ExternalLink, Search, X } from 'lucide-react';
import { api } from '../api/client';

interface ManualInfo {
  official_links: {
    manual_pdf: string;
    manual_page: string;
    homepage: string;
    forum_zh: string;
    forum_en: string;
    sobereva_blog: string;
  };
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

export const ManualDrawer: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const [info, setInfo] = useState<ManualInfo | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open || info) return;
    api
      .getManualInfo()
      .then((res) => setInfo(res))
      .catch(() => {
        // fallback handled by empty state
      });
  }, [open, info]);

  const filtered = useMemo(() => {
    const chapters = info?.chapters || [];
    const q = query.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.section.toLowerCase().includes(q) ||
        c.summary.toLowerCase().includes(q) ||
        c.menu_path.toLowerCase().includes(q)
    );
  }, [info, query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[110] bg-black/60 backdrop-blur-xs flex justify-end"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[540px] h-full bg-[#0b1120] border-l border-slate-700/90 shadow-2xl flex flex-col text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 bg-slate-900/90">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-sky-400" />
            <div>
              <h2 className="text-sm font-bold text-slate-100">
                Multiwfn 3.8 官方手册与权威知识库
              </h2>
              <p className="text-[11px] text-slate-400">
                已与 AI 智能体 RAG / Sobko 知识库联动，提供官方章节引用
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Official Links & Status */}
        <div className="p-4 border-b border-slate-800/80 space-y-2.5 bg-slate-950/40">
          <div className="flex flex-wrap gap-1.5 text-[11px]">
            <a
              href={info?.official_links.manual_pdf || 'http://sobereva.com/multiwfn/misc/Multiwfn_3.8_dev.pdf'}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 font-semibold inline-flex items-center gap-1 transition"
            >
              <span>在线官方手册 PDF</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={info?.official_links.manual_page || 'http://sobereva.com/multiwfn/manual.html'}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 inline-flex items-center gap-1 transition"
            >
              <span>手册下载页</span>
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
              <span>AI 官方手册内置索引：已启用</span>
            </span>
            {info?.local_manual_detected && (
              <span className="inline-flex items-center gap-1 text-cyan-300" title={info.local_manual_path || ''}>
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>已检测到本地手册 PDF</span>
              </span>
            )}
            {info?.sobko_kb_detected && (
              <span className="inline-flex items-center gap-1 text-violet-300" title={info.sobko_kb_path || ''}>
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
              placeholder="检索手册章节、功能号或关键词（如 IGMH / RESP / ESP / AIM / Mayer）..."
              className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700/80 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-400"
            />
          </div>
        </div>

        {/* Chapters list */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {filtered.map((ch) => (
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
            </div>
          ))}
          {filtered.length === 0 && (
            <div className="text-center text-xs text-slate-500 py-8">
              未匹配到相关章节，请尝试其他关键词或直接打开上方官方 PDF 手册。
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

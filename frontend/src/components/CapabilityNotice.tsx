import React, { useState } from 'react';
import { AlertTriangle, BookOpen, ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import type { MoleculeInspection } from '../types/quantum';
import { getUnavailableItems } from '../utils/formatCapabilities';

interface CapabilityNoticeProps {
  inspection: MoleculeInspection | null;
  /** Capability keys that the surrounding workspace needs, e.g. ['orbital_surface'] */
  needs: string[];
  title?: string;
  className?: string;
  defaultOpen?: boolean;
}

/**
 * Compact, collapsible format-aware notice shown inside analysis workspaces
 * whenever the currently loaded file cannot support the requested analysis.
 * Collapses to a single slim bar by default so it never crowds the workspace.
 */
export const CapabilityNotice: React.FC<CapabilityNoticeProps> = ({
  inspection,
  needs,
  title,
  className = '',
  defaultOpen = false,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const res = getUnavailableItems(inspection, needs);
  if (!res || res.unavailable.length === 0) return null;
  const { summary, unavailable } = res;
  const caps = summary.caps;
  const hints = Array.from(
    new Set(
      unavailable
        .map((it) => it.hint)
        .filter((h): h is string => !!h && h.trim().length > 0)
    )
  );
  return (
    <div
      className={`rounded-xl border border-amber-400/35 bg-amber-500/10 text-xs overflow-hidden ${className}`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-amber-500/5 transition cursor-pointer"
      >
        <div className="flex items-center gap-1.5 text-amber-200 font-semibold min-w-0">
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0" />
          )}
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {title ||
              `当前文件暂不支持：${unavailable.map((u) => u.label).join('、')}`}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-900/70 border border-slate-700 text-slate-300">
            {inspection?.file_name} · {caps.format_family}
            {caps.converted_from ? ` · ${caps.converted_from}` : ''}
          </span>
          <span className="text-[10.5px] text-amber-200/90">
            {open ? '收起' : '展开说明与补救'}
          </span>
        </div>
      </button>

      {open && (
        <div className="px-3.5 pb-3 pt-2 border-t border-amber-400/20 space-y-2">
          {caps.wavefunction_note && (
            <p className="text-[11.5px] leading-relaxed text-slate-300">
              {caps.wavefunction_note}
            </p>
          )}

          {unavailable.some((u) => u.detail) && (
            <div className="space-y-1">
              {unavailable.map((u) => (
                <div key={u.key} className="text-[11px] text-slate-300 leading-relaxed">
                  <span className="text-amber-200 font-medium">{u.label}：</span>
                  <span>{u.detail}</span>
                </div>
              ))}
            </div>
          )}

          {hints.length > 0 && (
            <div className="rounded-lg bg-slate-950/55 border border-slate-800 px-3 py-2 space-y-1">
              <div className="text-[10.5px] font-semibold text-amber-300">
                原因与解决建议
              </div>
              {hints.map((h, idx) => (
                <p key={idx} className="text-[11px] leading-relaxed text-slate-300 break-words">
                  • {h}
                </p>
              ))}
            </div>
          )}

          {caps.remediation.length > 0 && hints.length === 0 && (
            <div className="rounded-lg bg-slate-950/55 border border-slate-800 px-3 py-2 space-y-1">
              {caps.remediation.map((r, idx) => (
                <p key={idx} className="text-[11px] leading-relaxed text-slate-300 break-words">
                  • {r}
                </p>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <a
              href="https://yangdw2024.github.io/WaveCraft/manual.html#formats"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10.5px] text-sky-200"
            >
              <BookOpen className="w-3 h-3" />
              <span>查看格式能力矩阵与补救步骤</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <span className="text-[10.5px] text-slate-400">
              也可在「文件中心」的「格式能力详情」面板查看逐项状态。
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

export default CapabilityNotice;

import React, { useState } from 'react';
import { Check, FileCode, FileJson, FileSpreadsheet, FileText, Table2 } from 'lucide-react';

interface ExportToolbarProps {
  title: string;
  rows?: Record<string, any>[];
  rawText?: string;
}

function downloadBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function formatCell(v: any): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '—';
    return Number.isInteger(v) ? String(v) : v.toFixed(4).replace(/\.?0+$/, '');
  }
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function escapeLatex(s: string): string {
  return s
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&%$#_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildLatexThreeLineTable(title: string, rows: Record<string, any>[]): string {
  const keys = Object.keys(rows[0]);
  const colSpec = keys.map((_, i) => (i === 0 ? 'l' : 'r')).join('');
  const header = keys.map((k) => `\\textbf{${escapeLatex(k)}}`).join(' & ') + ' \\\\';
  const body = rows
    .map((r) => keys.map((k) => escapeLatex(formatCell(r[k]))).join(' & ') + ' \\\\')
    .join('\n    ');
  return [
    '% Requires \\usepackage{booktabs}',
    '\\begin{table}[htbp]',
    '  \\centering',
    `  \\caption{${escapeLatex(title)}}`,
    `  \\begin{tabular}{${colSpec}}`,
    '    \\toprule',
    `    ${header}`,
    '    \\midrule',
    `    ${body}`,
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table}',
    '',
  ].join('\n');
}

function buildMarkdownTable(rows: Record<string, any>[]): string {
  const keys = Object.keys(rows[0]);
  const sep = keys.map((_, i) => (i === 0 ? ':---' : '---:'));
  const lines = [
    `| ${keys.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...rows.map((r) => `| ${keys.map((k) => formatCell(r[k]).replace(/\|/g, '\\|')).join(' | ')} |`),
  ];
  return lines.join('\n') + '\n';
}

function buildWordThreeLineHtml(title: string, rows: Record<string, any>[]): string {
  const keys = Object.keys(rows[0]);
  const ths = keys
    .map(
      (k, i) =>
        `<th style="padding:4px 8px;text-align:${i === 0 ? 'left' : 'right'};font-weight:700;border-top:1.5pt solid #000;border-bottom:0.75pt solid #000;">${escapeHtml(k)}</th>`
    )
    .join('');
  const trs = rows
    .map((r, rIdx) => {
      const isLast = rIdx === rows.length - 1;
      const tds = keys
        .map(
          (k, i) =>
            `<td style="padding:3px 8px;text-align:${i === 0 ? 'left' : 'right'};${isLast ? 'border-bottom:1.5pt solid #000;' : ''}">${escapeHtml(formatCell(r[k]))}</td>`
        )
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('\n');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="font-family:'Times New Roman',SimSun,serif;font-size:9pt;"><p style="font-weight:700;margin:0 0 4pt 0;">Table. ${escapeHtml(title)}</p><table style="border-collapse:collapse;width:100%;font-size:8.5pt;"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></body></html>`;
}

export const ExportToolbar: React.FC<ExportToolbarProps> = ({
  title,
  rows,
  rawText,
}) => {
  const [copiedWord, setCopiedWord] = useState(false);

  if (!rawText && (!rows || rows.length === 0)) {
    return null;
  }
  const safeName = title.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]+/g, '_');

  const handleCsv = () => {
    if (!rows || rows.length === 0) return;
    const keys = Object.keys(rows[0]);
    const csv = [
      keys.join(','),
      ...rows.map((r) =>
        keys
          .map((k) => {
            const v = r[k] ?? '';
            const s = (typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/"/g, '""');
            return s.includes(',') || s.includes('\n') ? `"${s}"` : s;
          })
          .join(',')
      ),
    ].join('\n');
    downloadBlob(`${safeName}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8');
  };

  const handleJson = () => {
    const payload = rows && rows.length > 0 ? rows : { title, rawText };
    downloadBlob(
      `${safeName}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8'
    );
  };

  const handleLatex = () => {
    if (!rows || rows.length === 0) return;
    downloadBlob(`${safeName}_table.tex`, buildLatexThreeLineTable(title, rows), 'application/x-tex;charset=utf-8');
  };

  const handleWordThreeLine = async () => {
    if (!rows || rows.length === 0) return;
    const html = buildWordThreeLineHtml(title, rows);
    const md = buildMarkdownTable(rows);
    try {
      if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([md], { type: 'text/plain' }),
          }),
        ]);
        setCopiedWord(true);
        setTimeout(() => setCopiedWord(false), 2000);
        return;
      }
    } catch {
      // Fallback to direct HTML download for opening in Word
    }
    downloadBlob(`${safeName}_ACS_table.html`, html, 'text/html;charset=utf-8');
  };

  const handleTxt = () => {
    const text =
      rawText ||
      (rows ? rows.map((r) => JSON.stringify(r)).join('\n') : '');
    downloadBlob(`${safeName}.txt`, text, 'text/plain;charset=utf-8');
  };

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {rows && rows.length > 0 && (
        <>
          <button
            onClick={handleCsv}
            title="导出 UTF-8 BOM CSV（Excel / Origin 直接打开不乱码）"
            className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-slate-800/90 hover:bg-emerald-500/20 text-slate-300 hover:text-emerald-300 border border-slate-700 hover:border-emerald-500/40 transition cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
          <button
            onClick={handleWordThreeLine}
            title="复制 ACS/JPCL 标准学术三线表，直接 Ctrl+V 粘贴到 Word / WPS"
            className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-slate-800/90 hover:bg-amber-500/20 text-slate-300 hover:text-amber-300 border border-slate-700 hover:border-amber-500/40 transition cursor-pointer"
          >
            {copiedWord ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Table2 className="w-3.5 h-3.5" />}
            <span>{copiedWord ? '已复制三线表' : 'Word三线表'}</span>
          </button>
          <button
            onClick={handleLatex}
            title="导出 LaTeX booktabs 三线表 (.tex)"
            className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-slate-800/90 hover:bg-indigo-500/20 text-slate-300 hover:text-indigo-300 border border-slate-700 hover:border-indigo-500/40 transition cursor-pointer"
          >
            <FileCode className="w-3.5 h-3.5" />
            <span>LaTeX</span>
          </button>
        </>
      )}
      <button
        onClick={handleJson}
        className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-slate-800/90 hover:bg-sky-500/20 text-slate-300 hover:text-sky-300 border border-slate-700 hover:border-sky-500/40 transition cursor-pointer"
      >
        <FileJson className="w-3.5 h-3.5" />
        <span>JSON</span>
      </button>
      {rawText && (
        <button
          onClick={handleTxt}
          className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-slate-800/90 hover:bg-violet-500/20 text-slate-300 hover:text-violet-300 border border-slate-700 hover:border-violet-500/40 transition cursor-pointer"
        >
          <FileText className="w-3.5 h-3.5" />
          <span>原始输出</span>
        </button>
      )}
    </div>
  );
};

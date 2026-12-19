import React, { useRef, useState } from 'react';
import { GripHorizontal, Maximize2, Minimize2 } from 'lucide-react';

export interface ResizablePanelProps {
  children: React.ReactNode;
  header?: React.ReactNode;
  storageKey?: string;
  defaultHeight?: number;
  minHeight?: number;
  maxHeight?: number;
  className?: string;
  bodyClassName?: string;
  allowMaximize?: boolean;
}

/**
 * Universal vertically-resizable & maximizable panel (matching Molecule3DCanvas UX).
 * Uses `flex flex-col` so the inner body (`flex-1 min-h-0`) ALWAYS fills the panel
 * dynamically with zero dead whitespace when dragged taller or shorter.
 */
export const ResizablePanel: React.FC<ResizablePanelProps> = ({
  children,
  header,
  storageKey,
  defaultHeight = 360,
  minHeight = 140,
  maxHeight = 4000,
  className = '',
  bodyClassName = '',
  allowMaximize = true,
}) => {
  const [height, setHeight] = useState<number>(() => {
    if (storageKey) {
      try {
        const saved = localStorage.getItem(`wavecraft_panel_h_${storageKey}`);
        if (saved) {
          const parsed = parseInt(saved, 10);
          if (!isNaN(parsed) && parsed >= minHeight && parsed <= maxHeight) {
            return parsed;
          }
        }
      } catch {
        // ignore
      }
    }
    if (typeof window !== 'undefined' && window.innerHeight > 0) {
      return Math.max(minHeight, Math.min(defaultHeight, Math.round(window.innerHeight * 0.6)));
    }
    return defaultHeight;
  });

  const [isDragging, setIsDragging] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const dragStartY = useRef(0);
  const dragStartH = useRef(0);

  const onDragStart = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
    dragStartY.current = e.clientY;
    dragStartH.current = height;

    const onMove = (ev: MouseEvent) => {
      const next = Math.max(minHeight, Math.min(maxHeight, dragStartH.current + (ev.clientY - dragStartY.current)));
      setHeight(next);
      if (storageKey) {
        try {
          localStorage.setItem(`wavecraft_panel_h_${storageKey}`, String(Math.round(next)));
        } catch {
          // ignore
        }
      }
    };
    const onUp = () => {
      setIsDragging(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      className={
        isMaximized
          ? 'fixed inset-3 z-50 glass-panel rounded-2xl border border-sky-500/40 shadow-2xl flex flex-col overflow-hidden bg-[#0a101e]'
          : `glass-panel rounded-2xl flex flex-col overflow-hidden min-w-0 ${className}`
      }
      style={isMaximized ? undefined : { height: `${height}px` }}
    >
      {header && (
        <div className="shrink-0 px-4 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2 flex-wrap bg-slate-950/35">
          <div className="flex-1 min-w-0 flex items-center justify-between gap-2 flex-wrap">
            {header}
          </div>
          {allowMaximize && (
            <button
              type="button"
              onClick={() => setIsMaximized((v) => !v)}
              title={isMaximized ? '还原面板尺寸' : '全屏展开该面板'}
              className="shrink-0 p-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-sky-300 cursor-pointer transition"
            >
              {isMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      )}

      <div className={`flex-1 min-h-0 overflow-y-auto ${bodyClassName}`}>{children}</div>

      {!isMaximized && (
        <div
          onMouseDown={onDragStart}
          onDoubleClick={() => {
            const resetH = Math.max(minHeight, Math.min(defaultHeight, maxHeight));
            setHeight(resetH);
            if (storageKey) {
              try {
                localStorage.setItem(`wavecraft_panel_h_${storageKey}`, String(resetH));
              } catch {
                // ignore
              }
            }
          }}
          title="上下拖拽自由调节面板高度（双击恢复默认高度）"
          className={`shrink-0 h-3.5 w-full bg-slate-950/90 hover:bg-sky-500/20 border-t border-slate-800/80 cursor-ns-resize flex items-center justify-center transition-colors group select-none ${
            isDragging ? 'bg-sky-500/30 border-sky-400/50' : ''
          }`}
        >
          <div className="flex items-center gap-1.5 text-slate-500 group-hover:text-sky-300 transition-colors">
            <GripHorizontal className="w-3.5 h-3.5" />
            <span className="text-[10px] font-mono opacity-0 group-hover:opacity-100 transition-opacity">
              {height}px (上下拖拽调高 · 双击还原)
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

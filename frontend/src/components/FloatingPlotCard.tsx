import React, { useEffect, useRef, useState } from 'react';
import { GripHorizontal, RotateCcw, X } from 'lucide-react';

interface FloatingPlotCardProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  storageKey?: string;
  initialPosition?: { x: number; y: number };
  widthClass?: string;
  onReset?: () => void;
  children: React.ReactNode;
}

/**
 * Non-blocking, draggable floating settings card for scientific plots.
 * Triggered by a toolbar button or right-clicking the plot canvas so controls
 * never clutter or bury the chart itself.
 */
export const FloatingPlotCard: React.FC<FloatingPlotCardProps> = ({
  open,
  onClose,
  title,
  subtitle,
  storageKey,
  initialPosition,
  widthClass = 'w-[min(880px,94vw)]',
  onReset,
  children,
}) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const resizeRef = useRef<{
    axis: 'x' | 'y' | 'xy';
    startX: number;
    startY: number;
    startW: number;
    startH: number;
  } | null>(null);

  const loadInitialPos = () => {
    if (storageKey) {
      try {
        const raw = localStorage.getItem(`wc_float_pos_${storageKey}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Number.isFinite(parsed?.x) && Number.isFinite(parsed?.y)) {
            return {
              x: Math.max(8, Math.min(window.innerWidth - 260, parsed.x)),
              y: Math.max(8, Math.min(window.innerHeight - 120, parsed.y)),
            };
          }
        }
      } catch {
        // ignore storage errors
      }
    }
    if (initialPosition) return initialPosition;
    return {
      x: Math.max(24, Math.min(window.innerWidth - 800, 120)),
      y: Math.max(64, 110),
    };
  };

  const loadInitialSize = (): { w: number; h: number } | null => {
    if (!storageKey) return null;
    try {
      const raw = localStorage.getItem(`wc_float_size_${storageKey}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Number.isFinite(parsed?.w) && Number.isFinite(parsed?.h)) {
          return {
            w: Math.max(320, Math.min(window.innerWidth - 16, parsed.w)),
            h: Math.max(200, Math.min(window.innerHeight - 16, parsed.h)),
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return null;
  };

  const [pos, setPos] = useState<{ x: number; y: number }>(() =>
    typeof window !== 'undefined' ? loadInitialPos() : { x: 100, y: 100 }
  );
  const [size, setSize] = useState<{ w: number; h: number } | null>(() =>
    typeof window !== 'undefined' ? loadInitialSize() : null
  );

  useEffect(() => {
    if (!open) return;
    setPos((prev) => ({
      x: Math.max(8, Math.min(window.innerWidth - 260, prev.x)),
      y: Math.max(8, Math.min(window.innerHeight - 120, prev.y)),
    }));
    setSize((prev) =>
      prev
        ? {
            w: Math.max(320, Math.min(window.innerWidth - 16, prev.w)),
            h: Math.max(200, Math.min(window.innerHeight - 16, prev.h)),
          }
        : null
    );
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onMove = (e: PointerEvent) => {
      if (resizeRef.current) {
        const { axis, startX, startY, startW, startH } = resizeRef.current;
        const maxW = Math.max(320, window.innerWidth - pos.x - 8);
        const maxH = Math.max(200, window.innerHeight - pos.y - 8);
        const nextW =
          axis === 'x' || axis === 'xy'
            ? Math.max(320, Math.min(maxW, startW + (e.clientX - startX)))
            : startW;
        const nextH =
          axis === 'y' || axis === 'xy'
            ? Math.max(200, Math.min(maxH, startH + (e.clientY - startY)))
            : startH;
        setSize({ w: Math.round(nextW), h: Math.round(nextH) });
        return;
      }
      if (!dragRef.current) return;
      const nx = Math.max(8, Math.min(window.innerWidth - 180, e.clientX - dragRef.current.dx));
      const ny = Math.max(8, Math.min(window.innerHeight - 60, e.clientY - dragRef.current.dy));
      setPos({ x: nx, y: ny });
    };
    const onUp = () => {
      if (resizeRef.current) {
        resizeRef.current = null;
        if (storageKey) {
          setSize((latest) => {
            if (latest) {
              try {
                localStorage.setItem(`wc_float_size_${storageKey}`, JSON.stringify(latest));
              } catch {
                // ignore
              }
            }
            return latest;
          });
        }
        return;
      }
      if (!dragRef.current) return;
      dragRef.current = null;
      if (storageKey) {
        setPos((latest) => {
          try {
            localStorage.setItem(`wc_float_pos_${storageKey}`, JSON.stringify(latest));
          } catch {
            // ignore
          }
          return latest;
        });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [open, storageKey, pos.x, pos.y]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const startResize = (axis: 'x' | 'y' | 'xy') => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = cardRef.current?.getBoundingClientRect();
    if (!rect) return;
    resizeRef.current = {
      axis,
      startX: e.clientX,
      startY: e.clientY,
      startW: rect.width,
      startH: rect.height,
    };
  };

  if (!open) return null;

  return (
    <div
      ref={cardRef}
      style={
        size
          ? { left: pos.x, top: pos.y, width: size.w, height: size.h }
          : { left: pos.x, top: pos.y }
      }
      className={`fixed z-50 ${size ? 'max-w-[96vw] max-h-[92vh]' : `${widthClass} max-h-[82vh]`} flex flex-col rounded-2xl border border-sky-500/40 bg-[#080f1d]/95 backdrop-blur-md shadow-2xl shadow-black/60`}
    >
      <div
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          dragRef.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y };
        }}
        className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-slate-800 cursor-move select-none rounded-t-2xl bg-slate-900/70"
      >
        <div className="flex items-center gap-2 min-w-0">
          <GripHorizontal className="w-4 h-4 text-sky-400 shrink-0" />
          <span className="text-xs font-bold text-slate-100 truncate">{title}</span>
          {subtitle && (
            <span className="text-[10.5px] text-slate-400 truncate hidden sm:inline">
              {subtitle}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {onReset && (
            <button
              type="button"
              onClick={onReset}
              className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10.5px] text-slate-300 inline-flex items-center gap-1 cursor-pointer"
              title="恢复默认绘图参数"
            >
              <RotateCcw className="w-3 h-3" />
              <span>重置</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
            title="关闭浮窗 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
      <div className="overflow-y-auto px-3 pt-3 pb-5 flex-1 min-h-0">{children}</div>
      {/* Right edge resize handle */}
      <div
        onPointerDown={startResize('x')}
        className="absolute top-10 right-0 bottom-4 w-1.5 cursor-ew-resize hover:bg-sky-400/40 transition-colors"
        title="拖动调整宽度"
      />
      {/* Bottom edge resize handle */}
      <div
        onPointerDown={startResize('y')}
        className="absolute left-4 right-4 bottom-0 h-1.5 cursor-ns-resize hover:bg-sky-400/40 transition-colors"
        title="拖动调整高度"
      />
      {/* Bottom-right corner resize handle (double-click to reset size) */}
      <div
        onPointerDown={startResize('xy')}
        onDoubleClick={() => {
          setSize(null);
          if (storageKey) {
            try {
              localStorage.removeItem(`wc_float_size_${storageKey}`);
            } catch {
              // ignore
            }
          }
        }}
        className="absolute right-0 bottom-0 w-4 h-4 cursor-nwse-resize rounded-br-2xl flex items-end justify-end p-0.5 text-slate-500 hover:text-sky-300"
        title="拖动调节浮窗大小（双击恢复默认尺寸）"
      >
        <svg viewBox="0 0 10 10" className="w-2.5 h-2.5" aria-hidden="true">
          <path d="M9 1L1 9M9 5L5 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </div>
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { Pipette, Plus, X } from 'lucide-react';

const BASIC_COLORS: string[] = [
  // Row 1
  '#000000', '#800000', '#004000', '#804000', '#008000', '#808000', '#00c000', '#80c000',
  // Row 2
  '#000040', '#800040', '#004040', '#804040', '#008040', '#808040', '#00c040', '#80c040',
  // Row 3
  '#0000ff', '#8000ff', '#0040ff', '#8040ff', '#0080ff', '#8080ff', '#00c0c0', '#80e0c0',
  // Row 4
  '#202020', '#ff0000', '#404040', '#ff4000', '#006000', '#ff8000', '#808080', '#ffff00',
  // Row 5
  '#000080', '#ff0080', '#400080', '#ff4080', '#008080', '#ff8080', '#c0c0c0', '#ffff80',
  // Row 6
  '#4040ff', '#ff00ff', '#6060ff', '#ff80ff', '#38bdf8', '#f0abfc', '#2dd4bf', '#ffffff',
];

const CUSTOM_COLORS_KEY = 'wavecraft_custom_palette_colors_v1';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.trim().replace(/^#/, '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return { r: 237, g: 28, b: 36 };
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const to2 = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

// H: 0..359, S: 0..255, V: 0..255 (Qt/Windows classic convention)
function rgbToHsv255(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rf = r / 255;
  const gf = g / 255;
  const bf = b / 255;
  const max = Math.max(rf, gf, bf);
  const min = Math.min(rf, gf, bf);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === rf) h = ((gf - bf) / d + (gf < bf ? 6 : 0)) * 60;
    else if (max === gf) h = ((bf - rf) / d + 2) * 60;
    else h = ((rf - gf) / d + 4) * 60;
  }
  const s = max <= 1e-6 ? 0 : (d / max) * 255;
  const v = max * 255;
  return {
    h: Math.round(h) % 360,
    s: Math.round(s),
    v: Math.round(v),
  };
}

function hsv255ToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const hf = ((h % 360) + 360) % 360;
  const sf = clamp(s, 0, 255) / 255;
  const vf = clamp(v, 0, 255) / 255;
  const c = vf * sf;
  const x = c * (1 - Math.abs(((hf / 60) % 2) - 1));
  const m = vf - c;
  let rf = 0;
  let gf = 0;
  let bf = 0;
  if (hf < 60) [rf, gf, bf] = [c, x, 0];
  else if (hf < 120) [rf, gf, bf] = [x, c, 0];
  else if (hf < 180) [rf, gf, bf] = [0, c, x];
  else if (hf < 240) [rf, gf, bf] = [0, x, c];
  else if (hf < 300) [rf, gf, bf] = [x, 0, c];
  else [rf, gf, bf] = [c, 0, x];
  return {
    r: Math.round((rf + m) * 255),
    g: Math.round((gf + m) * 255),
    b: Math.round((bf + m) * 255),
  };
}

function loadCustomColors(): string[] {
  try {
    const raw = localStorage.getItem(CUSTOM_COLORS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const out = parsed.slice(0, 16).map((c) => (typeof c === 'string' ? c : ''));
        while (out.length < 16) out.push('');
        return out;
      }
    }
  } catch {
    // ignore
  }
  return Array(16).fill('');
}

export interface ColorPickerDialogProps {
  open: boolean;
  value: string;
  title?: string;
  onConfirm: (hex: string) => void;
  onCancel: () => void;
}

export const ColorPickerDialog: React.FC<ColorPickerDialogProps> = ({
  open,
  value,
  title = '选择颜色 / Select Color',
  onConfirm,
  onCancel,
}) => {
  const initRgb = hexToRgb(value);
  const initHsv = rgbToHsv255(initRgb.r, initRgb.g, initRgb.b);

  const [rgb, setRgb] = useState(initRgb);
  const [hsv, setHsv] = useState(initHsv);
  const [alpha, setAlpha] = useState(255);
  const [hexInput, setHexInput] = useState(rgbToHex(initRgb.r, initRgb.g, initRgb.b));
  const [customColors, setCustomColors] = useState<string[]>(loadCustomColors);
  const [selectedCustomIdx, setSelectedCustomIdx] = useState(0);

  const fieldRef = useRef<HTMLCanvasElement>(null);
  const valRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const nextRgb = hexToRgb(value);
    const nextHsv = rgbToHsv255(nextRgb.r, nextRgb.g, nextRgb.b);
    setRgb(nextRgb);
    setHsv(nextHsv);
    setHexInput(rgbToHex(nextRgb.r, nextRgb.g, nextRgb.b));
  }, [open, value]);

  // Draw 2D Hue (x: 359..0 matching Qt dialog) x Saturation (y: 255..0) spectrum
  useEffect(() => {
    if (!open) return;
    const canvas = fieldRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const img = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const s = Math.round((1 - y / (h - 1)) * 255);
      for (let x = 0; x < w; x++) {
        const hue = Math.round((x / (w - 1)) * 359);
        const c = hsv255ToRgb(hue, s, 255);
        const idx = (y * w + x) * 4;
        img.data[idx] = c.r;
        img.data[idx + 1] = c.g;
        img.data[idx + 2] = c.b;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [open]);

  if (!open) return null;

  const applyRgb = (r: number, g: number, b: number) => {
    const cr = clamp(Math.round(r), 0, 255);
    const cg = clamp(Math.round(g), 0, 255);
    const cb = clamp(Math.round(b), 0, 255);
    setRgb({ r: cr, g: cg, b: cb });
    setHsv(rgbToHsv255(cr, cg, cb));
    setHexInput(rgbToHex(cr, cg, cb));
  };

  const applyHsv = (h: number, s: number, v: number) => {
    const ch = ((Math.round(h) % 360) + 360) % 360;
    const cs = clamp(Math.round(s), 0, 255);
    const cv = clamp(Math.round(v), 0, 255);
    setHsv({ h: ch, s: cs, v: cv });
    const nextRgb = hsv255ToRgb(ch, cs, cv);
    setRgb(nextRgb);
    setHexInput(rgbToHex(nextRgb.r, nextRgb.g, nextRgb.b));
  };

  const applyHex = (hex: string) => {
    const next = hexToRgb(hex);
    setRgb(next);
    setHsv(rgbToHsv255(next.r, next.g, next.b));
    setHexInput(rgbToHex(next.r, next.g, next.b));
  };

  const handleFieldPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = fieldRef.current;
    if (!canvas) return;
    const pick = (ev: PointerEvent | React.PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = clamp((ev.clientX - rect.left) / rect.width, 0, 1);
      const y = clamp((ev.clientY - rect.top) / rect.height, 0, 1);
      applyHsv(x * 359, (1 - y) * 255, hsv.v);
    };
    pick(e);
    const onMove = (ev: PointerEvent) => pick(ev);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleValPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const bar = valRef.current;
    if (!bar) return;
    const pick = (ev: PointerEvent | React.PointerEvent) => {
      const rect = bar.getBoundingClientRect();
      const y = clamp((ev.clientY - rect.top) / rect.height, 0, 1);
      applyHsv(hsv.h, hsv.s, (1 - y) * 255);
    };
    pick(e);
    const onMove = (ev: PointerEvent) => pick(ev);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleAddToCustom = () => {
    const currentHex = rgbToHex(rgb.r, rgb.g, rgb.b);
    const next = [...customColors];
    next[selectedCustomIdx] = currentHex;
    setCustomColors(next);
    setSelectedCustomIdx((selectedCustomIdx + 1) % 16);
    try {
      localStorage.setItem(CUSTOM_COLORS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleEyeDropper = async () => {
    const ED = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper;
    if (!ED) return;
    try {
      const res = await new ED().open();
      if (res?.sRGBHex) applyHex(res.sRGBHex);
    } catch {
      // cancelled
    }
  };

  const pureHueRgb = hsv255ToRgb(hsv.h, hsv.s, 255);
  const pureHueHex = rgbToHex(pureHueRgb.r, pureHueRgb.g, pureHueRgb.b);
  const currentHex = rgbToHex(rgb.r, rgb.g, rgb.b);
  const crossX = `${(hsv.h / 359) * 100}%`;
  const crossY = `${(1 - hsv.s / 255) * 100}%`;
  const valY = `${(1 - hsv.v / 255) * 100}%`;
  const hasEyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window;

  return (
    <div
      className="fixed inset-0 z-[120] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-[600px] rounded-2xl bg-[#0e1526] border border-slate-700/90 shadow-2xl text-slate-100 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Titlebar */}
        <div className="flex items-center justify-between px-4 py-2.5 bg-slate-900/90 border-b border-slate-800">
          <span className="text-xs font-bold tracking-wide text-slate-100">{title}</span>
          <button
            onClick={onCancel}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 grid grid-cols-1 sm:grid-cols-[215px_1fr] gap-4">
          {/* Left column: Basic colors + Pick Screen Color + Custom colors */}
          <div className="flex flex-col gap-3">
            <div>
              <div className="text-[11px] font-semibold text-slate-300 mb-1.5">基本颜色 (Basic colors)</div>
              <div className="grid grid-cols-8 gap-1">
                {BASIC_COLORS.map((c, idx) => (
                  <button
                    key={`${c}-${idx}`}
                    type="button"
                    onClick={() => applyHex(c)}
                    title={c}
                    className={`h-5 rounded-[3px] border cursor-pointer transition-transform hover:scale-110 ${
                      currentHex.toLowerCase() === c.toLowerCase()
                        ? 'border-white ring-1 ring-sky-400'
                        : 'border-slate-700/80'
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={handleEyeDropper}
              disabled={!hasEyeDropper}
              title={hasEyeDropper ? '从屏幕任意位置吸取颜色' : '当前浏览器不支持 EyeDropper 屏幕吸色'}
              className="w-full py-1.5 px-2.5 rounded-lg bg-slate-800/90 hover:bg-slate-700/90 disabled:opacity-45 border border-slate-700 text-xs text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer transition"
            >
              <Pipette className="w-3.5 h-3.5 text-sky-400" />
              <span>屏幕取色 (Pick Screen Color)</span>
            </button>

            <div>
              <div className="text-[11px] font-semibold text-slate-300 mb-1.5">自定义颜色 (Custom colors)</div>
              <div className="grid grid-cols-8 gap-1 mb-2">
                {customColors.map((c, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setSelectedCustomIdx(idx);
                      if (c) applyHex(c);
                    }}
                    title={c || `自定义槽位 #${idx + 1}`}
                    className={`h-5 rounded-[3px] border cursor-pointer ${
                      selectedCustomIdx === idx
                        ? 'border-sky-400 ring-1 ring-sky-400/60'
                        : 'border-slate-700/80'
                    }`}
                    style={{ backgroundColor: c || '#1e293b' }}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={handleAddToCustom}
                className="w-full py-1.5 px-2.5 rounded-lg bg-slate-800/90 hover:bg-slate-700/90 border border-slate-700 text-xs text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer transition"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400" />
                <span>添加到自定义颜色</span>
              </button>
            </div>
          </div>

          {/* Right column: 2D HSV Spectrum + Value bar + Numeric Inputs */}
          <div className="flex flex-col gap-3">
            <div className="flex gap-2.5 h-44">
              {/* 2D Spectrum */}
              <div className="relative flex-1 rounded-lg overflow-hidden border border-slate-700 cursor-crosshair select-none">
                <canvas
                  ref={fieldRef}
                  width={240}
                  height={160}
                  onPointerDown={handleFieldPointer}
                  className="w-full h-full block"
                />
                <div
                  className="absolute w-3.5 h-3.5 -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ left: crossX, top: crossY }}
                >
                  <div className="w-full h-full rounded-full border-2 border-white shadow-[0_0_2px_rgba(0,0,0,0.9)]" />
                </div>
              </div>

              {/* Value / Brightness Vertical Bar */}
              <div
                ref={valRef}
                onPointerDown={handleValPointer}
                className="relative w-6 rounded-lg border border-slate-700 cursor-ns-resize select-none"
                style={{
                  background: `linear-gradient(to bottom, ${pureHueHex} 0%, #000000 100%)`,
                }}
              >
                <div
                  className="absolute -left-1 -right-1 h-1.5 -translate-y-1/2 bg-white border border-slate-900 rounded-xs shadow pointer-events-none"
                  style={{ top: valY }}
                />
              </div>
            </div>

            {/* Preview + HSV/RGB/Alpha/HTML */}
            <div className="grid grid-cols-[64px_1fr] gap-3 items-stretch">
              <div
                className="rounded-lg border border-slate-600 shadow-inner"
                style={{
                  backgroundColor: currentHex,
                  opacity: alpha / 255,
                }}
                title={`当前颜色 ${currentHex}`}
              />

              <div className="grid grid-cols-2 gap-x-2.5 gap-y-1.5 text-[11px]">
                <label className="flex items-center justify-between gap-1 text-slate-300">
                  <span>Hue:</span>
                  <input
                    type="number"
                    min={0}
                    max={359}
                    value={hsv.h}
                    onChange={(e) => applyHsv(Number(e.target.value), hsv.s, hsv.v)}
                    className="w-16 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-right text-slate-100"
                  />
                </label>
                <label className="flex items-center justify-between gap-1 text-slate-300">
                  <span>Red:</span>
                  <input
                    type="number"
                    min={0}
                    max={255}
                    value={rgb.r}
                    onChange={(e) => applyRgb(Number(e.target.value), rgb.g, rgb.b)}
                    className="w-16 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-right text-slate-100"
                  />
                </label>

                <label className="flex items-center justify-between gap-1 text-slate-300">
                  <span>Sat:</span>
                  <input
                    type="number"
                    min={0}
                    max={255}
                    value={hsv.s}
                    onChange={(e) => applyHsv(hsv.h, Number(e.target.value), hsv.v)}
                    className="w-16 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-right text-slate-100"
                  />
                </label>
                <label className="flex items-center justify-between gap-1 text-slate-300">
                  <span>Green:</span>
                  <input
                    type="number"
                    min={0}
                    max={255}
                    value={rgb.g}
                    onChange={(e) => applyRgb(rgb.r, Number(e.target.value), rgb.b)}
                    className="w-16 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-right text-slate-100"
                  />
                </label>

                <label className="flex items-center justify-between gap-1 text-slate-300">
                  <span>Val:</span>
                  <input
                    type="number"
                    min={0}
                    max={255}
                    value={hsv.v}
                    onChange={(e) => applyHsv(hsv.h, hsv.s, Number(e.target.value))}
                    className="w-16 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-right text-slate-100"
                  />
                </label>
                <label className="flex items-center justify-between gap-1 text-slate-300">
                  <span>Blue:</span>
                  <input
                    type="number"
                    min={0}
                    max={255}
                    value={rgb.b}
                    onChange={(e) => applyRgb(rgb.r, rgb.g, Number(e.target.value))}
                    className="w-16 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-right text-slate-100"
                  />
                </label>

                <label className="col-span-2 flex items-center justify-between gap-2 text-slate-300">
                  <span>Alpha channel:</span>
                  <input
                    type="number"
                    min={0}
                    max={255}
                    value={alpha}
                    onChange={(e) => setAlpha(clamp(Number(e.target.value) || 0, 0, 255))}
                    className="w-24 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-right text-slate-100"
                  />
                </label>

                <label className="col-span-2 flex items-center justify-between gap-2 text-slate-300">
                  <span>HTML:</span>
                  <input
                    type="text"
                    value={hexInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setHexInput(val);
                      if (/^#?[0-9a-fA-F]{6}$/.test(val.trim())) {
                        applyHex(val);
                      }
                    }}
                    className="flex-1 px-2 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-slate-100"
                  />
                </label>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-4 py-2.5 bg-slate-900/80 border-t border-slate-800">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer transition"
          >
            取消 (Cancel)
          </button>
          <button
            type="button"
            onClick={() => onConfirm(currentHex)}
            className="px-5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs cursor-pointer transition shadow-sm"
          >
            确定 (OK)
          </button>
        </div>
      </div>
    </div>
  );
};

export interface ColorSwatchButtonProps {
  value: string;
  onChange: (hex: string) => void;
  title?: string;
  label?: string;
  className?: string;
}

export const ColorSwatchButton: React.FC<ColorSwatchButtonProps> = ({
  value,
  onChange,
  title = '打开专业调色板',
  label,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={title}
        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 text-[11px] text-slate-200 cursor-pointer transition ${className}`}
      >
        <span
          className="w-3.5 h-3.5 rounded-sm border border-white/30 shrink-0 shadow-xs"
          style={{ backgroundColor: value }}
        />
        {label && <span className="truncate">{label}</span>}
      </button>
      <ColorPickerDialog
        open={open}
        value={value}
        title={title}
        onConfirm={(hex) => {
          onChange(hex);
          setOpen(false);
        }}
        onCancel={() => setOpen(false)}
      />
    </>
  );
};

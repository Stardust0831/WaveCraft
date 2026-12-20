/**
 * Publication-grade scientific figure utilities for WaveCraft.
 *
 * Implements the verified VMD/OPV Blue-White-Red (BWR) electrostatic potential (ESP)
 * dual-unit colorbar specification:
 * - Blue  (#1a1aff, RGB 0.10, 0.10, 1.00): negative ESP / electron-rich
 * - White (#ffffff, RGB 1.00, 1.00, 1.00): midpoint of [min, max]
 * - Red   (#ff1a1a, RGB 1.00, 0.10, 0.10): positive ESP / electron-deficient
 * - Exact CODATA unit conversions: 1 a.u. = 627.509474 kcal/mol = 27.211386 eV
 */

export const HARTREE_TO_KCAL = 627.5094740631;
export const HARTREE_TO_EV = 27.211386245988;

export type SecondaryEspUnit = 'a.u.' | 'eV';
export type PublicationBgMode = 'transparent' | 'white' | 'dark';

export interface DualUnitTick {
  fraction: number; // 0.0 .. 1.0
  valueAu: number;
  valueKcal: number;
  valueSecondary: number;
  labelKcal: string;
  labelSecondary: string;
}

export function auToKcal(valAu: number): number {
  return valAu * HARTREE_TO_KCAL;
}

export function auToEv(valAu: number): number {
  return valAu * HARTREE_TO_EV;
}

export function formatSigned(val: number, decimals: number): string {
  const label = val.toFixed(decimals);
  if (Number(label) === 0) return (0).toFixed(decimals);
  return val > 0 ? `+${label}` : label;
}

export function buildBgrColorbarTicks(minAu: number, maxAu: number) {
  return [
    { frac: 0, label: formatSigned(minAu, 2) },
    { frac: 0.5, label: formatSigned((minAu + maxAu) / 2, 2) },
    { frac: 1, label: formatSigned(maxAu, 2) },
  ];
}

/**
 * Compute evenly spaced dual-unit colorbar ticks for ESP range [minAu, maxAu].
 */
export function buildDualUnitTicks(
  minAu: number,
  maxAu: number,
  secondaryUnit: SecondaryEspUnit = 'a.u.',
  tickCount = 5
): DualUnitTick[] {
  const n = Math.max(2, tickCount);
  const ticks: DualUnitTick[] = [];
  for (let i = 0; i < n; i++) {
    const frac = i / (n - 1);
    const valAu = minAu + (maxAu - minAu) * frac;
    const valKcal = auToKcal(valAu);
    const valSec = secondaryUnit === 'eV' ? auToEv(valAu) : valAu;
    ticks.push({
      fraction: frac,
      valueAu: valAu,
      valueKcal: valKcal,
      valueSecondary: valSec,
      labelKcal: formatSigned(valKcal, 1),
      labelSecondary: secondaryUnit === 'eV' ? formatSigned(valSec, 2) : formatSigned(valSec, 3),
    });
  }
  return ticks;
}

export interface DrawColorbarOptions {
  x: number;
  y: number;
  width: number;
  barHeight: number;
  minAu: number;
  maxAu: number;
  colorScale: 'bwr' | 'bgr';
  secondaryUnit: SecondaryEspUnit;
  darkText: boolean;
  scaleFactor?: number;
}

/**
 * Render a crisp, publication-ready horizontal dual-unit colorbar onto a 2D Canvas context.
 * Top axis: kcal/mol (for BWR) or sign(lambda2)rho (for BGR).
 * Bottom axis: secondary unit (a.u. or eV), positioned with guaranteed non-overlapping clearance.
 */
export function drawPublicationColorbar(
  ctx: CanvasRenderingContext2D,
  opts: DrawColorbarOptions
): void {
  const s = opts.scaleFactor ?? 1;
  const textColor = opts.darkText ? '#0f172a' : '#f1f5f9';
  const subColor = opts.darkText ? '#334155' : '#cbd5e1';
  const borderColor = opts.darkText ? '#1e293b' : '#94a3b8';

  ctx.save();

  // Gradient bar
  const grad = ctx.createLinearGradient(opts.x, 0, opts.x + opts.width, 0);
  if (opts.colorScale === 'bwr') {
    // Verified VMD BWR: Blue (0.10, 0.10, 1.00) -> Pure White -> Red (1.00, 0.10, 0.10)
    grad.addColorStop(0.0, '#1a1aff');
    grad.addColorStop(0.5, '#ffffff');
    grad.addColorStop(1.0, '#ff1a1a');
  } else {
    // Official Multiwfn/VMD BGR for NCI/IGMH sign(lambda2)rho (IGM_inter.vmd)
    grad.addColorStop(0.0, '#0000ff');
    grad.addColorStop(0.5, '#00ff00');
    grad.addColorStop(1.0, '#ff0000');
  }

  ctx.fillStyle = grad;
  ctx.fillRect(opts.x, opts.y, opts.width, opts.barHeight);
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = Math.max(1, 1.5 * s);
  ctx.strokeRect(opts.x, opts.y, opts.width, opts.barHeight);

  const fontSize = Math.round(13 * s);
  const titleFontSize = Math.round(14 * s);
  const tickLen = 6 * s;

  ctx.textAlign = 'center';
  ctx.lineWidth = Math.max(1, 1.2 * s);
  ctx.strokeStyle = borderColor;

  if (opts.colorScale === 'bwr') {
    const ticks = buildDualUnitTicks(opts.minAu, opts.maxAu, opts.secondaryUnit, 5);

    // Top unit title (kcal/mol)
    ctx.font = `700 ${titleFontSize}px "Segoe UI", Arial, sans-serif`;
    ctx.fillStyle = textColor;
    ctx.textBaseline = 'bottom';
    ctx.fillText(
      'ESP (kcal/mol)',
      opts.x + opts.width / 2,
      opts.y - tickLen - fontSize - 10 * s
    );

    // Bottom unit title (a.u. or eV)
    ctx.font = `600 ${titleFontSize}px "Segoe UI", Arial, sans-serif`;
    ctx.fillStyle = subColor;
    ctx.textBaseline = 'top';
    ctx.fillText(
      `ESP (${opts.secondaryUnit})`,
      opts.x + opts.width / 2,
      opts.y + opts.barHeight + tickLen + fontSize + 10 * s
    );

    ctx.font = `600 ${fontSize}px Consolas, "Courier New", monospace`;
    for (const tk of ticks) {
      const tx = opts.x + tk.fraction * opts.width;

      // Top tick + kcal/mol label
      ctx.beginPath();
      ctx.moveTo(tx, opts.y);
      ctx.lineTo(tx, opts.y - tickLen);
      ctx.stroke();
      ctx.fillStyle = textColor;
      ctx.textBaseline = 'bottom';
      ctx.fillText(tk.labelKcal, tx, opts.y - tickLen - 3 * s);

      // Bottom tick + secondary unit label
      ctx.beginPath();
      ctx.moveTo(tx, opts.y + opts.barHeight);
      ctx.lineTo(tx, opts.y + opts.barHeight + tickLen);
      ctx.stroke();
      ctx.fillStyle = subColor;
      ctx.textBaseline = 'top';
      ctx.fillText(tk.labelSecondary, tx, opts.y + opts.barHeight + tickLen + 4 * s);
    }
  } else {
    // BGR colorbar for NCI / IGMH
    const bgrTicks = buildBgrColorbarTicks(opts.minAu, opts.maxAu);
    ctx.font = `700 ${titleFontSize}px "Segoe UI", Arial, sans-serif`;
    ctx.fillStyle = textColor;
    ctx.textBaseline = 'bottom';
    ctx.fillText('sign(λ₂)ρ (a.u.)', opts.x + opts.width / 2, opts.y - tickLen - 4 * s);

    ctx.font = `600 ${fontSize}px Consolas, "Courier New", monospace`;
    for (const tk of bgrTicks) {
      const tx = opts.x + tk.frac * opts.width;
      ctx.beginPath();
      ctx.moveTo(tx, opts.y + opts.barHeight);
      ctx.lineTo(tx, opts.y + opts.barHeight + tickLen);
      ctx.stroke();
      ctx.fillStyle = textColor;
      ctx.textBaseline = 'top';
      ctx.fillText(tk.label, tx, opts.y + opts.barHeight + tickLen + 4 * s);
    }
  }

  ctx.restore();
}

/**
 * Render a standalone high-DPI (300 DPI equivalent) dual-unit BWR colorbar PNG data URL.
 */
export function renderStandaloneColorbarPng(
  minAu: number,
  maxAu: number,
  colorScale: 'bwr' | 'bgr' = 'bwr',
  secondaryUnit: SecondaryEspUnit = 'a.u.',
  bgMode: PublicationBgMode = 'transparent'
): string {
  const scale = 2.5;
  const width = Math.round(720 * scale);
  const height = Math.round(160 * scale);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  if (bgMode === 'white') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  } else if (bgMode === 'dark') {
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, width, height);
  }

  const padX = Math.round(64 * scale);
  const barW = width - padX * 2;
  const barH = Math.round(28 * scale);
  const barY = Math.round((height - barH) / 2);

  drawPublicationColorbar(ctx, {
    x: padX,
    y: barY,
    width: barW,
    barHeight: barH,
    minAu,
    maxAu,
    colorScale,
    secondaryUnit,
    darkText: bgMode !== 'dark',
    scaleFactor: scale,
  });

  return canvas.toDataURL('image/png');
}

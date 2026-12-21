export type EspBarColorMode =
  | 'solid'
  | 'bwr'
  | 'coolwarm'
  | 'rdbu'
  | 'multiwfn-rainbow'
  | 'viridis'
  | 'plasma'
  | 'inferno'
  | 'magma'
  | 'custom-gradient';

export interface EspBarPaletteDef {
  id: EspBarColorMode;
  label: string;
  preview: string;
}

export const ESP_BAR_PALETTES: EspBarPaletteDef[] = [
  { id: 'solid', label: '自定义单色', preview: 'linear-gradient(90deg, #1f77d0, #d63a3a)' },
  {
    id: 'bwr',
    label: 'BWR (VMD 蓝白红)',
    preview: 'linear-gradient(90deg, #0f41e1, #fcfcfc, #d71426)',
  },
  {
    id: 'coolwarm',
    label: 'Coolwarm (正负双极)',
    preview: 'linear-gradient(90deg, #3b4cc0, #f0f0f0, #b40426)',
  },
  {
    id: 'rdbu',
    label: 'RdBu (红蓝对比)',
    preview: 'linear-gradient(90deg, #67001f, #f7f7f7, #053061)',
  },
  {
    id: 'multiwfn-rainbow',
    label: 'Multiwfn 经典彩虹',
    preview: 'linear-gradient(90deg, #0c188c, #00ced1, #28cd41, #fae01e, #eb4824)',
  },
  {
    id: 'viridis',
    label: 'Viridis (感知均匀)',
    preview: 'linear-gradient(90deg, #440154, #21918c, #fde725)',
  },
  {
    id: 'plasma',
    label: 'Plasma (高对比紫橙)',
    preview: 'linear-gradient(90deg, #0d0887, #cc4778, #f0f921)',
  },
  {
    id: 'inferno',
    label: 'Inferno (黑金高动态)',
    preview: 'linear-gradient(90deg, #000004, #bc3754, #fcffa4)',
  },
  {
    id: 'magma',
    label: 'Magma (柔和高动态)',
    preview: 'linear-gradient(90deg, #000004, #b73779, #fcfdbf)',
  },
  {
    id: 'custom-gradient',
    label: '自定义三段渐变',
    preview: 'linear-gradient(90deg, #2563eb, #e2e8f0, #e11d48)',
  },
];

export const JOURNAL_MULTI_PALETTES: Record<string, { label: string; colors: string[] }> = {
  npg: {
    label: 'Nature / NPG',
    colors: ['#E64B35', '#4DBBD5', '#00A087', '#3C5488', '#F39B7F', '#8491B4'],
  },
  aaas: {
    label: 'Science / AAAS',
    colors: ['#3B4992', '#EE0000', '#008B45', '#631879', '#008280', '#BB0021'],
  },
  okabe: {
    label: 'Okabe-Ito (色盲友好)',
    colors: ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9'],
  },
  classic: {
    label: '科研经典',
    colors: ['#d63a3a', '#1f77d0', '#10b981', '#f59e0b', '#8b5cf6', '#06b6d4'],
  },
};

export const SOLID_SWATCHES = [
  '#1f77d0',
  '#d63a3a',
  '#059669',
  '#d97706',
  '#7c3aed',
  '#0891b2',
  '#db2777',
  '#475569',
];

type Rgb = [number, number, number];

const CONTINUOUS_STOPS: Record<
  Exclude<EspBarColorMode, 'solid' | 'custom-gradient'>,
  Rgb[]
> = {
  viridis: [
    [68, 1, 84],
    [59, 82, 139],
    [33, 145, 140],
    [94, 201, 98],
    [253, 231, 37],
  ],
  plasma: [
    [13, 8, 135],
    [126, 3, 168],
    [204, 71, 120],
    [248, 149, 64],
    [240, 249, 33],
  ],
  inferno: [
    [0, 0, 4],
    [87, 16, 110],
    [188, 55, 84],
    [249, 142, 9],
    [252, 255, 164],
  ],
  magma: [
    [0, 0, 4],
    [81, 18, 124],
    [183, 55, 121],
    [252, 137, 97],
    [252, 253, 191],
  ],
  'multiwfn-rainbow': [
    [12, 24, 140],
    [0, 122, 224],
    [0, 206, 209],
    [40, 205, 65],
    [250, 224, 30],
    [235, 72, 36],
    [165, 10, 25],
  ],
  coolwarm: [
    [59, 76, 192],
    [141, 176, 254],
    [226, 226, 226],
    [244, 154, 123],
    [180, 4, 38],
  ],
  rdbu: [
    [103, 0, 31],
    [214, 96, 77],
    [226, 226, 226],
    [67, 147, 195],
    [5, 48, 97],
  ],
  bwr: [
    [15, 65, 225],
    [105, 165, 250],
    [226, 232, 240],
    [250, 122, 112],
    [215, 20, 38],
  ],
};

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [128, 128, 128];
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return [128, 128, 128];
  return [r, g, b];
}

function rgbToHex([r, g, b]: Rgb): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function sampleStops(stops: Rgb[], t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (stops.length - 1);
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const c0 = stops[idx];
  const c1 = stops[Math.min(stops.length - 1, idx + 1)];
  return rgbToHex([
    c0[0] + (c1[0] - c0[0]) * frac,
    c0[1] + (c1[1] - c0[1]) * frac,
    c0[2] + (c1[2] - c0[2]) * frac,
  ]);
}

export function sampleEspBarColor(
  mode: EspBarColorMode,
  t: number,
  solidColor: string,
  customStops: [string, string, string],
): string {
  if (mode === 'solid') return solidColor;
  if (mode === 'custom-gradient') {
    return sampleStops(
      [hexToRgb(customStops[0]), hexToRgb(customStops[1]), hexToRgb(customStops[2])],
      t,
    );
  }
  return sampleStops(CONTINUOUS_STOPS[mode], t);
}

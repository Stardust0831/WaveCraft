export interface AppAppearance {
  fontSize: number;
  theme: string;
}

export interface ThemePreset {
  id: string;
  name: string;
  desc: string;
  swatch: [string, string, string];
}

export const FONT_SIZE_MIN = 13;
export const FONT_SIZE_MAX = 20;
export const FONT_SIZE_DEFAULT = 16;
export const APPEARANCE_STORAGE_KEY = 'wavecraft_appearance_v1';

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'deep-space',
    name: '深空蓝',
    desc: '默认科研暗色',
    swatch: ['#06090f', '#0f172a', '#38bdf8'],
  },
  {
    id: 'aurora-green',
    name: '翡翠极光',
    desc: '护眼绿松石色',
    swatch: ['#040f0c', '#0d221d', '#34d399'],
  },
  {
    id: 'midnight-violet',
    name: '午夜紫',
    desc: '低饱和紫罗兰',
    swatch: ['#0a0613', '#171029', '#a78bfa'],
  },
  {
    id: 'sunset-amber',
    name: '日暮琥珀',
    desc: '暖棕护眼配色',
    swatch: ['#0f0b07', '#241a10', '#fbbf24'],
  },
  {
    id: 'obsidian',
    name: '曜石黑',
    desc: '纯黑高对比 OLED',
    swatch: ['#000000', '#0d0f14', '#67e8f9'],
  },
  {
    id: 'nord-frost',
    name: '北欧冰川',
    desc: '冷灰青蓝学术风',
    swatch: ['#0a1219', '#15222d', '#8adbe6'],
  },
];

export function loadAppearance(): AppAppearance {
  const fallback: AppAppearance = { fontSize: FONT_SIZE_DEFAULT, theme: 'deep-space' };
  try {
    const raw = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<AppAppearance>;
    const fontSize = Number(parsed.fontSize);
    const theme = typeof parsed.theme === 'string' && THEME_PRESETS.some((t) => t.id === parsed.theme)
      ? parsed.theme
      : fallback.theme;
    return {
      fontSize:
        Number.isFinite(fontSize) && fontSize >= FONT_SIZE_MIN && fontSize <= FONT_SIZE_MAX
          ? Math.round(fontSize)
          : FONT_SIZE_DEFAULT,
      theme,
    };
  } catch {
    return fallback;
  }
}

export function applyAppearance(appearance: AppAppearance): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const clamped = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, appearance.fontSize));
  root.style.fontSize = `${clamped}px`;
  root.style.setProperty('--ui-font-scale', String(clamped / 16));
  root.setAttribute('data-theme', appearance.theme || 'deep-space');
}

export function saveAppearance(appearance: AppAppearance): void {
  try {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance));
  } catch {
    // ignore storage failures
  }
  applyAppearance(appearance);
}

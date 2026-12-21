export interface AppAppearance {
  fontSize: number;
  theme: string;
  fontFamily: string;
  customFont?: string;
}

export interface ThemePreset {
  id: string;
  name: string;
  desc: string;
  scheme: 'dark' | 'light';
  swatch: [string, string, string];
}

export interface FontPreset {
  id: string;
  name: string;
  sample: string;
  css: string;
}

export const FONT_SIZE_MIN = 12;
export const FONT_SIZE_MAX = 26;
export const FONT_SIZE_DEFAULT = 16;
export const APPEARANCE_STORAGE_KEY = 'wavecraft_appearance_v1';

export const FONT_PRESETS: FontPreset[] = [
  {
    id: 'system',
    name: '系统默认',
    sample: '清晰无衬线 · 科研首选',
    css: '"Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif',
  },
  {
    id: 'yahei',
    name: '微软雅黑 / 苹方',
    sample: '现代中文阅读优化',
    css: '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", sans-serif',
  },
  {
    id: 'kaiti',
    name: '楷体 (KaiTi)',
    sample: '温润书卷中文楷书',
    css: '"KaiTi", "STKaiti", "Kaiti SC", "DFKai-SB", "AR PL UKai CN", serif',
  },
  {
    id: 'songti',
    name: '宋体 (SimSun)',
    sample: '中文期刊论文正文风格',
    css: '"SimSun", "STSong", "Songti SC", "Noto Serif CJK SC", serif',
  },
  {
    id: 'times',
    name: 'Times New Roman',
    sample: 'ACS / Nature 英文学术衬线',
    css: '"Times New Roman", "Times", "SimSun", "Songti SC", serif',
  },
  {
    id: 'georgia',
    name: 'Georgia',
    sample: '高可读性人文衬线',
    css: '"Georgia", "Palatino Linotype", "Noto Serif CJK SC", serif',
  },
  {
    id: 'arial',
    name: 'Arial / Helvetica',
    sample: '国际顶刊图表无衬线',
    css: '"Arial", "Helvetica Neue", "Helvetica", "Microsoft YaHei", sans-serif',
  },
  {
    id: 'mono',
    name: '等宽编程字体',
    sample: 'JetBrains / Consolas',
    css: '"JetBrains Mono", "Cascadia Code", "Fira Code", "Consolas", "SFMono-Regular", monospace',
  },
];

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'deep-space',
    name: '深空蓝',
    desc: '默认科研暗色',
    scheme: 'dark',
    swatch: ['#06090f', '#0f172a', '#38bdf8'],
  },
  {
    id: 'aurora-green',
    name: '翡翠极光',
    desc: '中性底色 + 清透翠绿',
    scheme: 'dark',
    swatch: ['#080c0d', '#11191a', '#10b981'],
  },
  {
    id: 'midnight-violet',
    name: '午夜紫',
    desc: '低饱和紫罗兰',
    scheme: 'dark',
    swatch: ['#0a0613', '#171029', '#a78bfa'],
  },
  {
    id: 'sunset-amber',
    name: '日暮琥珀',
    desc: '中性炭底 + 亮朗暖橙',
    scheme: 'dark',
    swatch: ['#0b0a09', '#191614', '#f97316'],
  },
  {
    id: 'obsidian',
    name: '曜石黑',
    desc: '纯黑高对比 OLED',
    scheme: 'dark',
    swatch: ['#000000', '#0d0f14', '#67e8f9'],
  },
  {
    id: 'nord-frost',
    name: '北欧冰川',
    desc: '冷灰青蓝学术风',
    scheme: 'dark',
    swatch: ['#0a1219', '#15222d', '#8adbe6'],
  },
  {
    id: 'light-pure',
    name: '科研纯白',
    desc: '明亮通透 · 投影/截图首选',
    scheme: 'light',
    swatch: ['#f4f7fb', '#ffffff', '#0284c7'],
  },
  {
    id: 'light-paper',
    name: '暖纸护眼',
    desc: '柔和米白 · 久读不累',
    scheme: 'light',
    swatch: ['#f7f3eb', '#fffdf9', '#ea580c'],
  },
  {
    id: 'light-mint',
    name: '清朗青白',
    desc: '浅青白底 · 翡翠点缀',
    scheme: 'light',
    swatch: ['#f2f8f6', '#ffffff', '#059669'],
  },
];

export function resolveFontCss(fontFamily: string, customFont?: string): string {
  if (fontFamily === 'custom' && customFont && customFont.trim()) {
    const safe = customFont.trim().replace(/["'<>\\;{}]/g, '');
    if (safe) {
      return `"${safe}", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif`;
    }
  }
  const hit = FONT_PRESETS.find((f) => f.id === fontFamily);
  return hit ? hit.css : FONT_PRESETS[0].css;
}

export function loadAppearance(): AppAppearance {
  const fallback: AppAppearance = {
    fontSize: FONT_SIZE_DEFAULT,
    theme: 'deep-space',
    fontFamily: 'system',
    customFont: '',
  };
  try {
    const raw = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<AppAppearance>;
    const fontSize = Number(parsed.fontSize);
    const theme =
      typeof parsed.theme === 'string' && THEME_PRESETS.some((t) => t.id === parsed.theme)
        ? parsed.theme
        : fallback.theme;
    const fontFamily =
      typeof parsed.fontFamily === 'string' &&
      (parsed.fontFamily === 'custom' || FONT_PRESETS.some((f) => f.id === parsed.fontFamily))
        ? parsed.fontFamily
        : fallback.fontFamily;
    const customFont = typeof parsed.customFont === 'string' ? parsed.customFont.slice(0, 64) : '';
    return {
      fontSize:
        Number.isFinite(fontSize) && fontSize >= FONT_SIZE_MIN && fontSize <= FONT_SIZE_MAX
          ? Math.round(fontSize)
          : FONT_SIZE_DEFAULT,
      theme,
      fontFamily,
      customFont,
    };
  } catch {
    return fallback;
  }
}

export function applyAppearance(appearance: AppAppearance): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const clamped = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, appearance.fontSize));
  const preset = THEME_PRESETS.find((t) => t.id === appearance.theme) || THEME_PRESETS[0];
  const fontCss = resolveFontCss(appearance.fontFamily, appearance.customFont);

  root.style.fontSize = `${clamped}px`;
  root.style.setProperty('--ui-font-scale', String(clamped / 16));
  root.style.setProperty('--ui-font-family', fontCss);
  root.setAttribute('data-theme', preset.id);
  root.setAttribute('data-color-scheme', preset.scheme);
}

export function saveAppearance(appearance: AppAppearance): void {
  try {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance));
  } catch {
    // ignore storage failures
  }
  applyAppearance(appearance);
}

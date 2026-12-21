// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  APPEARANCE_STORAGE_KEY,
  FONT_PRESETS,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  THEME_PRESETS,
  loadAppearance,
  resolveFontCss,
} from './appearance';

describe('appearance themes, font presets, and size bounds', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('includes both dark and light themes plus KaiTi and Times New Roman presets', () => {
    expect(THEME_PRESETS.some((t) => t.scheme === 'light' && t.id === 'light-pure')).toBe(true);
    expect(THEME_PRESETS.some((t) => t.scheme === 'light' && t.id === 'light-paper')).toBe(true);
    expect(THEME_PRESETS.some((t) => t.scheme === 'light' && t.id === 'light-mint')).toBe(true);
    expect(FONT_PRESETS.some((f) => f.id === 'kaiti')).toBe(true);
    expect(FONT_PRESETS.some((f) => f.id === 'times')).toBe(true);
    expect(FONT_SIZE_MIN).toBeLessThanOrEqual(12);
    expect(FONT_SIZE_MAX).toBeGreaterThanOrEqual(24);
  });

  it('sanitizes custom font names to prevent CSS injection', () => {
    const css = resolveFontCss('custom', 'Palatino"; background:red; <x>');
    expect(css).not.toContain('; background');
    expect(css).not.toContain('<x>');
    expect(resolveFontCss('kaiti')).toContain('KaiTi');
    expect(resolveFontCss('times')).toContain('Times New Roman');
  });

  it('loads persisted appearance and falls back safely on invalid values', () => {
    localStorage.setItem(
      APPEARANCE_STORAGE_KEY,
      JSON.stringify({ fontSize: 24, theme: 'light-pure', fontFamily: 'times' }),
    );
    expect(loadAppearance()).toMatchObject({
      fontSize: 24,
      theme: 'light-pure',
      fontFamily: 'times',
    });

    localStorage.setItem(
      APPEARANCE_STORAGE_KEY,
      JSON.stringify({ fontSize: 999, theme: 'nonexistent', fontFamily: 'nope' }),
    );
    expect(loadAppearance()).toMatchObject({
      fontSize: 16,
      theme: 'deep-space',
      fontFamily: 'system',
    });
  });
});

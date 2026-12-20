import { describe, expect, it, vi } from 'vitest';
import { THEME_COLOR_ROLES } from '@shared/theme-palettes';
import { expandThemeSeed } from '@shared/theme-contract';
import { parseGeneratedTheme, ThemeService } from '@main/domain/theme-service';

describe('theme generation service', () => {
  it('expands a minimal color seed into all 60 theme color roles', () => {
    const light = expandThemeSeed(
      { canvas: '#faf6f0', text: '#241c15', accent: '#b85c38' },
      'light',
    );
    const dark = expandThemeSeed(
      { canvas: '#191411', text: '#f4ede4', accent: '#e08b63' },
      'dark',
    );
    for (const role of THEME_COLOR_ROLES) {
      expect(light[role]).toMatch(/^#[0-9a-f]{6}$/i);
      expect(dark[role]).toMatch(/^#[0-9a-f]{6}$/i);
    }
    expect(light.canvas).toBe('#faf6f0');
    expect(light.messageAction).toBe('#b85c38');
    expect(dark.canvas).toBe('#191411');
    expect(dark.messageAction).toBe('#e08b63');
  });

  it('parses fenced JSON replies and normalizes 3-digit hex codes', () => {
    const raw = [
      'Here is your theme:',
      '```json',
      JSON.stringify({
        label: '  Kyoto Cedar  ',
        light: { canvas: '#fff', text: '#222', accent: '#c53' },
        dark: { canvas: '#111', text: '#eee', accent: '#e75' },
      }),
      '```',
    ].join('\n');

    const parsed = parseGeneratedTheme(raw, 'warm kyoto cedar');
    expect(parsed).toBeDefined();
    expect(parsed?.label).toBe('Kyoto Cedar');
    expect(parsed?.light.canvas).toBe('#ffffff');
    expect(parsed?.light.accent).toBe('#cc5533');
    expect(parsed?.dark.canvas).toBe('#111111');
  });

  it('rejects malformed output or non-hex values', () => {
    expect(parseGeneratedTheme('not json at all', 'test')).toBeUndefined();
    expect(
      parseGeneratedTheme(
        JSON.stringify({
          label: 'Bad',
          light: { canvas: 'url(evil)', text: '#111111', accent: '#222222' },
          dark: { canvas: '#111111', text: '#ffffff', accent: '#333333' },
        }),
        'test',
      ),
    ).toBeUndefined();
  });

  it('calls generateText and throws a clear error when generation fails', async () => {
    const generateText = vi.fn().mockResolvedValueOnce(
      JSON.stringify({
        label: 'Nordic Paper',
        light: { canvas: '#f7f8fa', text: '#161b22', accent: '#2563eb' },
        dark: { canvas: '#0f141c', text: '#eef2f6', accent: '#60a5fa' },
      }),
    );
    const service = new ThemeService({ generateText });
    const result = await service.generate({ prompt: 'Nordic paper and cobalt' });
    expect(result.label).toBe('Nordic Paper');
    expect(generateText).toHaveBeenCalledTimes(1);

    const failing = new ThemeService({ generateText: vi.fn().mockResolvedValueOnce(undefined) });
    await expect(failing.generate({ prompt: 'Midnight forest' })).rejects.toThrow(/Could not generate a theme/i);
  });
});

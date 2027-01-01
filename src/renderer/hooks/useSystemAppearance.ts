import { usePreferences } from '../stores/preferences';
import { useEffect, useLayoutEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Appearance } from '@shared/ipc-contract';
import type { ThemeColorRole } from '@shared/theme-palettes';
import type { CustomThemeDefinition } from '@shared/theme-contract';
import { resolveThemeColors, useThemeStore, type ThemeId } from '../stores/theme-store';

// Keeps the renderer appearance in lockstep with macOS. On mount it asks the
// main process for the current appearance (`theme.get`) and subscribes to the
// `theme.changed` event channel; the main process emits that event from
// `nativeTheme`'s `updated` signal, so a system dark/light switch reaches the
// store — and the applied `dark` class — within 1 second, no restart needed
// (Requirement 22.2). The `<html>` class toggle drives Tailwind's dark variant.

function isAppearance(value: unknown): value is Appearance {
  return value === 'dark' || value === 'light';
}

/** camelCase role → the --app-theme-* variable the stylesheet maps from. */
export const roleVariable = (role: ThemeColorRole): string => {
  const special: Partial<Record<ThemeColorRole, string>> = { terminalSelection: '--app-theme-terminal-selection-background' };
  return special[role] ?? `--app-theme-${role.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
};

/** Paint a theme's colours for the shown appearance onto <html>. */
export function applyTheme(
  themeId: ThemeId,
  appearance: Appearance,
  customThemes: readonly CustomThemeDefinition[] = [],
): void {
  const root = document.documentElement;
  root.classList.toggle('dark', appearance === 'dark');
  // Hint built-in form controls and scrollbars at the OS level too.
  root.style.colorScheme = appearance;
  const colors = resolveThemeColors(themeId, appearance, customThemes);
  for (const [role, value] of Object.entries(colors) as Array<[ThemeColorRole, string]>) {
    root.style.setProperty(roleVariable(role), value);
  }
  root.dataset.themeId = themeId;
}

export function useSystemAppearance(): Appearance {
  const appearance = useThemeStore((state) => state.appearance);
  const themeId = useThemeStore((state) => state.themeId);
  const customThemes = useThemeStore((state) => state.customThemes);
  const { width, scale, font, reduceMotion, contrast } = usePreferences(
    useShallow((s) => ({ width: s.width, scale: s.scale, font: s.font, reduceMotion: s.reduceMotion, contrast: s.contrast })),
  );
  const setAppearance = useThemeStore((state) => state.setAppearance);

  useEffect(() => {
    let active = true;

    void window.conductor.theme
      .get()
      .then((value) => {
        if (active && isAppearance(value)) {
          setAppearance(value);
        }
      })
      .catch(() => {
        // Keep the current default if the bridge is unavailable.
      });

    const unsubscribe = window.conductor.on('theme.changed', (payload) => {
      if (isAppearance(payload)) {
        setAppearance(payload);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [setAppearance]);

  // Apply whenever the shown appearance or the theme changes.
  useLayoutEffect(() => {
    applyTheme(themeId, appearance, customThemes);
    const root = document.documentElement;
    root.style.removeProperty('--primary');
    root.style.removeProperty('--ring');
    root.style.setProperty('--chat-max', width + 'px');
    root.style.setProperty('--font-sans', font ? '"' + font + '", system-ui' : '');
    root.style.fontSize = scale + '%';
    root.toggleAttribute('data-reduce-motion', reduceMotion);
    root.toggleAttribute('data-contrast', contrast);
  }, [themeId, appearance, customThemes, width, scale, font, reduceMotion, contrast]);

  return appearance;
}

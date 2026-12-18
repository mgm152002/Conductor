import { WorkspacePreferences } from './WorkspacePreferences';
import { CheckIcon } from 'lucide-react';
import { BUILT_IN_THEMES, GRAPHITE_DARK_THEME_COLORS, GRAPHITE_LIGHT_THEME_COLORS, getThemeColorsForAppearance, type ThemeAppearance, type ThemeColors } from '@shared/theme-palettes';
import { cn } from '../../lib/cn';
import { THEMES, useThemeStore, type ColorScheme, type ThemeId } from '../../stores/theme-store';
import { SettingsSection } from './SettingsLayout';

// Settings > Appearance (design adapted under MIT; see third-party-licenses):
// a colour scheme picked from three
// small window previews, then a theme with light and dark samples.

function colorsOf(themeId: ThemeId, mode: ThemeAppearance): ThemeColors {
  const palette = BUILT_IN_THEMES.find((theme) => theme.id === themeId);
  if (palette === undefined) return mode === 'dark' ? GRAPHITE_DARK_THEME_COLORS : GRAPHITE_LIGHT_THEME_COLORS;
  return getThemeColorsForAppearance(palette, mode) ?? palette.colors;
}

function ThemeSample({ colors, mode, picked, label, onPick }: { colors: ThemeColors; mode: ThemeAppearance; picked: boolean; label: string; onPick: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={picked}
      aria-label={`Use ${label} ${mode} mode`}
      title={`Use ${label} for ${mode} mode`}
      onClick={onPick}
      className={cn('flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border outline-offset-2 transition-colors hover:border-ring focus-visible:outline-2 focus-visible:outline-ring', picked && 'border-ring')}
      style={{ backgroundColor: colors.canvas }}
    >
      <span aria-hidden className="size-3 rounded-full" style={{ backgroundColor: colors.messageAction }} />
    </button>
  );
}

/** A tiny window: sidebar, two text lines, a floating panel and the composer with its send dot. */
function WindowSketch({ colors }: { colors: ThemeColors }): React.JSX.Element {
  return (
    <span className="flex h-full w-full overflow-hidden" style={{ background: colors.canvas }}>
      <span className="flex w-[22%] flex-col gap-1.5 p-2" style={{ background: colors.sidebar }}>
        <span className="h-2.5 rounded-full" style={{ background: colors.surfaceOverlay, boxShadow: `inset 0 0 0 1px ${colors.border}` }} />
        <span className="h-2 rounded-full opacity-60" style={{ background: colors.sidebarRowSelected }} />
        <span className="h-2 rounded-full opacity-40" style={{ background: colors.sidebarRowSelected }} />
      </span>
      <span className="relative flex flex-1 flex-col gap-1.5 p-3 pt-5">
        <span className="h-1.5 w-1/2 rounded-full" style={{ background: colors.border }} />
        <span className="h-1.5 w-1/3 rounded-full" style={{ background: colors.border }} />
        <span className="absolute top-3 right-3 flex w-[22%] flex-col gap-1.5 rounded-md p-1.5" style={{ background: colors.surfaceOverlay, boxShadow: `0 0 0 1px ${colors.border}` }}>
          {[colors.messageAction, colors.warning, colors.textMuted].map((dot, index) => (
            <span key={index} className="flex items-center gap-1"><span className="size-1 rounded-full" style={{ background: dot }} /><span className="h-1 flex-1 rounded-full" style={{ background: colors.border }} /></span>
          ))}
        </span>
        <span className="absolute right-3 bottom-3 left-3 flex h-5 items-center justify-between rounded-md px-1.5" style={{ background: colors.surfaceOverlay, boxShadow: `0 0 0 1px ${colors.border}` }}>
          <span className="h-1 w-1/3 rounded-full" style={{ background: colors.border }} />
          <span className="size-2.5 rounded-full" style={{ background: colors.messageAction }} />
        </span>
      </span>
    </span>
  );
}

function SchemeCard({ scheme, themeId, active, onPick }: { scheme: ColorScheme; themeId: ThemeId; active: boolean; onPick: () => void }): React.JSX.Element {
  const label = scheme === 'system' ? 'System' : scheme === 'light' ? 'Light' : 'Dark';
  return (
    <button type="button" role="radio" aria-checked={active} onClick={onPick}
      className={cn('flex cursor-pointer flex-col gap-2 rounded-xl border bg-card p-2 pb-2.5 text-[13px] font-medium text-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
        active ? 'border-ring ring-1 ring-ring' : 'border-border hover:bg-accent/50')}>
      <span className="relative block aspect-[2/1] w-full overflow-hidden rounded-lg">
        {scheme === 'system' ? (
          <>
            <span className="absolute inset-0"><WindowSketch colors={colorsOf(themeId, 'light')} /></span>
            <span className="absolute inset-0 [clip-path:inset(0_0_0_50%)]"><WindowSketch colors={colorsOf(themeId, 'dark')} /></span>
          </>
        ) : <WindowSketch colors={colorsOf(themeId, scheme)} />}
      </span>
      <span className="flex w-full items-center justify-between px-1">
        {label}{active ? <CheckIcon size={14} className="text-primary" /> : null}
      </span>
    </button>
  );
}

export function AppearanceSettings(): React.JSX.Element {
  const scheme = useThemeStore((s) => s.scheme);
  const themeId = useThemeStore((s) => s.themeId);
  const appearance = useThemeStore((s) => s.appearance);
  const setScheme = useThemeStore((s) => s.setScheme);
  const setTheme = useThemeStore((s) => s.setTheme);
  return (
    <>
      <SettingsSection title="Color scheme">
        <div role="radiogroup" aria-label="Color scheme" className="grid grid-cols-3 gap-3">
          {(['system', 'light', 'dark'] as const).map((option) => (
            <SchemeCard key={option} scheme={option} themeId={themeId} active={scheme === option} onPick={() => { setScheme(option); }} />
          ))}
        </div>
      </SettingsSection>
      <SettingsSection title="Themes">
        <div className="grid grid-cols-1 gap-2 @min-[28rem]/settings:grid-cols-2 @min-[40rem]/settings:grid-cols-3">
          {THEMES.map((theme) => {
            const active = themeId === theme.id;
            return (
              <div key={theme.id}
                className={cn('flex items-center gap-2 rounded-lg border pr-3 transition-colors', active ? 'border-ring/60 bg-primary/5' : 'border-border bg-card hover:bg-accent/50')}>
                <button type="button" aria-pressed={active} onClick={() => { setTheme(theme.id); }}
                  className="min-w-0 flex-1 cursor-pointer truncate rounded-md px-3 py-3.5 text-left text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-ring">
                  {theme.label}
                </button>
                <div className="flex items-center gap-1">
                  {(['light', 'dark'] as const).map((mode) => (
                    <ThemeSample key={mode} mode={mode} label={theme.label} colors={colorsOf(theme.id, mode)}
                      picked={active && (scheme === 'system' || appearance === mode)}
                      onPick={() => { setTheme(theme.id); if (scheme !== 'system') setScheme(mode); }} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </SettingsSection>
      <WorkspacePreferences/>
    </>
  );
}

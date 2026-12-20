import { useState, type FormEvent } from 'react';
import { CheckIcon, Loader2Icon, SparklesIcon, Trash2Icon } from 'lucide-react';
import type { ThemeAppearance, ThemeColors } from '@shared/theme-palettes';
import type { CustomThemeDefinition } from '@shared/theme-contract';
import { cn } from '../../lib/cn';
import {
  THEMES,
  resolveThemeColors,
  useThemeStore,
  type ColorScheme,
  type ThemeId,
} from '../../stores/theme-store';
import { Button } from '../ui/primitives';
import { SettingsGroup, SettingsSection } from './SettingsLayout';
import { WorkspacePreferences } from './WorkspacePreferences';

// Settings > Appearance (design adapted under MIT; see third-party-licenses):
// a colour scheme picked from three small window previews, AI theme generation
// from a short description, and built-in + custom themes with light/dark swatches.

const THEME_IDEAS = [
  'Warm Kyoto cedar',
  'Nordic paper and cobalt',
  'Midnight botanical',
  'Desert clay at dusk',
] as const;

function ThemeSample({
  colors,
  mode,
  picked,
  label,
  onPick,
}: {
  colors: ThemeColors;
  mode: ThemeAppearance;
  picked: boolean;
  label: string;
  onPick: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={picked}
      aria-label={`Use ${label} ${mode} mode`}
      title={`Use ${label} for ${mode} mode`}
      onClick={onPick}
      className={cn(
        'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border outline-offset-2 transition-colors hover:border-ring focus-visible:outline-2 focus-visible:outline-ring',
        picked && 'border-ring',
      )}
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

function SchemeCard({
  scheme,
  themeId,
  customThemes,
  active,
  onPick,
}: {
  scheme: ColorScheme;
  themeId: ThemeId;
  customThemes: readonly CustomThemeDefinition[];
  active: boolean;
  onPick: () => void;
}): React.JSX.Element {
  const label = scheme === 'system' ? 'System' : scheme === 'light' ? 'Light' : 'Dark';
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onPick}
      className={cn(
        'flex cursor-pointer flex-col gap-2 rounded-xl border bg-card p-2 pb-2.5 text-[13px] font-medium text-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
        active ? 'border-ring ring-1 ring-ring' : 'border-border hover:bg-accent/50',
      )}
    >
      <span className="relative block aspect-[2/1] w-full overflow-hidden rounded-lg">
        {scheme === 'system' ? (
          <>
            <span className="absolute inset-0"><WindowSketch colors={resolveThemeColors(themeId, 'light', customThemes)} /></span>
            <span className="absolute inset-0 [clip-path:inset(0_0_0_50%)]"><WindowSketch colors={resolveThemeColors(themeId, 'dark', customThemes)} /></span>
          </>
        ) : <WindowSketch colors={resolveThemeColors(themeId, scheme, customThemes)} />}
      </span>
      <span className="flex w-full items-center justify-between px-1">
        {label}{active ? <CheckIcon size={14} className="text-primary" /> : null}
      </span>
    </button>
  );
}

function AiThemeGenerator(): React.JSX.Element {
  const addCustomTheme = useThemeStore((s) => s.addCustomTheme);
  const [prompt, setPrompt] = useState('');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');

  async function handleGenerate(event: FormEvent): Promise<void> {
    event.preventDefault();
    const trimmed = prompt.trim();
    if (trimmed.length === 0 || generating) return;
    setGenerating(true);
    setError('');
    try {
      const generated = await window.conductor.theme.generate({ prompt: trimmed });
      const id = `ai-${typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Date.now().toString(36)}`;
      addCustomTheme({
        id,
        label: generated.label,
        prompt: trimmed,
        createdAt: new Date().toISOString(),
        colors: { light: generated.light, dark: generated.dark },
      });
      setPrompt('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  }

  return (
    <SettingsGroup>
      <form onSubmit={(e) => { void handleGenerate(e); }} className="space-y-3 p-3 sm:p-4">
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
            <SparklesIcon size={14} className="text-primary" />
            <span>Generate a theme with AI</span>
          </div>
          <p className="text-xs text-muted-foreground">
            Describe a mood, place, or palette. Conductor builds matching light and dark modes automatically.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            aria-label="Describe a theme"
            placeholder="e.g. Rainy Seattle coffeehouse with sage accents"
            value={prompt}
            maxLength={500}
            disabled={generating}
            onChange={(e) => { setPrompt(e.target.value); if (error) setError(''); }}
            className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-[13px] text-foreground placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
          />
          <Button
            type="submit"
            variant="default"
            size="sm"
            disabled={generating || prompt.trim().length === 0}
            className="h-9 shrink-0 gap-1.5 px-3.5"
          >
            {generating ? <Loader2Icon size={14} className="animate-spin" /> : <SparklesIcon size={14} />}
            <span>{generating ? 'Generating…' : 'Generate theme'}</span>
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {THEME_IDEAS.map((idea) => (
            <button
              key={idea}
              type="button"
              disabled={generating}
              onClick={() => { setPrompt(idea); if (error) setError(''); }}
              className="cursor-pointer rounded-full border border-border bg-background/60 px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-ring/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              {idea}
            </button>
          ))}
        </div>
        {error ? (
          <p role="alert" className="text-xs text-destructive-foreground">
            {error}
          </p>
        ) : null}
      </form>
    </SettingsGroup>
  );
}

export function AppearanceSettings(): React.JSX.Element {
  const scheme = useThemeStore((s) => s.scheme);
  const themeId = useThemeStore((s) => s.themeId);
  const customThemes = useThemeStore((s) => s.customThemes);
  const appearance = useThemeStore((s) => s.appearance);
  const setScheme = useThemeStore((s) => s.setScheme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const removeCustomTheme = useThemeStore((s) => s.removeCustomTheme);

  return (
    <>
      <SettingsSection title="Color scheme">
        <div role="radiogroup" aria-label="Color scheme" className="grid grid-cols-3 gap-3">
          {(['system', 'light', 'dark'] as const).map((option) => (
            <SchemeCard
              key={option}
              scheme={option}
              themeId={themeId}
              customThemes={customThemes}
              active={scheme === option}
              onPick={() => { setScheme(option); }}
            />
          ))}
        </div>
      </SettingsSection>
      <SettingsSection title="Themes">
        <AiThemeGenerator />
        {customThemes.length > 0 ? (
          <div className="space-y-1.5 pt-1">
            <p className="px-0.5 text-xs font-medium text-muted-foreground">Generated themes</p>
            <div className="grid grid-cols-1 gap-2 @min-[28rem]/settings:grid-cols-2 @min-[40rem]/settings:grid-cols-3">
              {customThemes.map((theme) => {
                const active = themeId === theme.id;
                return (
                  <div
                    key={theme.id}
                    title={theme.prompt}
                    className={cn(
                      'group flex items-center gap-1.5 rounded-lg border pr-2 transition-colors',
                      active ? 'border-ring/60 bg-primary/5' : 'border-border bg-card hover:bg-accent/50',
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => { setTheme(theme.id); }}
                      className="min-w-0 flex-1 cursor-pointer truncate rounded-md px-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <span className="block truncate text-[13px] font-medium text-foreground">{theme.label}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">{theme.prompt}</span>
                    </button>
                    <div className="flex items-center gap-1">
                      {(['light', 'dark'] as const).map((mode) => (
                        <ThemeSample
                          key={mode}
                          mode={mode}
                          label={theme.label}
                          colors={theme.colors[mode]}
                          picked={active && (scheme === 'system' || appearance === mode)}
                          onPick={() => { setTheme(theme.id); if (scheme !== 'system') setScheme(mode); }}
                        />
                      ))}
                      <button
                        type="button"
                        aria-label={`Delete ${theme.label} theme`}
                        title="Delete theme"
                        onClick={() => { removeCustomTheme(theme.id); }}
                        className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-70 transition-colors hover:bg-destructive/15 hover:text-destructive-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <Trash2Icon size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-2 pt-1 @min-[28rem]/settings:grid-cols-2 @min-[40rem]/settings:grid-cols-3">
          {THEMES.map((theme) => {
            const active = themeId === theme.id;
            return (
              <div
                key={theme.id}
                className={cn(
                  'flex items-center gap-2 rounded-lg border pr-3 transition-colors',
                  active ? 'border-ring/60 bg-primary/5' : 'border-border bg-card hover:bg-accent/50',
                )}
              >
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => { setTheme(theme.id); }}
                  className="min-w-0 flex-1 cursor-pointer truncate rounded-md px-3 py-3.5 text-left text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {theme.label}
                </button>
                <div className="flex items-center gap-1">
                  {(['light', 'dark'] as const).map((mode) => (
                    <ThemeSample
                      key={mode}
                      mode={mode}
                      label={theme.label}
                      colors={resolveThemeColors(theme.id, mode)}
                      picked={active && (scheme === 'system' || appearance === mode)}
                      onPick={() => { setTheme(theme.id); if (scheme !== 'system') setScheme(mode); }}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </SettingsSection>
      <WorkspacePreferences />
    </>
  );
}

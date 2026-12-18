import { useMemo, useRef, useState } from 'react';
import type { MiniAppSummary, MiniAppTemplate } from '../../stores/mini-apps-store';
import { cn } from '../../lib/cn';
import { Button } from '../ui/primitives';
import {
  ArrowRightIcon,
  ArrowUpIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  Spinner,
  TrashIcon,
  XIcon,
} from '../ui/icons';
import {
  AppGlyph,
  BUILDER_PROMPTS,
  STARTER_TEMPLATES,
  StarterSchematic,
  appMetaLabel,
  compactAge,
  templateLabel,
  type StarterTemplate,
} from './mini-app-shared';

export function MiniAppGallery({
  apps,
  creatingTemplate,
  launchingAgent,
  onSelectApp,
  onDeleteApp,
  onCreateStarter,
  onBuildWithAgent,
}: {
  apps: MiniAppSummary[];
  creatingTemplate: MiniAppTemplate | null;
  launchingAgent: boolean;
  onSelectApp: (id: string) => void;
  onDeleteApp: (app: MiniAppSummary) => void;
  onCreateStarter: (template: StarterTemplate) => void;
  onBuildWithAgent: (idea: string) => void;
}): React.JSX.Element {
  const [idea, setIdea] = useState('');
  const [query, setQuery] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const trimmedQuery = query.trim().toLowerCase();
  const filteredApps = useMemo(
    () =>
      trimmedQuery.length === 0
        ? apps
        : apps.filter(
            (app) =>
              app.name.toLowerCase().includes(trimmedQuery) ||
              app.description.toLowerCase().includes(trimmedQuery) ||
              templateLabel(app.template).toLowerCase().includes(trimmedQuery),
          ),
    [apps, trimmedQuery],
  );

  const blankStarter = STARTER_TEMPLATES.find((item) => item.id === 'blank') ?? STARTER_TEMPLATES[STARTER_TEMPLATES.length - 1]!;
  const canSubmit = idea.trim().length > 0 && !launchingAgent;

  const submitIdea = (): void => {
    if (!canSubmit) return;
    onBuildWithAgent(idea.trim());
  };

  const handleSubmit = (event: React.FormEvent): void => {
    event.preventDefault();
    submitIdea();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Quiet top bar aligned with Conductor's window-header */}
      <header className="window-header flex shrink-0 items-center justify-between gap-3 border-b border-border/80 bg-[var(--chrome)] px-4">
        <div className="flex min-w-0 items-center gap-2 text-[13px]">
          <h1 className="truncate font-semibold tracking-[-0.015em] text-foreground">Mini apps</h1>
          {apps.length > 0 ? (
            <span className="text-xs text-muted-foreground tabular-nums">{apps.length}</span>
          ) : null}
        </div>
        <Button
          size="xs"
          variant="ghost"
          disabled={creatingTemplate !== null}
          onClick={() => {
            onCreateStarter(blankStarter);
          }}
        >
          {creatingTemplate === 'blank' ? <Spinner size={12} /> : <PlusIcon size={13} />}
          New blank app
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="@container/gallery mx-auto flex w-full max-w-[780px] flex-col gap-6 px-6 py-6 sm:px-8">
          {/* Concise intro above composer */}
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold tracking-[-0.02em] text-foreground">Local tools, synced with agents</h2>
            <p className="max-w-xl text-[13px] leading-relaxed text-muted-foreground">
              Describe an interactive dashboard, tracker, or utility — or start from a template below.
            </p>
          </div>

          {/* Composer-style builder matching Conductor's main prompt surface */}
          <section aria-label="Build with an agent">
            <form
              onSubmit={handleSubmit}
              className="composer-glass shadow-composer flex flex-col overflow-hidden rounded-2xl border border-border/85 bg-card transition-colors"
            >
              <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-1">
                <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <SparklesIcon size={13} className="text-primary" />
                  <h2>Build with an agent</h2>
                </div>
                <span className="hidden text-2xs text-muted-foreground/80 sm:inline">Enter to build</span>
              </div>

              <label htmlFor="mini-app-idea" className="sr-only">
                Describe the mini app you want to build
              </label>
              <textarea
                ref={textareaRef}
                id="mini-app-idea"
                rows={2}
                value={idea}
                disabled={launchingAgent}
                onChange={(event) => {
                  setIdea(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    submitIdea();
                  }
                }}
                placeholder="Describe a mini app to build — e.g. a release tracker, KPI board, or PR queue…"
                className="min-h-[60px] w-full resize-none bg-transparent px-4 py-2 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-1 pb-2.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {BUILDER_PROMPTS.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      disabled={launchingAgent}
                      onClick={() => {
                        setIdea(item.prompt);
                        requestAnimationFrame(() => {
                          textareaRef.current?.focus();
                        });
                      }}
                      className="inline-flex h-6 cursor-pointer items-center rounded-md border border-border/70 bg-background/70 px-2 text-2xs text-muted-foreground transition-colors hover:border-border-strong hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <button
                  type="submit"
                  disabled={!canSubmit}
                  aria-label={launchingAgent ? 'Launching agent…' : 'Build with agent'}
                  title="Build with agent (Enter)"
                  className="ml-auto flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition-[filter,transform,background-color] duration-150 hover:brightness-110 active:scale-95 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {launchingAgent ? <Spinner size={14} /> : <ArrowUpIcon size={15} />}
                </button>
              </div>
            </form>
          </section>

          {/* Existing apps list (hairline-divided card matching Conductor's Desk cards) */}
          {apps.length > 0 ? (
            <section aria-label="Your mini apps" className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[13px] font-medium text-foreground">Your apps</h2>
                {apps.length > 3 ? (
                  <label className="flex h-7 w-48 items-center gap-1.5 rounded-lg border border-border/80 bg-card px-2 text-muted-foreground focus-within:border-ring focus-within:text-foreground">
                    <SearchIcon size={12} />
                    <span className="sr-only">Filter your apps</span>
                    <input
                      value={query}
                      onChange={(event) => {
                        setQuery(event.target.value);
                      }}
                      placeholder="Filter apps…"
                      className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
                    />
                    {query.length > 0 ? (
                      <button
                        type="button"
                        aria-label="Clear filter"
                        onClick={() => {
                          setQuery('');
                        }}
                        className="flex size-4 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
                      >
                        <XIcon size={11} />
                      </button>
                    ) : null}
                  </label>
                ) : (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {apps.length} {apps.length === 1 ? 'app' : 'apps'}
                  </span>
                )}
              </div>

              <div className="overflow-hidden rounded-2xl border border-border/80 bg-card">
                {filteredApps.length === 0 ? (
                  <p className="px-4 py-6 text-center text-xs text-muted-foreground">No apps match “{query.trim()}”.</p>
                ) : (
                  <ul className="divide-y divide-border/60">
                    {filteredApps.map((app) => {
                      const age = compactAge(app.updatedAt);
                      return (
                        <li
                          key={app.id}
                          className="group/row relative flex items-center transition-colors hover:bg-accent/45"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              onSelectApp(app.id);
                            }}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-4 py-3 pr-12 text-left outline-none focus-visible:bg-accent/55"
                          >
                            <AppGlyph
                              icon={app.icon}
                              template={app.template}
                              seed={app.id}
                              size={14}
                              framed
                              className="size-8 rounded-lg"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-[13px] font-medium text-foreground">{app.name}</span>
                                <span className="shrink-0 text-2xs text-muted-foreground">
                                  {appMetaLabel(app.name, app.template)}
                                </span>
                              </div>
                              {app.description ? (
                                <p className="mt-0.5 truncate text-xs text-muted-foreground">{app.description}</p>
                              ) : null}
                            </div>
                            {age ? (
                              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{age}</span>
                            ) : null}
                            <ArrowRightIcon
                              size={13}
                              className="shrink-0 text-muted-foreground/60 transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground"
                            />
                          </button>

                          <button
                            type="button"
                            aria-label={`Delete ${app.name}`}
                            title={`Delete ${app.name}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              onDeleteApp(app);
                            }}
                            className="absolute right-3 flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-destructive-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring group-hover/row:opacity-100"
                          >
                            <TrashIcon size={13} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </section>
          ) : null}

          {/* Starter templates */}
          <section aria-label="Starter templates" className="flex flex-col gap-2.5 pb-4">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[13px] font-medium text-foreground">Starter templates</h2>
              <span className="text-xs text-muted-foreground">Opens immediately in Preview</span>
            </div>

            <div className="grid grid-cols-1 gap-3.5 @min-[37rem]/gallery:grid-cols-3">
              {STARTER_TEMPLATES.map((starter) => {
                const busy = creatingTemplate === starter.id;
                return (
                  <button
                    key={starter.id}
                    type="button"
                    disabled={creatingTemplate !== null}
                    onClick={() => {
                      onCreateStarter(starter);
                    }}
                    className={cn(
                      'group flex cursor-pointer flex-col gap-3 rounded-xl border border-border/80 bg-card p-3.5 text-left transition-colors',
                      'hover:border-border-strong hover:bg-accent/35 focus-visible:outline-2 focus-visible:outline-ring',
                      'disabled:cursor-wait disabled:opacity-65',
                    )}
                  >
                    <StarterSchematic template={starter.id} />

                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-foreground">
                        <AppGlyph
                          icon={starter.icon}
                          template={starter.id}
                          seed={starter.id}
                          size={12}
                          framed
                          className="size-5 rounded-[5px]"
                        />
                        <span className="leading-snug">{starter.name}</span>
                      </span>
                      {busy ? <Spinner size={13} className="shrink-0 text-primary" /> : null}
                    </div>

                    <p className="text-xs leading-relaxed text-muted-foreground">{starter.description}</p>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

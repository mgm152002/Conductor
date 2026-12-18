import { useMemo, useState } from 'react';
import type { MiniAppSummary } from '../../stores/mini-apps-store';
import { cn } from '../../lib/cn';
import { PlusIcon, SearchIcon, TrashIcon, XIcon } from '../ui/icons';
import { AppGlyph, appMetaLabel, compactAge } from './mini-app-shared';

export function MiniAppSidebarList({
  apps,
  selectedId,
  onSelect,
  onNew,
  onDelete,
}: {
  apps: MiniAppSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (app: MiniAppSummary) => void;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  const trimmed = query.trim().toLowerCase();

  const filtered = useMemo(
    () =>
      trimmed.length === 0
        ? apps
        : apps.filter(
            (app) =>
              app.name.toLowerCase().includes(trimmed) ||
              app.description.toLowerCase().includes(trimmed) ||
              (app.template ?? '').toLowerCase().includes(trimmed),
          ),
    [apps, trimmed],
  );

  return (
    <div aria-label="Mini apps" className="flex min-h-0 flex-1 flex-col">
      <div className="side-label mt-1.5 px-2">
        <span className="flex-1 pl-2">Mini apps</span>
        {apps.length > 0 ? (
          <span className="mr-1 text-2xs text-sidebar-muted-foreground/80 tabular-nums">{apps.length}</span>
        ) : null}
        <button
          type="button"
          className="side-icon mr-1"
          aria-label="New mini app"
          title="New mini app"
          onClick={onNew}
        >
          <PlusIcon size={14} />
        </button>
      </div>

      {apps.length > 3 ? (
        <div className="px-2 pb-1.5">
          <label className="flex h-7 items-center gap-1.5 rounded-lg bg-sidebar-row-hover/80 px-2 text-sidebar-muted-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground">
            <SearchIcon size={12} />
            <span className="sr-only">Filter mini apps</span>
            <input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder="Filter apps"
              className="min-w-0 flex-1 bg-transparent text-xs text-sidebar-foreground outline-none placeholder:text-sidebar-muted-foreground"
            />
            {query.length > 0 ? (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => {
                  setQuery('');
                }}
                className="flex size-4 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground hover:text-sidebar-foreground"
              >
                <XIcon size={11} />
              </button>
            ) : null}
          </label>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-0.5 pb-2">
        {filtered.length === 0 ? (
          <p className="px-2.5 py-3 text-xs leading-relaxed text-sidebar-muted-foreground">
            {apps.length === 0 ? 'No apps yet. Pick a starter or describe one to build.' : 'No apps match your filter.'}
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {filtered.map((app) => {
              const active = selectedId === app.id;
              const age = compactAge(app.updatedAt);
              return (
                <li
                  key={app.id}
                  className={cn(
                    'group/app relative flex items-center rounded-[var(--control-radius)] transition-colors',
                    active
                      ? 'bg-sidebar-row-active text-sidebar-foreground'
                      : 'text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-sidebar-foreground',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelect(app.id);
                    }}
                    aria-current={active ? 'page' : undefined}
                    className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 rounded-[var(--control-radius)] px-2.5 py-2 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="flex w-full items-center gap-1.5 text-xs leading-4 text-sidebar-muted-foreground">
                      <AppGlyph
                        icon={app.icon}
                        template={app.template}
                        seed={app.id}
                        size={10}
                        framed
                        className="size-[16px] rounded-[4px]"
                      />
                      <span className="min-w-0 flex-1 truncate">{appMetaLabel(app.name, app.template)}</span>
                      {age ? (
                        <span className="shrink-0 tabular-nums transition-opacity group-hover/app:opacity-0 group-focus-within/app:opacity-0">
                          {age}
                        </span>
                      ) : null}
                    </span>
                    <span className={cn('w-full truncate text-[13px] leading-[18px]', active && 'font-medium')}>
                      {app.name}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${app.name}`}
                    title={`Delete ${app.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onDelete(app);
                    }}
                    className="absolute top-2 right-1.5 flex size-5 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground opacity-0 transition-opacity hover:bg-sidebar-row-active hover:text-destructive-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring group-hover/app:opacity-100"
                  >
                    <TrashIcon size={12} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

import { useMemo, useRef, useState, type ComponentType } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import {
  BotIcon, CodeXmlIcon, MicIcon, GitBranchIcon, GlobeIcon, KeyRoundIcon, LayoutTemplateIcon, PaletteIcon, PlugIcon, RefreshCwIcon, SearchIcon, ServerIcon, ShieldIcon, SparklesIcon, XIcon,
  type LucideIcon,
} from 'lucide-react';
import { AgentModels } from '../components/settings/AgentModels';
import { AppearanceSettings } from '../components/settings/AppearanceSettings';
import { DictationSettings } from '../components/settings/DictationSettings';
import { BrowserSettings } from '../components/settings/BrowserSettings';
import { ExecutionSettings } from '../components/settings/ExecutionSettings';
import { GitHubSettings } from '../components/settings/GitHubSettings';
import { ProactiveSettings } from '../components/settings/ProactiveSettings';
import { UpdateSettings } from '../components/settings/UpdateSettings';
import { VisualTemplatesSettings } from '../components/settings/VisualTemplatesSettings';
import { IntegrationSettings } from '../components/settings/IntegrationSettings';
import { RemoteHostsSettings } from '../components/settings/RemoteHostsSettings';
import { SettingsGroup, SettingsPage, SettingsSection } from '../components/settings/SettingsLayout';
import { WorkspaceManager } from '../components/settings/WorkspaceManager';
import { AppRouteModal, AppRouteModalClose } from '../components/ui/AppRouteModal';
import { SIDEBAR_ROW } from '../components/ui/sidebar-styles';
import { Kbd } from '../components/ui/primitives';
import { SecretsPanel } from './SecretsScreen';
import { isMessageKey, useT, type Translate } from '../lib/i18n';

// Settings, laid out as a settings modal: a
// grouped navigation with search at the left, a "Settings / Section" header,
// and one page per section in the readable column.

interface SettingsPageDef {
  id: string;
  label: string;
  Icon: LucideIcon;
  /** Words the search also matches. */
  keywords: string;
  Component: ComponentType;
}

/** A page's nav label / title in the active language (English label as fallback). */
function pageLabel(t: Translate, page: Pick<SettingsPageDef, 'id' | 'label'>): string {
  const key = `settings.page.${page.id}`;
  return isMessageKey(key) ? t(key) : page.label;
}

function groupHeading(t: Translate, heading: string): string {
  const key = `settings.group.${heading.toLowerCase()}`;
  return isMessageKey(key) ? t(key) : heading;
}

const wrapped = (title: string, Body: ComponentType, card = true): ComponentType => function Section() {
  const t = useT();
  const { section } = useParams();
  return <SettingsSection title={section !== undefined ? pageLabel(t, { id: section, label: title }) : title}>{card ? <SettingsGroup><Body /></SettingsGroup> : <Body />}</SettingsSection>;
};

const GROUPS: Array<{ heading?: string; pages: SettingsPageDef[] }> = [
  {
    pages: [
      { id: 'appearance', label: 'Appearance', Icon: PaletteIcon, keywords: 'theme ai generated palette dark light color scheme language locale diagnostics database maintenance policy', Component: AppearanceSettings },
      { id: 'visual-templates', label: 'Visual templates', Icon: LayoutTemplateIcon, keywords: 'visual diagram template svg json uml flowchart architecture sequence timeline', Component: VisualTemplatesSettings },
      { id: 'execution', label: 'Execution & data', Icon: ShieldIcon, keywords: 'permissions consent data delete privacy', Component: ExecutionSettings },
      { id: 'updates', label: 'Updates', Icon: RefreshCwIcon, keywords: 'update upgrade version release download install', Component: UpdateSettings },
    ],
  },
  {
    heading: 'Agents',
    pages: [
      { id: 'models', label: 'Agent models', Icon: BotIcon, keywords: 'model fallback default codex claude account profile', Component: wrapped('Agent models', AgentModels, false) },
      { id: 'proactive', label: 'Proactive mode', Icon: SparklesIcon, keywords: 'learn style preferences skills interview', Component: ProactiveSettings },
      { id: 'dictation', label: 'Dictation', Icon: MicIcon, keywords: 'voice microphone speech transcription whisper words language', Component: wrapped('Dictation', DictationSettings) },
      { id: 'browser', label: 'Browser', Icon: GlobeIcon, keywords: 'chrome cloud sandbox selenium profile', Component: wrapped('Browser', BrowserSettings) },
      { id: 'secrets', label: 'Secrets', Icon: KeyRoundIcon, keywords: 'password keychain api key token credential', Component: SecretsPanel },
    ],
  },
  {
    heading: 'Code',
    pages: [
      { id: 'projects', label: 'Projects', Icon: CodeXmlIcon, keywords: 'workspace folder repository', Component: wrapped('Projects', WorkspaceManager, false) },
      { id: 'github', label: 'Source control', Icon: GitBranchIcon, keywords: 'github token pull request commit', Component: GitHubSettings },
    ],
  },
  {
    heading: 'Connections',
    pages: [
      { id: 'remote-hosts', label: 'Remote hosts', Icon: ServerIcon, keywords: 'remote cloud vm ssh ngrok headless host server sandbox deploy update', Component: RemoteHostsSettings },
      { id: 'integrations', label: 'Integrations', Icon: PlugIcon, keywords: 'consent provider credentials slack agentmail agent mail email', Component: wrapped('Integrations', IntegrationSettings, false) },
    ],
  },
];

const PAGES = GROUPS.flatMap((group) => group.pages);
/** The settings pages, in nav order (Usage is its own modal, not a settings page). */
export const SETTINGS_PAGE_IDS: readonly string[] = PAGES.map((page) => page.id);

function SettingsNav({ current, search, onPick }: { current: string; search: React.RefObject<HTMLInputElement | null>; onPick: (id: string) => void }): React.JSX.Element {
  const t = useT();
  const [query, setQuery] = useState('');
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q === '' ? [] : PAGES.filter((page) => `${page.label} ${pageLabel(t, page)} ${page.keywords}`.toLowerCase().includes(q));
  }, [query, t]);
  return (
    <nav aria-label="Settings sections" className="flex w-56 shrink-0 flex-col border-e border-sidebar-border bg-sidebar text-sidebar-foreground max-md:w-14">
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-2.5">
        <label className="flex h-8 shrink-0 items-center gap-2 rounded-lg border border-border bg-background px-2 text-sidebar-muted-foreground focus-within:border-ring focus-within:text-sidebar-foreground max-md:hidden">
          <SearchIcon className="size-4 shrink-0 text-sidebar-muted-foreground/80" />
          <input ref={search} value={query} onChange={(event) => { setQuery(event.target.value); }} placeholder={t('settings.search')} aria-label="Search settings"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && results[0] !== undefined) { onPick(results[0].id); setQuery(''); }
              if (event.key === 'Escape' && query !== '') { event.preventDefault(); event.stopPropagation(); setQuery(''); }
            }}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-sidebar-foreground outline-none placeholder:text-sidebar-muted-foreground" />
          {query !== '' ? (
            <button type="button" aria-label="Clear search" className="shrink-0 cursor-pointer" onClick={() => { setQuery(''); }}><XIcon className="size-3" /></button>
          ) : <Kbd>/</Kbd>}
        </label>
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
          {query.trim() !== '' ? (
            results.length === 0 ? <p className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground">{t('settings.noMatch')}</p> : (
              <ul className="flex flex-col gap-0.5">
                {results.map((page) => (
                  <li key={page.id}>
                    <button type="button" className={SIDEBAR_ROW} onClick={() => { onPick(page.id); setQuery(''); }}>
                      <page.Icon />
                      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-sidebar-foreground">{pageLabel(t, page)}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : (
            <div className="flex flex-col gap-4">
              {GROUPS.map((group, index) => (
                <div key={group.heading ?? index} className="flex flex-col gap-1">
                  {group.heading !== undefined ? <h3 className="px-2 text-xs font-medium text-sidebar-muted-foreground/80 max-md:sr-only">{groupHeading(t, group.heading)}</h3> : null}
                  <ul className="flex flex-col gap-0.5">
                    {group.pages.map((page) => (
                      <li key={page.id}>
                        <button type="button" aria-current={current === page.id ? 'page' : undefined} onClick={() => { onPick(page.id); }} title={pageLabel(t, page)} className={SIDEBAR_ROW}>
                          <page.Icon />
                          <span className="truncate max-md:sr-only">{pageLabel(t, page)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </nav>
  );
}

export function SettingsScreen({ onClose }: { onClose?: () => void }): React.JSX.Element {
  const t = useT();
  const { section } = useParams();
  const navigate = useNavigate();
  const search = useRef<HTMLInputElement>(null);
  const page = PAGES.find((item) => item.id === section);
  if (page === undefined) return <Navigate to="/settings/appearance" replace />;
  const close = onClose ?? ((): void => { void navigate(-1); });
  return (
    <AppRouteModal label="Settings" onClose={close}>
      <div className="relative flex min-h-0 flex-1" onKeyDown={(event) => {
        if (event.defaultPrevented || event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]')) return;
        if (!search.current?.offsetWidth) return;
        event.preventDefault();
        search.current.select();
      }}>
        <SettingsNav search={search} current={page.id} onPick={(id) => { void navigate(`/settings/${id}`, { replace: true }); }} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border ps-5 pe-2">
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-[13px]">
              <span className="text-muted-foreground">{t('settings.title')}</span>
              <span aria-hidden className="text-muted-foreground/60">/</span>
              <span className="truncate font-semibold text-foreground">{pageLabel(t, page)}</span>
            </nav>
            <div className="ms-auto flex shrink-0 items-center gap-1"><AppRouteModalClose onClose={close} /></div>
          </header>
          <SettingsPage key={page.id}><page.Component /></SettingsPage>
        </div>
      </div>
    </AppRouteModal>
  );
}

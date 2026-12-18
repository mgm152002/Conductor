import { Suspense, lazy, useRef } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate, type Location } from 'react-router-dom';
import { AppLayout } from './components/AppLayout';
import { DEFAULT_PATH, NAV_ENTRIES } from './navigation';
import type { NavEntryId } from './navigation';
import { WorkScreen } from './screens/WorkScreen';
import { HomeScreen } from './screens/HomeScreen';
import { Spinner } from './components/ui/icons';
import { AutoSettle } from './hooks/useAutoSettle';

// Fast first paint: only the two surfaces a session can land on (Chat and
// Work) ship in the entry bundle. Every other destination is a separate
// chunk the renderer fetches on first navigation and caches afterwards, so
// startup never pays for Settings, Memory, the PR reader, and the rest.
const PullRequestScreen = lazy(() => import('./screens/PullRequestScreen').then((m) => ({ default: m.PullRequestScreen })));
const ProjectsScreen = lazy(() => import('./screens/ProjectsScreen').then((m) => ({ default: m.ProjectsScreen })));
const ActiveTasksScreen = lazy(() => import('./screens/ActiveTasksScreen').then((m) => ({ default: m.ActiveTasksScreen })));
const LearningScreen = lazy(() => import('./screens/LearningScreen').then((m) => ({ default: m.LearningScreen })));
const WorkflowsScreen = lazy(() => import('./screens/WorkflowsScreen').then((m) => ({ default: m.WorkflowsScreen })));
const SkillsScreen = lazy(() => import('./screens/SkillsScreen').then((m) => ({ default: m.SkillsScreen })));
const ConnectedAppsScreen = lazy(() => import('./screens/ConnectedAppsScreen').then((m) => ({ default: m.ConnectedAppsScreen })));
const MemoryScreen = lazy(() => import('./screens/MemoryScreen').then((m) => ({ default: m.MemoryScreen })));
const UsageScreen = lazy(() => import('./screens/UsageScreen').then((m) => ({ default: m.UsageScreen })));
const AgentsScreen = lazy(() => import('./screens/AgentsScreen').then((m) => ({ default: m.AgentsScreen })));
const AppsScreen = lazy(() => import('./screens/AppsScreen').then((m) => ({ default: m.AppsScreen })));
const SettingsScreen = lazy(() => import('./screens/SettingsScreen').then((m) => ({ default: m.SettingsScreen })));

function ScreenFallback(): React.JSX.Element {
  return (
    <div className="animate-page-in flex h-full items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
      <Spinner size={15} /> Loading…
    </div>
  );
}

// Maps each navigation entry id to the screen it routes to. Keyed by
// `NavEntryId` so adding or removing an entry in `navigation.ts` forces a
// matching screen here at compile time. The routes are generated from
// `NAV_ENTRIES`, keeping the sidebar and the router driven by one list.
const SCREENS: Record<NavEntryId, React.ElementType> = {
  home: HomeScreen,
  projects: ProjectsScreen,
  'active-tasks': ActiveTasksScreen,
  learning: LearningScreen,
  workflows: WorkflowsScreen,
  skills: SkillsScreen,
  'connected-apps': ConnectedAppsScreen,
  memory: MemoryScreen,
  usage: UsageScreen,
  settings: SettingsScreen,
};

/** Settings and Usage open as Route modal, over the page they were opened from. */
const isModalPath = (path: string): boolean => path === '/settings' || path.startsWith('/settings/') || path === '/usage';

function AppRoutes(): React.JSX.Element {
  const location = useLocation();
  const navigate = useNavigate();
  const lastPage = useRef<Location | null>(null);
  const modal = isModalPath(location.pathname);
  if (!modal && location.pathname !== '/secrets') lastPage.current = location;
  const behind: Location = modal ? (lastPage.current ?? { ...location, pathname: DEFAULT_PATH, search: '', hash: '' }) : location;
  const close = (): void => {
    if (lastPage.current) void navigate(-1);
    else void navigate(DEFAULT_PATH, { replace: true });
  };
  return (
    <>
      <AutoSettle />
      <Routes location={behind}>
        <Route element={<AppLayout />}>
          <Route index element={<Navigate to={DEFAULT_PATH} replace />} />
          <Route path="work" element={<WorkScreen />} />
          <Route path="agents" element={<Suspense fallback={<ScreenFallback />}><AgentsScreen /></Suspense>} />
          <Route path="apps" element={<Suspense fallback={<ScreenFallback />}><AppsScreen /></Suspense>} />
          <Route path="secrets" element={<Navigate to="/settings/secrets" replace />} />
          <Route path="pr/:workspaceId/:number" element={<Suspense fallback={<ScreenFallback />}><PullRequestScreen /></Suspense>} />
          {NAV_ENTRIES.map((entry) => {
            const Screen = SCREENS[entry.id];
            // `path` leads with "/"; strip it for the relative child route.
            return (
              <Route
                key={entry.id}
                path={entry.path.replace(/^\//, '')}
                element={<Suspense fallback={<ScreenFallback />}><Screen /></Suspense>}
              />
            );
          })}
          <Route path="*" element={<Navigate to={DEFAULT_PATH} replace />} />
        </Route>
      </Routes>
      {modal ? (
        <Suspense fallback={null}>
          <Routes>
            <Route path="settings" element={<Navigate to="/settings/appearance" replace />} />
            <Route path="settings/:section" element={<SettingsScreen onClose={close} />} />
            <Route path="usage" element={<UsageScreen onClose={close} />} />
          </Routes>
        </Suspense>
      ) : null}
    </>
  );
}

// A HashRouter is used because the packaged renderer loads from a `file://`
// origin where path-based history has no server to resolve deep links.
export function App(): React.JSX.Element {
  return (
    <HashRouter>
      <AppRoutes />
    </HashRouter>
  );
}

import { useEffect, useMemo } from 'react';
import type { Workspace } from '@shared/domain';
import { useUiStore, useWorkspaceStore } from '../stores';
import { usePreferences } from '../stores/preferences';
import { useProjectArchiveStore } from '../stores/project-archive-store';
import { pickerProjects, toggleId } from '../lib/project-organization';

// Project lists for pickers (sidebar, composer, palette, @project mentions,
// agent and flow project selects): archived projects left out, favorites
// first. Use the raw workspace store when a lookup must still find an
// archived project (for example a thread header showing its own project).

let loading = false;

/** Visible projects, favorites first. Loads the stored archive once. */
export function usePickerProjects(): Workspace[] {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const archived = useProjectArchiveStore((s) => s.archived);
  const favorites = usePreferences((s) => s.favorites);
  useEffect(() => {
    if (loading) return;
    loading = true;
    void useProjectArchiveStore.getState().load();
  }, []);
  return useMemo(() => pickerProjects(workspaces, archived, favorites), [workspaces, archived, favorites]);
}

/** Ids of archived projects, for hiding their threads. */
export function useArchivedProjectIds(): ReadonlySet<string> {
  const archived = useProjectArchiveStore((s) => s.archived);
  return useMemo(() => new Set(archived), [archived]);
}

export function toggleFavoriteProject(id: string): void {
  const { favorites } = usePreferences.getState();
  usePreferences.setState({ favorites: toggleId(favorites, id) });
}

/** Archive a project; a sidebar filtered to it goes back to all projects. Favorites are kept for a restore. */
export function archiveProject(id: string): void {
  useProjectArchiveStore.getState().archive(id);
  const ui = useUiStore.getState();
  if (ui.workProject === id) ui.setWorkProject(null);
}

export function restoreProject(id: string): void {
  useProjectArchiveStore.getState().restore(id);
}

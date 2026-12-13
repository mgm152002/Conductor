// Project archive and favorites, as pure list helpers. Archiving hides a
// project (and its threads) from the sidebar, project pickers and Work; the
// project, its threads and its folder are untouched. Favorites sort first in
// every project picker, in the order they were starred.

/** Ids from an untrusted stored value: strings only, deduplicated, order kept. */
export function normalizeIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === 'string' && id !== ''))];
}

/** Add `id` when absent, remove it when present. */
export function toggleId(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

/** Favorites first (in favorite order), then the rest in their incoming order. */
export function orderProjects<T extends { id: string }>(projects: readonly T[], favorites: readonly string[]): T[] {
  const rank = new Map(favorites.map((id, index) => [id, index]));
  return projects
    .map((project, index) => ({ project, index, rank: rank.get(project.id) ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.project);
}

/** What a project picker offers: archived projects dropped, favorites first. */
export function pickerProjects<T extends { id: string }>(
  projects: readonly T[],
  archived: readonly string[],
  favorites: readonly string[],
): T[] {
  const hidden = new Set(archived);
  return orderProjects(projects.filter((project) => !hidden.has(project.id)), favorites);
}

/** Archived projects that still exist, in their incoming order. */
export function archivedProjects<T extends { id: string }>(projects: readonly T[], archived: readonly string[]): T[] {
  const hidden = new Set(archived);
  return projects.filter((project) => hidden.has(project.id));
}

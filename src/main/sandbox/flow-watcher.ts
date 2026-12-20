import { createHash } from 'node:crypto';
import type { FlowWatchMode } from '@shared/agent-flows';

const MAX_SNAPSHOT_CHARS = 200_000;
const MAX_SUMMARY_CHARS = 40_000;
const DEFAULT_TIMEOUT_MS = 20_000;
const USER_AGENT = 'Conductor-Flow-Watcher/1.0';
const JSON_ARRAY_KEYS = ['items', 'postings', 'jobs', 'results', 'data', 'entries'] as const;

export interface ParsedGitHubUrl {
  owner: string;
  repo: string;
  ref?: string;
  path?: string;
}

/** Parse a GitHub repository, tree, or blob URL into owner/repo/ref/path components. */
export function parseGitHubUrl(url: string): ParsedGitHubUrl | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.hostname.toLowerCase() !== 'github.com') return null;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0]!;
    const repo = parts[1]!.replace(/\.git$/i, '');
    if (owner === '' || repo === '') return null;
    if (parts.length === 2) return { owner, repo };
    if ((parts[2] === 'tree' || parts[2] === 'blob') && parts[3] !== undefined && parts[3] !== '') {
      const ref = parts[3];
      const path = parts.length > 4 ? parts.slice(4).join('/') : undefined;
      return { owner, repo, ref, ...(path !== undefined ? { path } : {}) };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Compute newly added non-empty lines from `previous` to `current` using a
 * multiset frequency map so appended or reordered rows (such as SimplifyJobs
 * README tables) are detected accurately while preserving order.
 */
export function diffAddedLines(previous: string, current: string, maxLines = 120): string[] {
  const toLines = (text: string): string[] =>
    text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
  const counts = new Map<string, number>();
  for (const line of toLines(previous)) {
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  const added: string[] = [];
  for (const line of toLines(current)) {
    const remaining = counts.get(line) ?? 0;
    if (remaining > 0) {
      counts.set(line, remaining - 1);
    } else {
      added.push(line);
      if (added.length >= maxLines) break;
    }
  }
  return added;
}

export interface WatchCheckInput {
  url: string;
  mode?: FlowWatchMode;
  etag?: string | null;
  lastModified?: string | null;
  lastHash?: string | null;
  lastSnapshot?: string | null;
  filter?: string | null;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export interface WatchCheckResult {
  status: 'unchanged' | 'baseline' | 'changed';
  etag: string | null;
  lastModified: string | null;
  hash: string;
  snapshot: string;
  summary: string;
  addedCount: number;
  matchedFilter: boolean;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function firstLine(text: string): string {
  return text.split(/\r?\n/)[0]?.trim() ?? '';
}

function buildHeaders(input: WatchCheckInput, accept?: string, conditional = true): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
  if (accept !== undefined) headers['Accept'] = accept;
  if (conditional) {
    if (input.etag !== undefined && input.etag !== null && input.etag !== '') headers['If-None-Match'] = input.etag;
    if (input.lastModified !== undefined && input.lastModified !== null && input.lastModified !== '') {
      headers['If-Modified-Since'] = input.lastModified;
    }
  }
  return headers;
}

function matchesFilter(filter: string | null | undefined, added: readonly string[], summary: string): boolean {
  const trimmed = filter?.trim();
  if (trimmed === undefined || trimmed === '') return true;
  const haystack = added.length > 0 ? added.join('\n') : summary;
  try {
    return new RegExp(trimmed, 'i').test(haystack);
  } catch {
    return haystack.toLowerCase().includes(trimmed.toLowerCase());
  }
}

function makeResult(
  input: WatchCheckInput,
  status: WatchCheckResult['status'],
  etag: string | null,
  lastModified: string | null,
  hash: string,
  snapshot: string,
  summary: string,
  added: readonly string[],
): WatchCheckResult {
  return {
    status,
    etag,
    lastModified,
    hash,
    snapshot: snapshot.slice(0, MAX_SNAPSHOT_CHARS),
    summary: summary.slice(0, MAX_SUMMARY_CHARS),
    addedCount: added.length,
    matchedFilter: status === 'changed' ? matchesFilter(input.filter, added, summary) : true,
  };
}

function normalizeHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<!--[\s\S]*?-->/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:tr|li|p|div|section|article|h[1-6])>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' | ')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n');
}

function extractJsonArray(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of JSON_ARRAY_KEYS) {
      if (Array.isArray(record[key])) return record[key] as unknown[];
    }
  }
  return null;
}

interface GitHubCommitSummary {
  sha?: string;
  html_url?: string;
  commit?: { message?: string };
}

interface GitHubCommitDetail {
  files?: Array<{ filename?: string; patch?: string }>;
}

/** Poll a pinned URL (GitHub repo/file, JSON feed, or webpage) and detect new changes. */
export async function checkWatchTarget(input: WatchCheckInput): Promise<WatchCheckResult> {
  const fetchFn = input.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => { controller.abort(); }, input.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    const mode = input.mode ?? 'auto';
    const gh = parseGitHubUrl(input.url);

    // 1. GitHub mode: poll commits API (ETag-friendly, 304s don't burn rate limit)
    if (mode === 'github' || (mode === 'auto' && gh !== null)) {
      if (gh === null) throw new Error(`Not a valid GitHub URL: ${input.url}`);
      const params = new URLSearchParams({ per_page: '1' });
      if (gh.ref !== undefined) params.set('sha', gh.ref);
      if (gh.path !== undefined) params.set('path', gh.path);
      const apiUrl = `https://api.github.com/repos/${gh.owner}/${gh.repo}/commits?${params.toString()}`;
      const res = await fetchFn(apiUrl, {
        headers: buildHeaders(input, 'application/vnd.github+json'),
        signal: controller.signal,
      });
      const etag = res.headers.get('etag') ?? input.etag ?? null;
      const lastModified = res.headers.get('last-modified') ?? input.lastModified ?? null;

      if (res.status === 304) {
        return makeResult(input, 'unchanged', etag, lastModified, input.lastHash ?? '', input.lastSnapshot ?? '', `No changes detected on ${input.url}.`, []);
      }

      // If GitHub API rate-limits (403/429), fall back to raw file diffing.
      if (res.status === 403 || res.status === 429) {
        const rawUrl = `https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/${gh.ref ?? 'HEAD'}/${gh.path ?? 'README.md'}`;
        return await checkWatchTarget({
          ...input,
          url: rawUrl,
          mode: 'webpage',
        });
      }

      if (!res.ok) {
        throw new Error(`GitHub API returned HTTP ${res.status} for ${input.url}`);
      }

      const commits = (await res.json()) as GitHubCommitSummary[];
      const latest = Array.isArray(commits) ? commits[0] : undefined;
      const sha = latest?.sha;
      if (typeof sha !== 'string' || sha === '') {
        throw new Error(`No commits found for ${input.url}`);
      }

      const message = latest?.commit?.message ?? '';
      const shortSha = sha.slice(0, 7);
      const title = firstLine(message) || '(no commit message)';

      if (input.lastHash === sha) {
        return makeResult(input, 'unchanged', etag, lastModified, sha, input.lastSnapshot ?? message, `No changes detected on ${input.url} (still at ${shortSha}).`, []);
      }

      if (input.lastHash === undefined || input.lastHash === null || input.lastHash === '') {
        return makeResult(
          input,
          'baseline',
          etag,
          lastModified,
          sha,
          message,
          `Baseline captured for ${input.url} (latest commit ${shortSha}: ${title}).`,
          [],
        );
      }

      // Fetch commit patch to extract newly added lines (e.g. newly added job postings).
      const added: string[] = [];
      try {
        const detailRes = await fetchFn(
          `https://api.github.com/repos/${gh.owner}/${gh.repo}/commits/${sha}`,
          { headers: buildHeaders(input, 'application/vnd.github+json', false), signal: controller.signal },
        );
        if (detailRes.ok) {
          const detail = (await detailRes.json()) as GitHubCommitDetail;
          for (const file of detail.files ?? []) {
            if (typeof file.patch !== 'string') continue;
            for (const line of file.patch.split(/\r?\n/)) {
              if (line.startsWith('+') && !line.startsWith('+++')) {
                const cleaned = line.slice(1).trim();
                if (cleaned !== '') added.push(cleaned);
                if (added.length >= 120) break;
              }
            }
            if (added.length >= 120) break;
          }
        }
      } catch {
        // Best-effort commit diff; commit metadata alone still triggers downstream scraper.
      }

      const commitUrl = latest?.html_url ?? `https://github.com/${gh.owner}/${gh.repo}/commit/${sha}`;
      const summaryParts = [
        `New update detected on ${input.url}`,
        `Commit: ${shortSha} — ${title}`,
        `Link: ${commitUrl}`,
        added.length > 0 ? `Newly added lines (${added.length}):\n${added.join('\n')}` : '',
      ].filter(Boolean);

      return makeResult(input, 'changed', etag, lastModified, sha, message, summaryParts.join('\n\n'), added);
    }

    // 2. Direct HTTP fetch (JSON or Webpage/text)
    const res = await fetchFn(input.url, {
      headers: buildHeaders(input),
      signal: controller.signal,
    });
    const etag = res.headers.get('etag') ?? input.etag ?? null;
    const lastModified = res.headers.get('last-modified') ?? input.lastModified ?? null;

    if (res.status === 304) {
      return makeResult(input, 'unchanged', etag, lastModified, input.lastHash ?? '', input.lastSnapshot ?? '', `No changes detected on ${input.url}.`, []);
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} while checking ${input.url}`);
    }

    const raw = await res.text();
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    const isJson = mode === 'json' || (mode === 'auto' && contentType.includes('application/json'));

    if (isJson) {
      const parsed: unknown = JSON.parse(raw);
      const arr = extractJsonArray(parsed);
      const normalized = JSON.stringify(arr ?? parsed);
      const hash = sha256(normalized);

      if (input.lastHash === hash) {
        return makeResult(input, 'unchanged', etag, lastModified, hash, input.lastSnapshot ?? normalized, `No changes detected on ${input.url}.`, []);
      }
      if (input.lastHash === undefined || input.lastHash === null || input.lastHash === '') {
        return makeResult(input, 'baseline', etag, lastModified, hash, normalized, `Baseline captured for ${input.url}.`, []);
      }

      let added: string[] = [];
      if (arr !== null) {
        let prevSet = new Set<string>();
        try {
          const prevParsed: unknown = JSON.parse(input.lastSnapshot ?? '[]');
          if (Array.isArray(prevParsed)) {
            prevSet = new Set(prevParsed.map((item) => JSON.stringify(item)));
          }
        } catch {
          prevSet = new Set();
        }
        added = arr
          .map((item) => JSON.stringify(item))
          .filter((serialized) => !prevSet.has(serialized))
          .slice(0, 120);
      } else {
        added = diffAddedLines(input.lastSnapshot ?? '', normalized);
      }

      const summary = [
        `New update detected on ${input.url}`,
        added.length > 0 ? `Newly added items (${added.length}):\n${added.join('\n')}` : 'JSON payload changed.',
      ].join('\n\n');
      return makeResult(input, 'changed', etag, lastModified, hash, normalized, summary, added);
    }

    // Webpage / plain text
    const normalized = contentType.includes('html') || raw.trimStart().startsWith('<')
      ? normalizeHtml(raw)
      : raw.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '').join('\n');
    const hash = sha256(normalized);

    if (input.lastHash === hash) {
      return makeResult(input, 'unchanged', etag, lastModified, hash, input.lastSnapshot ?? normalized, `No changes detected on ${input.url}.`, []);
    }
    if (input.lastHash === undefined || input.lastHash === null || input.lastHash === '') {
      return makeResult(input, 'baseline', etag, lastModified, hash, normalized, `Baseline captured for ${input.url}.`, []);
    }

    const added = diffAddedLines(input.lastSnapshot ?? '', normalized);
    const summary = [
      `New update detected on ${input.url}`,
      added.length > 0 ? `Newly added lines (${added.length}):\n${added.join('\n')}` : 'Page content changed.',
    ].join('\n\n');
    return makeResult(input, 'changed', etag, lastModified, hash, normalized, summary, added);
  } finally {
    clearTimeout(timer);
  }
}

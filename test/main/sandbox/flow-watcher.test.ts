import { describe, expect, it, vi } from 'vitest';
import { checkWatchTarget, diffAddedLines, parseGitHubUrl } from '../../../src/main/sandbox/flow-watcher';

function mockResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  const status = init.status ?? 200;
  const headers = new Headers(init.headers);
  if (status === 304) return new Response(null, { status: 304, headers });
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  if (typeof body !== 'string' && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  return new Response(text, { status, headers });
}

describe('parseGitHubUrl', () => {
  it('parses repo root, .git suffix, tree and blob paths, and rejects non-GitHub URLs', () => {
    expect(parseGitHubUrl('https://github.com/SimplifyJobs/Summer2027-Internships')).toEqual({
      owner: 'SimplifyJobs',
      repo: 'Summer2027-Internships',
    });
    expect(parseGitHubUrl('https://github.com/SimplifyJobs/Summer2027-Internships.git')).toEqual({
      owner: 'SimplifyJobs',
      repo: 'Summer2027-Internships',
    });
    expect(parseGitHubUrl('https://github.com/SimplifyJobs/Summer2027-Internships/blob/dev/README.md')).toEqual({
      owner: 'SimplifyJobs',
      repo: 'Summer2027-Internships',
      ref: 'dev',
      path: 'README.md',
    });
    expect(parseGitHubUrl('https://github.com/SimplifyJobs/Summer2027-Internships/tree/main')).toEqual({
      owner: 'SimplifyJobs',
      repo: 'Summer2027-Internships',
      ref: 'main',
    });
    expect(parseGitHubUrl('https://jobs.lever.co/stripe')).toBeNull();
    expect(parseGitHubUrl('not-a-url')).toBeNull();
  });
});

describe('diffAddedLines', () => {
  it('detects appended and duplicated rows accurately and respects maxLines', () => {
    const prev = '| Stripe | SWE Intern | SF |\n| Meta | SWE Intern | Menlo Park |';
    const curr = '| Meta | SWE Intern | Menlo Park |\n| Stripe | SWE Intern | SF |\n| Ramp | Backend Intern | NYC |\n| Linear | Fullstack Intern | Remote |';
    expect(diffAddedLines(prev, curr)).toEqual([
      '| Ramp | Backend Intern | NYC |',
      '| Linear | Fullstack Intern | Remote |',
    ]);
    expect(diffAddedLines(prev, curr, 1)).toEqual(['| Ramp | Backend Intern | NYC |']);
    expect(diffAddedLines('a\na', 'a\na\na')).toEqual(['a']);
  });
});

describe('checkWatchTarget', () => {
  it('watches a GitHub repo across baseline, 304 unchanged, and new commit with patch diff', async () => {
    const url = 'https://github.com/SimplifyJobs/Summer2027-Internships';
    const fetchFn = vi.fn<typeof fetch>()
      // 1. Baseline
      .mockResolvedValueOnce(mockResponse(
        [{ sha: 'aaaa111122223333', commit: { message: 'Initial postings' } }],
        { headers: { etag: '"e1"' } },
      ))
      // 2. 304 unchanged
      .mockResolvedValueOnce(mockResponse(null, { status: 304, headers: { etag: '"e1"' } }))
      // 3. New commit list
      .mockResolvedValueOnce(mockResponse(
        [{ sha: 'bbbb444455556666', html_url: `${url}/commit/bbbb444455556666`, commit: { message: 'Add Ramp and Figma internships' } }],
        { headers: { etag: '"e2"' } },
      ))
      // 4. Commit detail patch
      .mockResolvedValueOnce(mockResponse({
        files: [{
          filename: 'README.md',
          patch: '@@ -10,0 +11,2 @@\n+| Ramp | Backend Intern | NYC | Apply |\n+| Figma | SWE Intern | SF | Apply |',
        }],
      }));

    const first = await checkWatchTarget({ url, mode: 'auto', fetchFn });
    expect(first.status).toBe('baseline');
    expect(first.hash).toBe('aaaa111122223333');
    expect(first.etag).toBe('"e1"');

    const second = await checkWatchTarget({ url, mode: 'auto', etag: first.etag, lastHash: first.hash, lastSnapshot: first.snapshot, fetchFn });
    expect(second.status).toBe('unchanged');

    const third = await checkWatchTarget({ url, mode: 'auto', etag: second.etag, lastHash: second.hash, lastSnapshot: second.snapshot, fetchFn });
    expect(third.status).toBe('changed');
    expect(third.addedCount).toBe(2);
    expect(third.matchedFilter).toBe(true);
    expect(third.summary).toContain('| Ramp | Backend Intern | NYC | Apply |');
    expect(third.summary).toContain('| Figma | SWE Intern | SF | Apply |');
  });

  it('falls back to raw.githubusercontent.com README diff when GitHub API rate-limits (403)', async () => {
    const url = 'https://github.com/SimplifyJobs/Summer2027-Internships';
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(mockResponse({ message: 'API rate limit exceeded' }, { status: 403 }))
      .mockResolvedValueOnce(mockResponse('| Stripe | SWE Intern | SF |\n| Anthropic | Research Intern | SF |', { headers: { 'content-type': 'text/plain' } }));

    const result = await checkWatchTarget({
      url,
      mode: 'github',
      lastHash: 'old-hash',
      lastSnapshot: '| Stripe | SWE Intern | SF |',
      fetchFn,
    });
    expect(result.status).toBe('changed');
    expect(result.addedCount).toBe(1);
    expect(result.summary).toContain('| Anthropic | Research Intern | SF |');
  });

  it('diffs HTML pages cleanly and enforces watchFilter regex', async () => {
    const url = 'https://jobs.example.com/internships';
    const html1 = '<html><head><style>body{}</style><script>console.log(1)</script></head><body><ul><li>Stripe — Frontend Intern</li></ul></body></html>';
    const html2 = '<html><body><ul><li>Stripe — Frontend Intern</li><li>Databricks — Backend Intern</li></ul></body></html>';
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(mockResponse(html1, { headers: { 'content-type': 'text/html' } }))
      .mockResolvedValueOnce(mockResponse(html2, { headers: { 'content-type': 'text/html' } }))
      .mockResolvedValueOnce(mockResponse(html2, { headers: { 'content-type': 'text/html' } }));

    const base = await checkWatchTarget({ url, mode: 'webpage', fetchFn });
    expect(base.status).toBe('baseline');

    const miss = await checkWatchTarget({ url, mode: 'webpage', lastHash: base.hash, lastSnapshot: base.snapshot, filter: 'iOS|Swift', fetchFn });
    expect(miss.status).toBe('changed');
    expect(miss.matchedFilter).toBe(false);

    const hit = await checkWatchTarget({ url, mode: 'webpage', lastHash: base.hash, lastSnapshot: base.snapshot, filter: 'backend', fetchFn });
    expect(hit.status).toBe('changed');
    expect(hit.matchedFilter).toBe(true);
    expect(hit.summary).toContain('Databricks — Backend Intern');
  });

  it('diffs JSON feeds and extracts newly added items', async () => {
    const url = 'https://api.example.com/jobs.json';
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(mockResponse({ postings: [{ id: 1, company: 'Stripe' }] }))
      .mockResolvedValueOnce(mockResponse({ postings: [{ id: 1, company: 'Stripe' }, { id: 2, company: 'OpenAI' }] }));

    const base = await checkWatchTarget({ url, mode: 'json', fetchFn });
    expect(base.status).toBe('baseline');

    const next = await checkWatchTarget({ url, mode: 'json', lastHash: base.hash, lastSnapshot: base.snapshot, fetchFn });
    expect(next.status).toBe('changed');
    expect(next.addedCount).toBe(1);
    expect(next.summary).toContain('"company":"OpenAI"');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SqliteStore } from '@main/db/store';
import { parseDraft } from '@main/sandbox/flow-draft';
import { AgentFlowService } from '@main/sandbox/flow-service';
import { FlowInputSchema, flowProblem, type FlowInput, type FlowRun } from '@shared/agent-flows';

const github = 'https://github.com/SimplifyJobs/Summer2027-Internships';
const commits = 'https://api.github.com/repos/SimplifyJobs/Summer2027-Internships/commits';
const initialHash = 'aaaa111122223333';
const changedHash = 'bbbb444455556666';
const postings = ['Ramp', 'Figma', 'Linear', 'Stripe', 'Databricks'].map((company) => ({
  company, role: 'Software Engineering Intern',
}));
const addedRows = postings.map(({ company, role }) => `| ${company} | ${role} | Apply |`);
const agents = ['Web Researcher', 'Tailor', 'Apply'].map((name) => ({ id: randomUUID(), name, description: '' }));
const [researcher, tailor, apply] = agents;

function pipeline(onBatchError: 'continue' | 'stop' = 'continue'): FlowInput {
  return {
    name: 'Simplify internship postings',
    input: '',
    nodes: [
      { id: 'watch', kind: 'watch', agentId: '', watchUrl: github, watchMode: 'github', watchIntervalMinutes: 15, watchFilter: 'Intern', prompt: '', x: 0, y: 0 },
      { id: 'scraper', kind: 'agent', agentId: researcher!.id, prompt: 'Extract new postings as JSON', x: 200, y: 0 },
      { id: 'batch', kind: 'batch', agentId: '', batchSize: 2, batchMode: 'json', onBatchError, prompt: '', x: 400, y: 0 },
      { id: 'tailor', kind: 'agent', agentId: tailor!.id, prompt: 'Tailor batch {{batch_index}} of {{batch_total}}\n{{batch}}', x: 600, y: 0 },
      { id: 'apply', kind: 'agent', agentId: apply!.id, prompt: 'Apply for batch {{batch_index}} of {{batch_total}}', x: 800, y: 0 },
    ],
    edges: [
      { from: 'watch', to: 'scraper' },
      { from: 'scraper', to: 'batch' },
      { from: 'batch', to: 'tailor' },
      { from: 'tailor', to: 'apply' },
    ],
    schedule: null,
  };
}

function commitList(sha: string): Response {
  return Response.json([{ sha, html_url: `${github}/commit/${sha}`, commit: { message: 'Update internship postings' } }], {
    headers: { etag: `"${sha}"` },
  });
}

function githubChanges() {
  return vi.fn<typeof fetch>()
    .mockResolvedValueOnce(commitList(initialHash))
    .mockResolvedValueOnce(commitList(changedHash))
    .mockResolvedValueOnce(Response.json({
      files: [{
        filename: 'README.md',
        patch: ['@@ -10,0 +11,5 @@', ...addedRows.map((row) => `+${row}`)].join('\n'),
      }],
    }));
}

const roots: string[] = [];
const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function setup(fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(commitList(initialHash))) {
  const root = mkdtempSync(join(tmpdir(), 'flows-'));
  roots.push(root);
  const store = new SqliteStore(join(root, 'f.db'));
  stores.push(store);
  await store.migrate();
  const started: Array<{ id: string; objective: string }> = [];
  const replies = new Map<string, string>();
  let clock = new Date(2026, 10, 18, 8, 0);
  const service = new AgentFlowService({
    store,
    agents: {
      get: (id) => agents.find((agent) => agent.id === id),
      list: () => agents,
      startingCli: (_id, cli) => cli ?? 'claude-code',
      bindThread: () => {},
    },
    workspaceId: () => 'ws',
    now: () => clock,
    fetch,
  });
  service.setTaskCreator(async (input) => {
    const task = { id: randomUUID(), threadId: undefined };
    started.push({ id: task.id, objective: input.objective });
    input.onCreated?.(task as never);
    return task as never;
  });
  service.setReplyReader((taskId) => replies.get(taskId) ?? '');
  async function complete(task: { id: string }, output: string) {
    replies.set(task.id, output);
    await service.taskSettled({ id: task.id, state: 'COMPLETED' });
  }
  return {
    service, started, complete, fetch,
    now: () => clock.toISOString(),
    advanceMinutes: (minutes: number) => { clock = new Date(clock.getTime() + minutes * 60_000); },
  };
}

function step(run: FlowRun, stepId: string, batchIndex?: number) {
  return run.nodes.find((node) => node.stepId === stepId && node.batchIndex === batchIndex);
}

describe('Watcher and Batch Loader validation', () => {
  it.each([
    ['a missing URL', (flow: FlowInput) => { delete flow.nodes[0]!.watchUrl; }, /valid http/],
    ['an FTP URL', (flow: FlowInput) => { flow.nodes[0]!.watchUrl = 'ftp://example.com/jobs'; }, /valid http/],
    ['an empty URL', (flow: FlowInput) => { flow.nodes[0]!.watchUrl = ''; }, /valid http/],
    ['an incoming watcher arrow', (flow: FlowInput) => { flow.edges = [{ from: 'scraper', to: 'watch' }]; }, /incoming arrows/],
    ['an invalid watcher regex', (flow: FlowInput) => { flow.nodes[0]!.watchFilter = '['; }, /valid regex/],
    ['nested batch loaders', (flow: FlowInput) => {
      flow.nodes.push({ ...flow.nodes[2]!, id: 'batch2' });
      flow.edges.push({ from: 'tailor', to: 'batch2' });
    }, /downstream of another batch loader/],
  ] as const)('rejects %s', async (_label, mutate, error) => {
    const { service } = await setup();
    const input = pipeline();
    mutate(input);
    // The schema checks field shape; save applies the graph rules to the parsed input.
    const parsed = FlowInputSchema.parse(input);
    expect(flowProblem(parsed.nodes, parsed.edges)).toMatch(error);
    expect(() => service.save(parsed)).toThrow(error);
  });

  it('accepts the full pipeline and validates watcher and batch field ranges', async () => {
    const { service } = await setup();
    const input = pipeline();
    const parsed = FlowInputSchema.parse(input);
    expect(parsed).toEqual(input);
    expect(flowProblem(parsed.nodes, parsed.edges)).toBeUndefined();
    expect(service.save(parsed)).toMatchObject({ nodes: input.nodes, edges: input.edges });
    input.nodes[0]!.watchIntervalMinutes = 0;
    input.nodes[2]!.batchSize = 0;
    const invalid = FlowInputSchema.safeParse(input);
    expect(invalid.error?.issues.map(({ path }) => path)).toEqual([
      ['nodes', 0, 'watchIntervalMinutes'],
      ['nodes', 2, 'batchSize'],
    ]);
  });
});

describe('Watcher and Batch Loader integration', () => {
  it('polls Simplify, hands the GitHub patch to the researcher, then tailors and applies in three sequential batches', async () => {
    const { service, started, complete, fetch, now, advanceMinutes } = await setup(githubChanges());
    const flow = service.save(pipeline());
    const currentRun = () => service.runs(flow.id)[0]!;

    await service.tick();
    expect(service.watcherStates(flow.id)).toEqual([{
      nodeId: 'watch', url: github, hasBaseline: true, lastCheckedAt: now(), lastChangedAt: null, lastError: null,
    }]);
    expect(service.runs(flow.id)).toEqual([]);
    expect(started).toEqual([]);

    advanceMinutes(15);
    await service.tick();
    expect(fetch.mock.calls.map(([url]) => String(url).split('?')[0])).toEqual([commits, commits, `${commits}/${changedHash}`]);
    expect(service.runs(flow.id)).toHaveLength(1);
    expect(currentRun()).toMatchObject({ trigger: 'watch', status: 'running' });
    const watch = step(currentRun(), 'watch');
    expect(watch).toMatchObject({ status: 'done', taskId: null });
    for (const row of addedRows) expect(watch?.output).toContain(row);
    expect(started).toHaveLength(1);
    expect(step(currentRun(), 'scraper')).toMatchObject({ status: 'running', taskId: started[0]!.id });
    expect(started[0]!.objective).toContain(`Watcher (${github}) finished and said:\n${watch!.output}`);
    await complete(started[0]!, JSON.stringify(postings));

    expect(step(currentRun(), 'batch')).toMatchObject({
      status: 'done', note: 'Loaded 5 items into 3 batches (json, size 2).',
    });
    expect(currentRun().nodes.filter((node) => node.batchIndex !== undefined).map((node) => node.batchTotal)).toEqual(Array(8).fill(3));
    const batches = [postings.slice(0, 2), postings.slice(2, 4), postings.slice(4)];
    const payloads = batches.map((items, index) => [
      `[Batch ${index + 1} of 3 — items ${index * 2 + 1}–${index * 2 + items.length} of 5]`,
      ...items.map((item) => JSON.stringify(item)),
    ].join('\n'));

    for (const [index, payload] of payloads.entries()) {
      const batchIndex = index + 1;
      const tailorTask = started[2 * index + 1]!;
      const loader = step(currentRun(), 'batch', index === 0 ? undefined : batchIndex);
      expect(loader).toMatchObject({ status: 'done', output: payload, taskId: null });
      expect(started).toHaveLength(2 * index + 2);
      expect(step(currentRun(), 'tailor', batchIndex)).toMatchObject({ status: 'running', taskId: tailorTask.id });
      expect(step(currentRun(), 'apply', batchIndex)?.status).toBe('waiting');
      for (let upcoming = batchIndex + 1; upcoming <= batches.length; upcoming += 1) {
        for (const id of ['batch', 'tailor', 'apply']) {
          expect(step(currentRun(), id, upcoming)).toMatchObject({ status: 'waiting', taskId: null });
        }
      }
      expect(tailorTask.objective).toContain(`Your step:\nTailor batch ${batchIndex} of 3\n${payload}`);
      for (const item of postings.filter((item) => !batches[index]!.includes(item))) {
        expect(tailorTask.objective).not.toContain(JSON.stringify(item));
      }

      const tailored = `Tailored applications for batch ${batchIndex}`;
      await complete(tailorTask, tailored);
      expect(started).toHaveLength(2 * index + 3);
      const applyTask = started[2 * index + 2]!;
      expect(step(currentRun(), 'apply', batchIndex)).toMatchObject({ status: 'running', taskId: applyTask.id });
      expect(applyTask.objective).toContain(`Your step:\nApply for batch ${batchIndex} of 3`);
      expect(applyTask.objective).toContain(`Tailor finished and said:\n${tailored}`);
      await complete(applyTask, `Submitted batch ${batchIndex}`);
    }

    const finished = currentRun();
    const [history] = service.history();
    expect(history).toMatchObject({ id: finished.id, flowName: flow.name });
    expect(started).toHaveLength(7);
    for (const run of [finished, history!]) {
      expect(run).toMatchObject({ status: 'done', trigger: 'watch', finishedAt: now() });
      expect(run.nodes.every(({ status }) => status === 'done')).toBe(true);
      for (const [index, output] of payloads.entries()) {
        const batchIndex = index + 1;
        expect(step(run, 'batch', index === 0 ? undefined : batchIndex)).toMatchObject({
          output, ...(index === 0 ? {} : { batchIndex, batchTotal: 3 }),
        });
        expect(step(run, 'tailor', batchIndex)).toMatchObject({ batchIndex, batchTotal: 3, output: `Tailored applications for batch ${batchIndex}` });
        expect(step(run, 'apply', batchIndex)).toMatchObject({ batchIndex, batchTotal: 3, output: `Submitted batch ${batchIndex}` });
      }
    }
  });

  it.each(['continue', 'stop'] as const)('handles a failed first batch with the %s policy', async (policy) => {
    const { service, started, complete } = await setup();
    const flow = service.save(pipeline(policy));
    const currentRun = () => service.runs(flow.id)[0]!;
    await service.run(flow.id, 'manual');
    await complete(started[0]!, JSON.stringify(postings.slice(0, 3)));
    expect(started).toHaveLength(2);
    expect(step(currentRun(), 'tailor', 1)?.status).toBe('running');

    await service.taskSettled({ id: started[1]!.id, state: 'FAILED' });
    expect(step(currentRun(), 'tailor', 1)?.status).toBe('failed');
    expect(step(currentRun(), 'apply', 1)?.status).toBe('skipped');

    if (policy === 'continue') {
      expect(started).toHaveLength(3);
      expect(step(currentRun(), 'batch', 2)?.status).toBe('done');
      expect(step(currentRun(), 'tailor', 2)).toMatchObject({ status: 'running', taskId: started[2]!.id });
      expect(started[2]!.objective).toContain(JSON.stringify(postings[2]));
      await complete(started[2]!, 'Tailored the remaining posting');
      expect(started).toHaveLength(4);
      expect(step(currentRun(), 'apply', 2)).toMatchObject({ status: 'running', taskId: started[3]!.id });
      await complete(started[3]!, 'Submitted the remaining application');
      expect(step(currentRun(), 'tailor', 2)?.status).toBe('done');
      expect(step(currentRun(), 'apply', 2)).toMatchObject({ status: 'done', output: 'Submitted the remaining application' });
    } else {
      expect(started).toHaveLength(2);
      for (const id of ['batch', 'tailor', 'apply']) {
        expect(step(currentRun(), id, 2)).toMatchObject({ status: 'skipped', taskId: null });
      }
    }
    expect(currentRun().status).toBe('failed');
    expect(currentRun().finishedAt).not.toBeNull();
  });

  it('finishes successfully on an empty scraper reply without starting downstream agents', async () => {
    const { service, started, complete } = await setup();
    const flow = service.save(pipeline());
    await service.run(flow.id, 'manual');
    await complete(started[0]!, '[]');

    const [run] = service.runs(flow.id);
    expect(run!.status).toBe('done');
    expect(run!.nodes).toHaveLength(5);
    expect(step(run!, 'batch')).toMatchObject({ status: 'done', output: '', note: 'No items found to batch.' });
    for (const id of ['tailor', 'apply']) {
      expect(step(run!, id)).toMatchObject({ status: 'skipped', taskId: null, note: 'No items to process in batch.' });
    }
    expect(started).toHaveLength(1);
  });

  it('polls and passes the watched URL to the researcher on an unchanged manual run', async () => {
    const { service, started, fetch, now, advanceMinutes } = await setup(vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(commitList(initialHash))
      .mockResolvedValueOnce(new Response(null, { status: 304 })));
    const flow = service.save(pipeline());
    await service.tick();
    expect(service.runs(flow.id)).toEqual([]);

    advanceMinutes(1);
    const run = await service.run(flow.id, 'manual');
    expect(run.trigger).toBe('manual');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[1]![0])).toContain(commits);
    expect(new Headers(fetch.mock.calls[1]![1]?.headers).get('if-none-match')).toBe(`"${initialHash}"`);
    expect(service.watcherStates(flow.id)).toEqual([expect.objectContaining({ lastCheckedAt: now(), lastChangedAt: null })]);
    const watch = step(run, 'watch');
    expect(watch).toMatchObject({
      status: 'done', output: expect.stringContaining(`Manual run — watched URL: ${github}`),
      note: 'No new changes since last check; passing watched URL forward.',
    });
    expect(started).toHaveLength(1);
    expect(started[0]!.objective).toContain(`Watcher (${github}) finished and said:\n${watch!.output}`);
  });

  it('checks a watcher immediately and starts a watch run when the next check sees a change', async () => {
    const { service, started, now, advanceMinutes } = await setup(githubChanges());
    const flow = service.save(pipeline());
    const baseline = await service.checkWatcherNow(flow.id, 'watch');
    expect(baseline.status).toBe('baseline');
    expect(baseline.runId).toBeUndefined();
    expect(service.watcherStates(flow.id)).toEqual([expect.objectContaining({
      nodeId: 'watch', hasBaseline: true, lastCheckedAt: now(), lastChangedAt: null,
    })]);
    expect(service.runs(flow.id)).toEqual([]);

    advanceMinutes(1);
    const changed = await service.checkWatcherNow(flow.id, 'watch');
    expect(changed).toMatchObject({ status: 'changed', runId: expect.any(String) });
    expect(changed.summary).toContain(addedRows[0]);
    expect(service.watcherStates(flow.id)).toEqual([{
      nodeId: 'watch', url: github, hasBaseline: true, lastCheckedAt: now(), lastChangedAt: now(), lastError: null,
    }]);
    const [run] = service.runs(flow.id);
    expect(run).toMatchObject({ id: changed.runId, trigger: 'watch', status: 'running' });
    expect(step(run!, 'watch')).toMatchObject({ status: 'done', output: changed.summary });
    expect(started).toHaveLength(1);
    expect(started[0]!.objective).toContain(changed.summary);
  });
});

describe('parseDraft', () => {
  it('parses watcher and batch settings and links them to agent steps', () => {
    const result = parseDraft(JSON.stringify({
      name: 'Simplify internship postings',
      steps: [
        { key: 'watch', kind: 'watch', watchUrl: github, watchMode: 'github', watchIntervalMinutes: 15, watchFilter: 'Intern' },
        { key: 'scrape', kind: 'agent', agent: 'Web Researcher', prompt: 'Extract postings as JSON', after: ['watch'] },
        { key: 'batch', kind: 'batch', batchMode: 'json', batchSize: 2, maxBatches: 3, after: ['scrape'] },
        { key: 'tailor', kind: 'agent', agent: 'Tailor', prompt: 'Tailor {{batch}}', after: ['batch'] },
        { key: 'apply', kind: 'agent', agent: 'Apply', prompt: 'Apply', after: ['tailor'] },
      ],
    }), agents, false);

    expect(result).toMatchObject({ flow: { name: 'Simplify internship postings' } });
    if ('error' in result) throw new Error(result.error);
    const draft = FlowInputSchema.parse(result.flow);
    expect(draft.nodes).toMatchObject([
      { id: 'step-1', kind: 'watch', agentId: '', watchUrl: github, watchMode: 'github', watchIntervalMinutes: 15, watchFilter: 'Intern', watchEnabled: true },
      { id: 'step-2', kind: 'agent', agentId: researcher!.id, prompt: 'Extract postings as JSON' },
      { id: 'step-3', kind: 'batch', agentId: '', batchMode: 'json', batchSize: 2, maxBatches: 3, onBatchError: 'continue' },
      { id: 'step-4', kind: 'agent', agentId: tailor!.id, prompt: 'Tailor {{batch}}' },
      { id: 'step-5', kind: 'agent', agentId: apply!.id, prompt: 'Apply' },
    ]);
    expect(draft.edges).toEqual([
      { from: 'step-1', to: 'step-2' },
      { from: 'step-2', to: 'step-3' },
      { from: 'step-3', to: 'step-4' },
      { from: 'step-4', to: 'step-5' },
    ]);
    expect(flowProblem(draft.nodes, draft.edges)).toBeUndefined();
  });
});

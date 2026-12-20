import { describe, expect, it } from 'vitest';
import { chunkItems, expandBatchGraph, formatBatchPayload, parseBatchItems } from '@main/sandbox/flow-batch';
import { flowProblem, type FlowEdge, type FlowExecutionNode } from '@shared/agent-flows';

describe('parseBatchItems', () => {
  it('detects JSON arrays and normalizes their items', () => {
    expect(parseBatchItems('["  First ", "", {"role":"Engineer"}, 42]')).toEqual({
      items: ['First', '{"role":"Engineer"}', '42'],
      detectedFormat: 'json',
    });
  });

  it('extracts fenced JSON from surrounding text', () => {
    expect(parseBatchItems('Results\n```json\n["First", "Second"]\n```\nDone', 'json')).toEqual({
      items: ['First', 'Second'],
      detectedFormat: 'json',
    });
  });

  it.each(['postings', 'items'])('reads the %s array from a JSON object', (key) => {
    expect(parseBatchItems(JSON.stringify({ [key]: [' First ', 'Second'] }), 'json')).toEqual({
      items: ['First', 'Second'],
      detectedFormat: 'json',
    });
  });

  it('finds an array even when an earlier candidate field is scalar', () => {
    expect(parseBatchItems('{"items":2,"postings":["First","Second"]}').items).toEqual(['First', 'Second']);
  });

  it('preserves the Simplify table header and its data rows', () => {
    const header = '| Company | Role | Location | Application |\n| --- | :--- | ---: | --- |';
    const items = [
      '| Acme | Software Engineer | San Jose | [Apply](https://example.com/job) |',
      '| ↳ | Backend Engineer | Remote | [Apply](https://example.com/other) |',
    ];
    const raw = ['## Simplify listings', '', header, ...items, '', 'More roles coming soon.'].join('\n');
    expect(parseBatchItems(raw)).toEqual({ header, items, detectedFormat: 'markdown-table' });
    expect(formatBatchPayload(items.slice(1), 2, 2, 2, 2, header)).toBe(
      `[Batch 2 of 2 — items 2–2 of 2]\n${header}\n${items[1]}`,
    );
  });

  it('groups numbered items with their continuation lines', () => {
    expect(parseBatchItems('Open roles\n1. First\n   Remote\nFull time\n2) Second\n   On site')).toEqual({
      items: ['First\n   Remote\nFull time', 'Second\n   On site'],
      detectedFormat: 'numbered-list',
    });
  });

  it('groups bullets with their continuation lines', () => {
    expect(parseBatchItems('- First\n  Details\n* Second\n• Third')).toEqual({
      items: ['First\n  Details', 'Second', 'Third'],
      detectedFormat: 'bullet-list',
    });
  });

  it('accepts a single list item in explicit markdown mode', () => {
    expect(parseBatchItems('1. First\nDetails', 'markdown')).toEqual({
      items: ['First\nDetails'],
      detectedFormat: 'numbered-list',
    });
    expect(parseBatchItems('1. First\nDetails').detectedFormat).toBe('lines');
  });

  it('detects blocks separated by blank lines', () => {
    expect(parseBatchItems('First\nDetails\n  \nSecond\nMore details')).toEqual({
      items: ['First\nDetails', 'Second\nMore details'],
      detectedFormat: 'blocks',
    });
  });

  it('splits and trims nonempty lines in lines mode', () => {
    expect(parseBatchItems(' - First \r\n\r\n Second ', 'lines')).toEqual({
      items: ['- First', 'Second'],
      detectedFormat: 'lines',
    });
  });

  it('splits on a custom delimiter and defaults to three hyphens', () => {
    expect(parseBatchItems(' First || || Second ', 'delimiter', '||')).toEqual({
      items: ['First', 'Second'],
      detectedFormat: 'delimiter',
    });
    expect(parseBatchItems('First---Second', 'delimiter', '').items).toEqual(['First', 'Second']);
  });

  it('reports whitespace-only input as empty', () => {
    expect(parseBatchItems(' \r\n\t', 'json')).toEqual({ items: [], detectedFormat: 'empty' });
  });
});

describe('chunkItems', () => {
  it('splits exact multiples', () => {
    expect(chunkItems(['a', 'b', 'c', 'd'], 2, 4)).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('includes the remainder batch', () => {
    expect(chunkItems(['a', 'b', 'c'], 2, 4)).toEqual([['a', 'b'], ['c']]);
  });

  it('caps the number of batches and clamps both limits to one', () => {
    expect(chunkItems(['a', 'b', 'c'], 2, 1)).toEqual([['a', 'b']]);
    expect(chunkItems(['a', 'b', 'c'], 0, -1)).toEqual([['a']]);
  });
});

function node(id: string, details: Partial<FlowExecutionNode> = {}): FlowExecutionNode {
  return { id, agentId: id, prompt: id, x: 0, y: 0, ...details };
}

function edge(from: string, to: string): FlowEdge {
  return { from, to };
}

function idGenerator(): () => string {
  let next = 0;
  return () => `added-${++next}`;
}

describe('expandBatchGraph', () => {
  it('expands a linear pipeline into three sequential batches', () => {
    const nodes = [
      node('scraper'),
      node('batch', { kind: 'batch', x: 20, y: 40, onBatchError: 'continue' }),
      node('tailor'),
      node('apply', { attemptOf: 'saved-apply' }),
    ];
    const edges = [edge('scraper', 'batch'), edge('batch', 'tailor'), edge('tailor', 'apply')];
    const result = expandBatchGraph(nodes, edges, 'batch', [['a', 'b'], ['c', 'd'], ['e']], 5, undefined, idGenerator());

    expect(result.batch1Payload).toBe('[Batch 1 of 3 — items 1–2 of 5]\na\nb');
    expect(result.nodes.slice(0, 4)).toEqual([
      nodes[0],
      nodes[1],
      { ...nodes[2], batchIndex: 1, batchTotal: 3 },
      { ...nodes[3], batchIndex: 1, batchTotal: 3 },
    ]);
    expect(result.addedNodes).toEqual([
      node('added-1', {
        kind: 'batch_item', agentId: '', attemptOf: 'batch', batchIndex: 2, batchTotal: 3,
        x: 20, y: 40, onBatchError: 'continue', prompt: '[Batch 2 of 3 — items 3–4 of 5]\nc\nd',
      }),
      node('tailor', { id: 'added-2', attemptOf: 'tailor', batchIndex: 2, batchTotal: 3 }),
      node('apply', { id: 'added-3', attemptOf: 'saved-apply', batchIndex: 2, batchTotal: 3 }),
      node('added-4', {
        kind: 'batch_item', agentId: '', attemptOf: 'batch', batchIndex: 3, batchTotal: 3,
        x: 20, y: 40, onBatchError: 'continue', prompt: '[Batch 3 of 3 — items 5–5 of 5]\ne',
      }),
      node('tailor', { id: 'added-5', attemptOf: 'tailor', batchIndex: 3, batchTotal: 3 }),
      node('apply', { id: 'added-6', attemptOf: 'saved-apply', batchIndex: 3, batchTotal: 3 }),
    ]);
    expect(result.edges).toEqual([
      ...edges,
      edge('apply', 'added-1'), edge('added-1', 'added-2'), edge('added-2', 'added-3'),
      edge('added-3', 'added-4'), edge('added-4', 'added-5'), edge('added-5', 'added-6'),
    ]);
    expect(flowProblem(result.nodes, result.edges)).toBeUndefined();
  });

  it('clones both branches of a diamond and waits for the merge', () => {
    const nodes = [node('batch', { kind: 'batch' }), node('a'), node('b'), node('merge')];
    const edges = [edge('batch', 'a'), edge('batch', 'b'), edge('a', 'merge'), edge('b', 'merge')];
    const result = expandBatchGraph(nodes, edges, 'batch', [['a'], ['b']], 2, undefined, idGenerator());
    expect(result.edges).toEqual([
      ...edges, edge('merge', 'added-1'),
      edge('added-1', 'added-2'), edge('added-1', 'added-3'),
      edge('added-2', 'added-4'), edge('added-3', 'added-4'),
    ]);
    expect(flowProblem(result.nodes, result.edges)).toBeUndefined();
  });

  it('preserves a conditional edge from shared upstream context', () => {
    const nodes = [node('batch', { kind: 'batch' }), node('context', { kind: 'condition' }), node('tailor')];
    const contextEdge = { ...edge('context', 'tailor'), when: { label: 'ready' } };
    const edges = [edge('batch', 'tailor'), contextEdge];
    const result = expandBatchGraph(nodes, edges, 'batch', [['a'], ['b']], 2, undefined, idGenerator());
    expect(result.edges).toContainEqual({ ...contextEdge, to: 'added-2' });
    expect(flowProblem(result.nodes, result.edges)).toBeUndefined();
  });

  it('remaps a review loop whose predecessor appears later in node order', () => {
    const nodes = [
      node('batch', { kind: 'batch' }),
      node('review', { kind: 'review', loopTo: 'tailor' }),
      node('tailor'),
    ];
    const edges = [edge('batch', 'tailor'), edge('tailor', 'review')];
    const result = expandBatchGraph(nodes, edges, 'batch', [['a'], ['b']], 2, undefined, idGenerator());
    expect(result.addedNodes[1]).toMatchObject({ attemptOf: 'review', loopTo: 'added-3' });
    expect(flowProblem(result.nodes, result.edges)).toBeUndefined();
  });

  it('marks the downstream nodes even for a single batch', () => {
    const nodes = [node('batch', { kind: 'batch' }), node('tailor')];
    const edges = [edge('batch', 'tailor')];
    const result = expandBatchGraph(nodes, edges, 'batch', [['a']], 1, undefined, idGenerator());
    expect(result.nodes[1]).toMatchObject({ batchIndex: 1, batchTotal: 1 });
    expect(result.edges).toEqual(edges);
    expect(result.addedNodes).toEqual([]);
  });
});

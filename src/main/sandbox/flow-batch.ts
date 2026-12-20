import type { FlowBatchMode, FlowEdge, FlowExecutionNode } from '@shared/agent-flows';

export interface ParsedBatchInput {
  items: string[];
  header?: string;
  detectedFormat: 'json' | 'markdown-table' | 'numbered-list' | 'bullet-list' | 'blocks' | 'lines' | 'delimiter' | 'empty';
}

function jsonItems(raw: string): string[] {
  const fenced = raw.match(/```json[^\S\r\n]*\r?\n([\s\S]*?)```/i)?.[1];
  let value: unknown;
  try {
    value = JSON.parse(fenced ?? raw);
  } catch {
    return [];
  }

  let items = value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    items = ['items', 'postings', 'jobs', 'results', 'data', 'entries']
      .map((key) => record[key])
      .find(Array.isArray);
  }
  if (!Array.isArray(items)) return [];
  return items.map((item) => typeof item === 'string' ? item.trim() : JSON.stringify(item)).filter(Boolean);
}

function markdownTable(lines: readonly string[]): ParsedBatchInput | undefined {
  const rowPattern = /^\|.*\|$/;
  const separatorPattern = /^\|(?:\s*:?-{3,}:?\s*\|)+$/;
  for (let i = 0; i + 2 < lines.length; i++) {
    const header = lines[i]!.trim();
    const separator = lines[i + 1]!.trim();
    if (!rowPattern.test(header) || !separatorPattern.test(separator)) continue;

    const items: string[] = [];
    for (const line of lines.slice(i + 2)) {
      const row = line.trim();
      if (!rowPattern.test(row) || separatorPattern.test(row)) break;
      items.push(row);
    }
    if (items.length) {
      return { items, header: `${header}\n${separator}`, detectedFormat: 'markdown-table' };
    }
  }
  return undefined;
}

function listItems(lines: readonly string[], marker: RegExp): string[] {
  const items: string[] = [];
  let current: string[] | undefined;
  for (const line of lines) {
    if (marker.test(line)) {
      if (current) items.push(current.join('\n').trim());
      current = [line.replace(marker, '')];
    } else {
      current?.push(line);
    }
  }
  if (current) items.push(current.join('\n').trim());
  return items.filter(Boolean);
}

export function parseBatchItems(raw: string, mode: FlowBatchMode = 'auto', delimiter?: string): ParsedBatchInput {
  if (!raw.trim()) return { items: [], detectedFormat: 'empty' };
  if (mode === 'delimiter') {
    return { items: raw.split(delimiter || '---').map((item) => item.trim()).filter(Boolean), detectedFormat: 'delimiter' };
  }

  if (mode === 'json' || mode === 'auto') {
    const items = jsonItems(raw);
    if (mode === 'json' || items.length) return { items, detectedFormat: 'json' };
  }

  const lines = raw.split(/\r?\n/);
  if (mode === 'markdown' || mode === 'auto') {
    const table = markdownTable(lines);
    if (table) return table;

    const minimumItems = mode === 'markdown' ? 1 : 2;
    const numbered = listItems(lines, /^\s*\d+[.)]\s+/);
    if (numbered.length >= minimumItems) return { items: numbered, detectedFormat: 'numbered-list' };
    const bullets = listItems(lines, /^\s*[-*•]\s+/);
    if (mode === 'markdown' || bullets.length >= minimumItems) {
      return { items: bullets, detectedFormat: 'bullet-list' };
    }

    const blocks = raw.split(/\r?\n\s*\r?\n/).map((item) => item.trim()).filter(Boolean);
    if (blocks.length >= 2) return { items: blocks, detectedFormat: 'blocks' };
  }

  return { items: lines.map((line) => line.trim()).filter(Boolean), detectedFormat: 'lines' };
}

export function chunkItems(items: readonly string[], batchSize: number, maxBatches: number): string[][] {
  const size = Math.max(1, Math.floor(batchSize) || 1);
  const limit = Math.max(1, Math.floor(maxBatches) || 1);
  const batches: string[][] = [];
  for (let i = 0; i < items.length && batches.length < limit; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
}

export function formatBatchPayload(
  batch: readonly string[],
  batchIndex: number,
  batchTotal: number,
  totalItems: number,
  startIndex: number,
  header?: string,
): string {
  const endIndex = startIndex + batch.length - 1;
  const title = `[Batch ${batchIndex} of ${batchTotal} — items ${startIndex}–${endIndex} of ${totalItems}]`;
  const separator = batch.every((item) => !item.includes('\n')) ? '\n' : '\n\n';
  const body = header ? [header, ...batch].join('\n') : batch.join(separator);
  return body ? `${title}\n${body}` : title;
}

export function downstreamSubgraph(
  nodes: readonly FlowExecutionNode[],
  edges: readonly FlowEdge[],
  batchNodeId: string,
): { downstreamIds: Set<string>; tailIds: string[] } {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const outgoing = new Map<string, string[]>();
  for (const { from, to } of edges) {
    const targets = outgoing.get(from);
    if (targets) targets.push(to);
    else outgoing.set(from, [to]);
  }

  const visited = new Set([batchNodeId]);
  const pending = [batchNodeId];
  while (pending.length) {
    for (const to of outgoing.get(pending.pop()!) ?? []) {
      if (visited.has(to) || !nodeIds.has(to)) continue;
      visited.add(to);
      pending.push(to);
    }
  }
  visited.delete(batchNodeId);
  const tailIds = [...visited].filter((id) => !outgoing.get(id)?.some((to) => visited.has(to)));
  return { downstreamIds: visited, tailIds };
}

export interface BatchExpansionResult {
  nodes: FlowExecutionNode[];
  edges: FlowEdge[];
  addedNodes: FlowExecutionNode[];
  batch1Payload: string;
}

export function expandBatchGraph(
  nodes: readonly FlowExecutionNode[],
  edges: readonly FlowEdge[],
  batchNodeId: string,
  batches: readonly string[][],
  totalItems: number,
  header: string | undefined,
  nextId: () => string,
): BatchExpansionResult {
  const { downstreamIds, tailIds } = downstreamSubgraph(nodes, edges, batchNodeId);
  const batchTotal = batches.length;
  const firstBatch = batches[0] ?? [];
  const batch1Payload = formatBatchPayload(firstBatch, 1, batchTotal, totalItems, 1, header);
  const updatedNodes = nodes.map((node) => downstreamIds.has(node.id)
    ? { ...node, batchIndex: 1, batchTotal }
    : node);
  const allEdges = [...edges];
  const addedNodes: FlowExecutionNode[] = [];
  if (batchTotal <= 1 || downstreamIds.size === 0) {
    return { nodes: updatedNodes, edges: allEdges, addedNodes, batch1Payload };
  }

  const batchNode = nodes.find((node) => node.id === batchNodeId)!;
  const downstream = nodes.filter((node) => downstreamIds.has(node.id));
  const incomingEdges = edges.filter((edge) => downstreamIds.has(edge.to));
  let previousTails = tailIds;
  let startIndex = firstBatch.length + 1;
  for (let batchIndex = 2; batchIndex <= batchTotal; batchIndex++) {
    const batch = batches[batchIndex - 1]!;
    const batchItem: FlowExecutionNode = {
      id: nextId(),
      kind: 'batch_item',
      agentId: '',
      attemptOf: batchNodeId,
      batchIndex,
      batchTotal,
      ...(batchNode.onBatchError === undefined ? {} : { onBatchError: batchNode.onBatchError }),
      prompt: formatBatchPayload(batch, batchIndex, batchTotal, totalItems, startIndex, header),
      x: batchNode.x,
      y: batchNode.y,
    };
    const cloneIds = new Map(downstream.map((node) => [node.id, nextId()]));
    addedNodes.push(batchItem);
    for (const node of downstream) {
      const clone = {
        ...node,
        id: cloneIds.get(node.id)!,
        attemptOf: node.attemptOf ?? node.id,
        batchIndex,
        batchTotal,
      };
      if (node.loopTo !== undefined) clone.loopTo = cloneIds.get(node.loopTo) ?? node.loopTo;
      addedNodes.push(clone);
    }
    for (const from of previousTails) allEdges.push({ from, to: batchItem.id });
    for (const edge of incomingEdges) {
      const from = edge.from === batchNodeId ? batchItem.id : cloneIds.get(edge.from) ?? edge.from;
      allEdges.push({ ...edge, from, to: cloneIds.get(edge.to)! });
    }
    previousTails = tailIds.map((id) => cloneIds.get(id)!);
    startIndex += batch.length;
  }

  return { nodes: [...updatedNodes, ...addedNodes], edges: allEdges, addedNodes, batch1Payload };
}

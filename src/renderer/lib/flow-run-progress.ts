import type { FlowNode, FlowRun, FlowRunNode } from '@shared/agent-flows';
import type { SandboxAgent } from '@shared/sandbox-agents';

export function flowStepLabel(node: FlowNode, agents: ReadonlyMap<string, SandboxAgent>): string {
  switch (node.kind) {
    case 'review': return 'Review my reply';
    case 'reply': return 'Wait for your reply';
    case 'condition': return 'Branch on output';
    case 'delay': return 'Wait / Delay';
    case 'notify': return 'Send notification';
    case 'watch': return 'Watch URL';
    case 'batch': return 'Batch loader';
    default: return agents.get(node.agentId)?.name ?? 'Missing agent';
  }
}

/** A saved step's latest attempt in the batch it has reached. */
export function latestAttempt(run: FlowRun | undefined, stepId: string): FlowRunNode | undefined {
  const attempts = run?.nodes.filter((item) => item.stepId === stepId) ?? [];
  const latest = attempts.at(-1);
  if ((run?.status !== 'running' && run?.status !== 'paused') || latest?.batchIndex === undefined) return latest;

  // Batch expansion queues future copies up front. Keep them from masking live progress,
  // while still showing rewinds in the batch the step has reached.
  let reachedBatch = 1;
  for (const attempt of attempts) {
    if (attempt.status !== 'waiting') reachedBatch = Math.max(reachedBatch, attempt.batchIndex ?? 1);
  }
  return attempts.filter((attempt) => (attempt.batchIndex ?? 1) === reachedBatch).at(-1);
}

export function describeFlowActivity(run: FlowRun, labelFor: (node: FlowRunNode) => string): string {
  const active = run.nodes.filter((node) => node.status === 'running');
  return active.map((node) => {
    const action = node.note.trim() || labelFor(node);
    return node.batchIndex === undefined || node.batchTotal === undefined
      ? action
      : `Batch ${node.batchIndex} of ${node.batchTotal} · ${action}`;
  }).join(' · ') || 'Waiting for the next step';
}

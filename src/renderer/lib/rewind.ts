import type { Task } from '@shared/domain';

// How a Work thread lists its turns once prompts were edited: each run of
// consecutive replaced (superseded) turns folds into one "earlier version"
// section where it happened; the other turns stay in order.

export type ThreadSection =
  | { kind: 'turn'; task: Task; index: number; laterTurns: number }
  | { kind: 'earlier'; id: string; tasks: Task[] };

export function threadSections(turns: readonly Task[]): ThreadSection[] {
  const sections: ThreadSection[] = [];
  const current = turns.filter((t) => t.supersededBy === undefined).length;
  let seen = 0;
  turns.forEach((task, index) => {
    if (task.supersededBy !== undefined) {
      const last = sections[sections.length - 1];
      if (last?.kind === 'earlier') last.tasks.push(task);
      else sections.push({ kind: 'earlier', id: `earlier:${task.id}`, tasks: [task] });
      return;
    }
    seen += 1;
    sections.push({ kind: 'turn', task, index, laterTurns: current - seen });
  });
  return sections;
}

/** Edits are only taken while nothing in the thread is working. */
export function threadIdle(latest: Task): boolean {
  return latest.state === 'COMPLETED' || latest.state === 'FAILED' || latest.state === 'CANCELLED';
}

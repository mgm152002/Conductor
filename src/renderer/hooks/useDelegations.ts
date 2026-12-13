import { useCallback, useEffect, useState } from 'react';
import type { DelegationChangedEvent, DelegationLineage } from '@shared/delegation';

const EMPTY_LINEAGE = (threadKey: string): DelegationLineage => ({ threadKey, children: [] });

/** Live parent/child subagent lineage for a Work thread. */
export function useDelegations(threadKey: string | undefined): {
  lineage: DelegationLineage;
  refresh: () => void;
} {
  const [lineage, setLineage] = useState<DelegationLineage>(() => EMPTY_LINEAGE(threadKey ?? ''));

  const refresh = useCallback(() => {
    if (!threadKey || !window.conductor?.delegation) return;
    void window.conductor.delegation.list(threadKey)
      .then((next) => { setLineage(next); })
      .catch(() => undefined);
  }, [threadKey]);

  useEffect(() => {
    if (!threadKey) { setLineage(EMPTY_LINEAGE('')); return; }
    refresh();
  }, [threadKey, refresh]);

  useEffect(() => {
    if (!threadKey || !window.conductor?.on) return;
    let timer: number | undefined;
    const schedule = (): void => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; refresh(); }, 120);
    };
    const offDelegation = window.conductor.on('delegation.changed', (raw) => {
      const ev = raw as DelegationChangedEvent | undefined;
      if (!ev || ev.parentThreadKey === threadKey || ev.childThreadKey === threadKey) schedule();
      else schedule();
    });
    const offTask = window.conductor.on('task.updated', () => { schedule(); });
    const offApproval = window.conductor.on('approval.requested', () => { schedule(); });
    const offQuestion = window.conductor.on('question.requested', () => { schedule(); });
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      offDelegation();
      offTask();
      offApproval();
      offQuestion();
    };
  }, [threadKey, refresh]);

  return { lineage, refresh };
}

/** Set of all delegated child thread keys, so the sidebar can keep them nested under their parent. */
export function useDelegatedChildKeys(): Set<string> {
  const [keys, setKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!window.conductor?.delegation) return;
    let active = true;
    const load = (): void => {
      void window.conductor.delegation.childKeys()
        .then((list) => { if (active) setKeys(new Set(list)); })
        .catch(() => undefined);
    };
    load();
    const off = window.conductor.on('delegation.changed', load);
    return () => { active = false; off(); };
  }, []);

  return keys;
}

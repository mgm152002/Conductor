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

/**
 * Set of parent (and ancestor) thread keys that currently have at least one
 * active delegated subagent, so parent threads stay in the Working state while
 * their subagents are running.
 */
export function useActiveSubagentParentKeys(): Set<string> {
  const [keys, setKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const activeParentKeys = window.conductor?.delegation?.activeParentKeys;
    if (typeof activeParentKeys !== 'function') return;
    let active = true;
    let timer: number | undefined;
    const load = (): void => {
      void activeParentKeys()
        .then((list) => {
          if (!active) return;
          setKeys((prev) => {
            if (prev.size === list.length && list.every((k) => prev.has(k))) return prev;
            return new Set(list);
          });
        })
        .catch(() => undefined);
    };
    const schedule = (): void => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; load(); }, 80);
    };
    load();
    const offDelegation = window.conductor.on('delegation.changed', schedule);
    const offTask = window.conductor.on('task.updated', schedule);
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
      offDelegation();
      offTask();
    };
  }, []);

  return keys;
}

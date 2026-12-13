import { createContext, useContext } from 'react';
import type { DelegatedSubagent } from '@shared/delegation';

/** Live map of delegated subagents by delegation id for the active thread. */
export const DelegationContext = createContext<ReadonlyMap<string, DelegatedSubagent>>(new Map());

export function useDelegationById(delegationId: string): DelegatedSubagent | undefined {
  return useContext(DelegationContext).get(delegationId);
}

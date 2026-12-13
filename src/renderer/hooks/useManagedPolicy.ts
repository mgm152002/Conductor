import { useEffect, useState } from 'react';
import type { ManagedPolicyView } from '@shared/policy';

/** The organization policy main enforces, for reflecting it in Settings. Null until loaded or when not on the local desktop. */
export function useManagedPolicy(): ManagedPolicyView | null {
  const [policy, setPolicy] = useState<ManagedPolicyView | null>(null);
  useEffect(() => {
    let active = true;
    void window.conductor.desk?.policy?.().then((view) => { if (active) setPolicy(view); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  return policy;
}

import { AlertCircle, CheckCircle2, HelpCircle, ShieldAlert, XCircle } from 'lucide-react';
import type { DelegationRole, DelegationWorkState } from '@shared/delegation';
import { cn } from '../../lib/cn';

const ROLE_TINT: Record<DelegationRole, string> = {
  implementation: 'bg-sky-500/10 text-sky-600 dark:text-sky-300/90',
  research: 'bg-violet-500/10 text-violet-600 dark:text-violet-300/90',
  review: 'bg-amber-500/10 text-amber-600 dark:text-amber-300/90',
  design: 'bg-pink-500/10 text-pink-600 dark:text-pink-300/90',
  test: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300/90',
  general: 'bg-muted text-muted-foreground',
};

export function roleBadgeClass(role: string): string {
  return ROLE_TINT[role as DelegationRole] ?? ROLE_TINT.general;
}

export function shortModelName(model: string | undefined): string | undefined {
  if (!model) return undefined;
  return model.split('/').pop() ?? model;
}

export function SubagentStatusDot({ state, className }: { state: DelegationWorkState; className?: string }): React.JSX.Element {
  switch (state) {
    case 'working':
    case 'waiting_for_children':
      return (
        <span className={cn('relative inline-flex size-2 shrink-0 items-center justify-center', className)} aria-hidden="true">
          <span className="absolute inset-0 animate-ping rounded-full bg-sky-400/60" />
          <span className="relative size-2 rounded-full bg-sky-500 dark:bg-sky-400" />
        </span>
      );
    case 'waiting_for_approval':
    case 'waiting_for_question':
      return <span className={cn('size-2 shrink-0 rounded-full bg-amber-500 dark:bg-amber-400', className)} aria-hidden="true" />;
    case 'result_available':
      return <span className={cn('size-2 shrink-0 rounded-full bg-emerald-500 dark:bg-emerald-400', className)} aria-hidden="true" />;
    case 'failed':
      return <span className={cn('size-2 shrink-0 rounded-full bg-red-500 dark:bg-red-400', className)} aria-hidden="true" />;
    case 'cancelled':
      return <span className={cn('size-2 shrink-0 rounded-full bg-muted-foreground/50', className)} aria-hidden="true" />;
  }
}

export function subagentStatusMeta(state: DelegationWorkState): { label: string; pillClass: string } {
  switch (state) {
    case 'working':
      return { label: 'Working', pillClass: 'bg-sky-500/12 text-sky-600 dark:text-sky-300' };
    case 'waiting_for_children':
      return { label: 'Waiting on children', pillClass: 'bg-sky-500/12 text-sky-600 dark:text-sky-300' };
    case 'waiting_for_approval':
      return { label: 'Needs approval', pillClass: 'bg-amber-500/15 text-amber-600 dark:text-amber-300' };
    case 'waiting_for_question':
      return { label: 'Needs answer', pillClass: 'bg-amber-500/15 text-amber-600 dark:text-amber-300' };
    case 'result_available':
      return { label: 'Completed', pillClass: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300' };
    case 'failed':
      return { label: 'Failed', pillClass: 'bg-red-500/12 text-red-600 dark:text-red-300' };
    case 'cancelled':
      return { label: 'Cancelled', pillClass: 'bg-muted text-muted-foreground' };
  }
}

export function SubagentStatusIcon({ state }: { state: DelegationWorkState }): React.JSX.Element {
  switch (state) {
    case 'working':
    case 'waiting_for_children':
      return <SubagentStatusDot state={state} />;
    case 'waiting_for_approval':
      return <ShieldAlert size={11} className="shrink-0" />;
    case 'waiting_for_question':
      return <HelpCircle size={11} className="shrink-0" />;
    case 'result_available':
      return <CheckCircle2 size={11} className="shrink-0" />;
    case 'failed':
      return <AlertCircle size={11} className="shrink-0" />;
    case 'cancelled':
      return <XCircle size={11} className="shrink-0" />;
  }
}

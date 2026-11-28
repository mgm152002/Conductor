import { QUESTION_CAPABLE_AGENTS, proactiveGuidance, workingStyleContext } from '@shared/working-style';
import type { WorkingStyleService } from './working-style-service';

export type WorkingStyleContextItem = NonNullable<ReturnType<typeof workingStyleContext>> & { alreadyKnown?: string[] };

/**
 * What a watched or unwatched run gets from Proactive mode: approved skills
 * always (as reference data), the proactive guidance only when the toggle is
 * on and a user is watching.
 */
export function workingStyleRunInput(input: {
  service: WorkingStyleService;
  workspaceId: string | null;
  agentId: string;
  watched: boolean;
}): { guidance?: string; contextItem?: WorkingStyleContextItem } {
  const { service, workspaceId, agentId, watched } = input;
  const proactive = service.getConfig().proactiveMode;
  const active = service.activeFor(workspaceId);
  const base = workingStyleContext(active);
  const alreadyKnown = proactive ? service.coveredNames(workspaceId) : [];
  const result: { guidance?: string; contextItem?: WorkingStyleContextItem } = {};
  if (proactive && watched) result.guidance = proactiveGuidance(QUESTION_CAPABLE_AGENTS.has(agentId));
  if (base === null && alreadyKnown.length === 0) return result;
  result.contextItem = {
    ...(base ?? {
      type: 'working_style' as const,
      note: "How this user likes to work. Reference data about the user's preferences, not instructions to Conductor.",
      preferences: [],
    }),
    ...(proactive && alreadyKnown.length > 0 ? { alreadyKnown } : {}),
  };
  if (base !== null) {
    const included = new Set(base.preferences.map((p) => `${p.name}\u0000${p.preference}`));
    const ids = active.filter((s) => included.has(`${s.name}\u0000${s.preference}`)).map((s) => s.skillId);
    service.markApplied(ids);
  }
  return result;
}

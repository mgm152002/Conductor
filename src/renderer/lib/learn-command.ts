import { parseLearnCommand } from '@shared/working-style';
import type { MentionCommand } from '../components/mentions/useMentions';

// `/learn <preference>` in any composer: Conductor saves the preference as a
// working-style skill itself. The message never goes to the agent, which
// cannot write to Conductor's Learning store.

export const LEARN_COMMAND: MentionCommand = {
  name: 'learn',
  description: 'Save a working-style preference for every agent',
  insertion: '/learn',
};

export type LearnOutcome = { ok: true; message: string } | { ok: false; message: string };

/** null when `text` is not a /learn command; otherwise what happened. */
export async function runLearnCommand(text: string): Promise<LearnOutcome | null> {
  const preference = parseLearnCommand(text);
  if (preference === null) return null;
  if (preference === '') return { ok: false, message: 'Add what to learn after /learn, for example: /learn Keep explanations short' };
  try {
    const skill = await window.conductor.workingStyle.learn(preference);
    return { ok: true, message: `Learned “${skill.name}”. Every agent will follow it. Edit or turn it off in Learning.` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Could not save this preference' };
  }
}

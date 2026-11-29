// Which agent CLIs are installed on this machine, told to every task agent.
// A skill such as "ask Codex, Claude and Gemini to grade this" needs the real
// commands: on this setup Gemini is Antigravity's `agy`, and an agent that
// only looks for `gemini` concludes it is missing.

interface RosterEntry { id: string; available: boolean }

/** Command and model family per catalog id (remote and unknown agents are left out). */
const KNOWN: Record<string, { name: string; command: string; models: string }> = {
  codex: { name: 'Codex', command: 'codex', models: 'OpenAI GPT models' },
  'claude-code': { name: 'Claude Code', command: 'claude', models: 'Anthropic Claude models' },
  antigravity: { name: 'Antigravity', command: 'agy', models: 'Google Gemini models; this is the Gemini CLI here, there is no separate `gemini` command' },
  opencode: { name: 'OpenCode', command: 'opencode', models: 'models from several providers' },
  kiro: { name: 'Kiro', command: 'kiro-cli', models: "Kiro's models" },
};

let roster: (() => readonly RosterEntry[]) | undefined;

/** Registered once at startup with the adapter registry's live list. */
export function setAgentRoster(provider: (() => readonly RosterEntry[]) | undefined): void {
  roster = provider;
}

export function describeAgents(entries: readonly RosterEntry[]): string {
  const lines = entries
    .filter((entry) => entry.available && KNOWN[entry.id] !== undefined)
    .map((entry) => { const k = KNOWN[entry.id]!; return `${k.name}: \`${k.command}\` (${k.models})`; });
  return lines.length === 0 ? '' : ` Agent CLIs installed on this machine, for when the user asks you to involve other agents or models: ${lines.join('; ')}.`;
}

/** Appended to task prompts; empty when nothing is registered or the list cannot be read. */
export function agentRosterInstruction(): string {
  try { return roster === undefined ? '' : describeAgents(roster()); } catch { return ''; }
}

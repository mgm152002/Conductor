import { afterEach, describe, expect, it } from 'vitest';
import { agentRosterInstruction, describeAgents, setAgentRoster } from '../../src/main/adapters/agent-roster';

afterEach(() => { setAgentRoster(undefined); });

describe('agent roster', () => {
  it('names each installed agent CLI with its command and model family', () => {
    const text = describeAgents([
      { id: 'codex', available: true }, { id: 'claude-code', available: true },
      { id: 'antigravity', available: true }, { id: 'kiro', available: false }, { id: 'remote:box', available: true },
    ]);
    expect(text).toContain('Codex: `codex`');
    expect(text).toContain('Claude Code: `claude`');
    expect(text).toContain('Antigravity: `agy` (Google Gemini models');
    expect(text).toMatch(/no separate `gemini` command/);
    expect(text).not.toContain('kiro');
    expect(text).not.toContain('remote');
  });

  it('is empty until a roster is registered, then reads it live on each prompt', () => {
    expect(agentRosterInstruction()).toBe('');
    let agents = [{ id: 'opencode', available: true }];
    setAgentRoster(() => agents);
    expect(agentRosterInstruction()).toContain('OpenCode: `opencode`');
    agents = [];
    expect(agentRosterInstruction()).toBe('');
  });

  it('never breaks a prompt when the roster cannot be read', () => {
    setAgentRoster(() => { throw new Error('registry not ready'); });
    expect(agentRosterInstruction()).toBe('');
  });
});

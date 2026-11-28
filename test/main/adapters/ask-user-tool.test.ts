import { afterEach, describe, expect, it } from 'vitest';
import { ApprovalBridge, ASK_USER_TOOL, PERMISSION_TOOL } from '@main/adapters/approval-bridge';
import { QUESTION_MCP_KEY, codexMcpOverrides } from '@main/adapters/objective-cli-adapter';

// Codex's own request_user_input only exists in Plan mode, so Conductor
// serves an ask_user MCP tool from its loopback bridge; the answer comes
// from the thread's question panel.

const bridges: ApprovalBridge[] = [];
afterEach(() => { for (const b of bridges.splice(0)) b.close(); });

async function rpc(url: string, method: string, params: unknown = {}): Promise<{ result?: { tools?: Array<{ name: string }>; content?: Array<{ text: string }> } }> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const text = await res.text();
  const data = text.startsWith('{') ? text : text.split('\n').find((line) => line.startsWith('data: '))!.slice(6);
  return JSON.parse(data) as never;
}

describe('ask_user on the loopback bridge', () => {
  it('lists only the tools a session provides', async () => {
    const bridge = new ApprovalBridge();
    bridges.push(bridge);
    const questions = await bridge.open({ askUser: async () => 'answer' });
    expect((await rpc(`${questions.baseUrl}/mcp`, 'tools/list')).result?.tools?.map((t) => t.name)).toEqual([ASK_USER_TOOL]);
    const approvals = await bridge.open({ permissionPrompt: async () => ({ behavior: 'allow' }) });
    expect((await rpc(`${approvals.baseUrl}/mcp`, 'tools/list')).result?.tools?.map((t) => t.name)).toEqual([PERMISSION_TOOL]);
  });

  it('answers a call with the text the handler returns', async () => {
    const bridge = new ApprovalBridge();
    bridges.push(bridge);
    let received: unknown;
    const session = await bridge.open({ askUser: async (args) => { received = args; return 'The user answered: Blue'; } });
    const args = { questions: [{ question: 'Red or blue?', options: [{ label: 'Red' }, { label: 'Blue' }] }] };
    const reply = await rpc(`${session.baseUrl}/mcp`, 'tools/call', { name: ASK_USER_TOOL, arguments: args });
    expect(received).toEqual(args);
    expect(reply.result?.content?.[0]?.text).toBe('The user answered: Blue');
  });
});

describe('Codex MCP config for the question server', () => {
  it('pre-approves conductor_questions, since it can only ask the user', () => {
    const args = codexMcpOverrides([{ key: QUESTION_MCP_KEY, url: 'http://127.0.0.1:1/s/x/mcp' }, { key: 'media', url: 'http://127.0.0.1:2/mcp' }]);
    expect(args).toContain(`mcp_servers.${QUESTION_MCP_KEY}.default_tools_approval_mode="approve"`);
    expect(args).not.toContain('mcp_servers.media.default_tools_approval_mode="approve"');
  });
});

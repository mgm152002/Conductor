import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { PERMISSION_TOOL, sharedApprovalBridge, type ApprovalBridge } from './approval-bridge';
import { GatedAgentAdapter, objectivePrompt, pinnedEffort, pinnedModel, type GatedAdapterConfig, type GatedLive, type Launch } from './gated-agent-adapter';
import type { CliEnvironment } from './local-cli-adapter';
import { quotaSampleFromClaudeRateLimit } from '../usage/quota';
import { isAccept, isSensitivePath, type GateRequest, type QuestionAsker, type ToolApprover } from './tool-gate';
import { CLAUDE_QUESTION_TOOL, askThroughTool } from './question-tools';
import { agentTasksDetail, agentTasksLabel, normalizeAgentTaskStatus, normalizeAgentTasks, type AgentTaskItem } from '@shared/agent-tasks';
import { SANDBOX_MCP_KEY, SANDBOX_ONLY_NOTICE } from '@shared/sandbox-agents';
import { contextSample } from '@shared/context-usage';
import type { AdapterResult, AdapterSessionHandle } from '@shared/adapter';

// Claude Code in print mode (`claude -p`), asking Conductor before each tool
// call through --permission-prompt-tool
// (https://code.claude.com/docs/en/cli-reference). The prompt tool is an MCP
// tool served by Conductor's loopback approval bridge.
//
// Claude Code only calls the prompt tool for actions its own rules would ask
// about (Bash commands outside its read-only set, file edits, web fetches,
// MCP tools); reads inside the project run without a prompt.
//
//   read_only          → Read, Glob and Grep only (plus WebSearch/WebFetch
//                         with web access, i.e. casual chat); anything else is refused
//   assisted_execution → default permission mode, each prompt goes to the user
//   trusted_automation → default permission mode, prompts accepted by Conductor

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Json : null);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

export const CLAUDE_APPROVAL_SERVER = 'conductor_approvals';
const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
const APPROVAL_TIMEOUT_MS = 3_600_000;
/** How long stdin stays open after a turn for a steer Claude has not replayed yet. */
const STEER_REPLAY_WAIT_MS = 30_000;

interface ClaudeInput { written: number; replayed: number; closed: boolean; timer?: ReturnType<typeof setTimeout> }

/** One user message on Claude Code's `--input-format stream-json` stdin. */
export function claudeUserMessage(text: string): string {
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`;
}

/**
 * Launch Claude with streaming input: the prompt goes in as the first
 * stream-json user message and stdin stays open, so a steer can be written
 * mid-run. `--replay-user-messages` echoes each message once Claude takes
 * it, which tells the adapter when stdin can close.
 */
export function claudeStreamingLaunch(launch: Launch): Launch {
  if (launch.stdin === undefined) return launch;
  return {
    ...launch,
    args: [...launch.args, '--input-format', 'stream-json', '--replay-user-messages'],
    stdin: claudeUserMessage(launch.stdin),
    keepStdinOpen: true,
  };
}

/** Keep Authorization values out of Claude's process arguments. */
function claudeMcpAuth(server: NonNullable<GatedLive['data']['mcpServers']>[number]): { headers?: Record<string, string>; env: Record<string, string> } {
  if (server.headers === undefined) return { env: {} };
  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(server.headers)) {
    if (name.toLowerCase() === 'authorization') {
      const variable = `CONDUCTOR_MCP_AUTH_${server.key.toUpperCase()}`;
      env[variable] = value;
      headers[name] = `\${${variable}}`;
    } else headers[name] = value;
  }
  return { headers, env };
}

/** What the user is asked for one Claude Code tool call. */
export function claudeGateRequest(toolName: string, input: Json): GateRequest {
  const reason = str(input['description']);
  if (READ_TOOLS.has(toolName)) {
    const path = str(input['file_path']) ?? str(input['notebook_path']) ?? str(input['path']);
    const sensitive = path !== undefined && isSensitivePath(path);
    return {
      kind: 'permissions',
      readOnly: !sensitive,
      summary: `Claude Code wants to read files${reason ? ` (${reason})` : ''}`,
      ...(path ? { detail: path } : {}),
      ...(sensitive ? { rememberKey: `read:${path}` } : {}),
    };
  }
  if (toolName === 'Bash') {
    return { kind: 'command', summary: `Claude Code wants to run a command${reason ? ` (${reason})` : ''}`, ...(str(input['command']) ? { detail: str(input['command'])! } : {}) };
  }
  if (FILE_TOOLS.has(toolName)) {
    const path = str(input['file_path']) ?? str(input['notebook_path']);
    return { kind: 'file_change', summary: 'Claude Code wants to change files', ...(path ? { detail: path } : {}) };
  }
  if (toolName === 'WebFetch') return { kind: 'permissions', web: true, summary: 'Claude Code wants to fetch a web page', ...(str(input['url']) ? { detail: str(input['url'])! } : {}), rememberKey: 'tool:WebFetch' };
  if (toolName === 'WebSearch') return { kind: 'permissions', web: true, summary: 'Claude Code wants to search the web', ...(str(input['query']) ? { detail: str(input['query'])! } : {}), rememberKey: 'tool:WebSearch' };
  return { kind: 'permissions', summary: `Claude Code wants to use ${toolName}`, detail: JSON.stringify(input).slice(0, 2000), rememberKey: `tool:${toolName}` };
}

export class ClaudeCodeAdapter extends GatedAgentAdapter {
  constructor(config: GatedAdapterConfig, approver: ToolApprover, env?: CliEnvironment, beforeStart?: (id: string) => void,
    private readonly bridge: ApprovalBridge = sharedApprovalBridge(), private readonly questioner?: QuestionAsker) {
    super(config, approver, env, beforeStart, 'permission-prompt-tool');
  }

  /**
   * Claude's AskUserQuestion reaches the permission prompt like any tool.
   * The question goes to the thread's question panel; the answer comes back
   * as the tool result (a deny carrying the answer, which Claude reads as the
   * tool's output), so print mode never needs a UI of its own.
   */
  private async answerQuestion(live: GatedLive, input: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> {
    const { data } = live;
    const result = await askThroughTool(this.questioner, { taskId: data.taskId, stepId: data.stepId, agent: this.config.name }, input, signal);
    live.events.push('log', { message: result.answered ? 'Claude Code asked a question: answered' : 'Claude Code asked a question: no answer', kind: 'tool', source: 'Claude Code', ...(result.questions[0] !== undefined ? { detail: result.questions.map((q) => q.question).join('\n') } : {}) });
    return { behavior: 'deny', message: result.text };
  }

  protected async prepare(live: GatedLive): Promise<Launch> {
    const launch = claudeStreamingLaunch(await this.prepareTextLaunch(live));
    const sessionId = live.handle?.sessionId;
    if (launch.keepStdinOpen === true && sessionId !== undefined) {
      this.inputs.set(sessionId, { written: 1, replayed: 0, closed: false });
    }
    return launch;
  }

  /** Per-run streaming input state: user messages written vs. replayed back by Claude. */
  private readonly inputs = new Map<string, ClaudeInput>();

  private openInput(live: GatedLive): ClaudeInput | undefined {
    const input = this.inputs.get(live.handle.sessionId);
    const stdin = live.child?.stdin;
    if (input === undefined || input.closed || live.events.done || live.cancelled || stdin === undefined || stdin.destroyed || stdin.writableEnded) return undefined;
    return input;
  }

  canSteerInPlace(handle: AdapterSessionHandle): boolean {
    const live = this.sessions.get(handle.sessionId);
    return live !== undefined && this.openInput(live) !== undefined;
  }

  /** A user message for the running session, written to Claude's stream-json stdin. */
  async steerInPlace(handle: AdapterSessionHandle, text: string): Promise<boolean> {
    const live = this.sessions.get(handle.sessionId);
    const input = live !== undefined ? this.openInput(live) : undefined;
    if (live === undefined || input === undefined || text.trim() === '') return false;
    input.written += 1;
    live.child!.stdin.write(claudeUserMessage(text));
    return true;
  }

  /**
   * Close stdin once Claude has taken every message written to it (each is
   * replayed back), so the process exits after its last turn. A steer that
   * has not been replayed yet keeps stdin open for the turn it starts; a
   * bounded wait covers builds that never replay.
   */
  private settleInput(live: GatedLive): void {
    const input = this.inputs.get(live.handle.sessionId);
    if (input === undefined || input.closed) return;
    const close = (): void => {
      if (input.closed) return;
      input.closed = true;
      if (input.timer !== undefined) clearTimeout(input.timer);
      const stdin = live.child?.stdin;
      if (stdin !== undefined && !stdin.destroyed && !stdin.writableEnded) stdin.end();
    };
    if (input.written <= 1 || input.replayed >= input.written) { close(); return; }
    if (input.timer === undefined) {
      input.timer = setTimeout(close, STEER_REPLAY_WAIT_MS);
      input.timer.unref?.();
    }
  }

  protected override finish(live: GatedLive, result: AdapterResult): void {
    const input = this.inputs.get(live.handle.sessionId);
    if (input?.timer !== undefined) clearTimeout(input.timer);
    this.inputs.delete(live.handle.sessionId);
    super.finish(live, result);
  }

  private async prepareTextLaunch(live: GatedLive): Promise<Launch> {
    const { data } = live;
    const canAsk = this.questioner !== undefined && data.taskId !== undefined
      && (data.sandboxOnly !== true || data.sandboxQuestions === true);
    const model = pinnedModel(data, 'claude-code');
    const effort = pinnedEffort(data, 'claude-code');
    const modelArgs = [...(model !== undefined ? ['--model', model] : []), ...(effort !== undefined ? ['--effort', effort] : [])];
    const stdin = objectivePrompt(data);
    // Auto-approve lets a normally read-only run ask through the bridge, where
    // the gate accepts every request. With the toggle off the gate still
    // declines non-read tools because the run's mode is read_only.
    if (this.config.autoApprove?.() !== true && data.mode !== 'assisted_execution' && data.mode !== 'trusted_automation') {
      // Read-only runs still get the approved MCP servers: their tools are
      // pre-allowed by name pattern (they act inside the user's approved
      // server, not on local files), while built-in write tools stay off.
      // This is what lets a casual chat use e.g. a video-generation server.
      // A run with web access (casual chat) also gets Claude's own web search
      // and fetch, pre-allowed: they read the web, never this Mac.
      const web = data.webAccess === true && data.sandboxOnly !== true;
      const webAllowed = web ? ['WebSearch', 'WebFetch'] : [];
      const mcpServers = data.mcpServers ?? [];
      // A read-only run with a thread to ask in (casual chat, a read-only
      // task) may ask the user questions: AskUserQuestion is added, and a
      // prompt bridge answers it and declines everything else, exactly what
      // dontAsk would have done. Without a thread it stays plain dontAsk.
      if (canAsk) {
        const session = await this.bridge.open({
          permissionPrompt: async (args, signal) => {
            const toolName = str(args['tool_name']) ?? 'a tool';
            if (toolName === CLAUDE_QUESTION_TOOL) return this.answerQuestion(live, obj(args['input']) ?? {}, signal);
            return { behavior: 'deny', message: 'This conversation is read-only in Conductor; that tool is not available.' };
          },
        });
        live.cleanup.push(() => { session.dispose(); });
        const config: Record<string, unknown> = { [CLAUDE_APPROVAL_SERVER]: { type: 'http', url: `${session.baseUrl}/mcp`, timeout: APPROVAL_TIMEOUT_MS } };
        const mcpEnv: Record<string, string> = {};
        for (const server of mcpServers) {
          const auth = claudeMcpAuth(server);
          Object.assign(mcpEnv, auth.env);
          config[server.key] = server.url !== undefined
            ? { type: 'http', url: server.url, timeout: APPROVAL_TIMEOUT_MS, ...(auth.headers !== undefined ? { headers: auth.headers } : {}) }
            : { command: server.command ?? '', args: server.args ?? [], ...(server.env !== undefined ? { env: server.env } : {}) };
        }
        const allowed = [...mcpServers.flatMap((server) => [`mcp__${server.key}__*`, `mcp__${server.key}`]), ...webAllowed];
        const tools = `${web ? 'Read,Glob,Grep,WebSearch,WebFetch' : 'Read,Glob,Grep'},${CLAUDE_QUESTION_TOOL}`;
        return {
          args: ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'default', '--tools', tools,
            '--mcp-config', JSON.stringify({ mcpServers: config }),
            '--permission-prompt-tool', `mcp__${CLAUDE_APPROVAL_SERVER}__${PERMISSION_TOOL}`,
            ...(allowed.length > 0 ? ['--allowedTools', ...allowed] : []), ...modelArgs],
          cwd: data.rootPath, stdin, env: mcpEnv,
        };
      }
      const tools = web ? 'Read,Glob,Grep,WebSearch,WebFetch' : 'Read,Glob,Grep';
      if (mcpServers.length === 0) {
        return { args: ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'dontAsk', '--tools', tools, ...(web ? ['--allowedTools', ...webAllowed] : []), ...modelArgs], cwd: data.rootPath, stdin };
      }
      const config: Record<string, unknown> = {};
      const mcpEnv: Record<string, string> = {};
      for (const server of mcpServers) {
        const auth = claudeMcpAuth(server);
        Object.assign(mcpEnv, auth.env);
        config[server.key] = server.url !== undefined
          ? { type: 'http', url: server.url, timeout: APPROVAL_TIMEOUT_MS, ...(auth.headers !== undefined ? { headers: auth.headers } : {}) }
          : { command: server.command ?? '', args: server.args ?? [], ...(server.env !== undefined ? { env: server.env } : {}) };
      }
      const allowed = [...mcpServers.flatMap((server) => [`mcp__${server.key}__*`, `mcp__${server.key}`]), ...webAllowed];
      return {
        args: ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'dontAsk', '--tools', tools,
          '--mcp-config', JSON.stringify({ mcpServers: config }), '--allowedTools', ...allowed, ...modelArgs],
        cwd: data.rootPath, stdin, env: mcpEnv,
      };
    }
    const session = await this.bridge.open({
      permissionPrompt: async (args, signal) => {
        const toolName = str(args['tool_name']) ?? 'a tool';
        const input = obj(args['input']) ?? {};
        if (toolName === CLAUDE_QUESTION_TOOL) return this.answerQuestion(live, input, signal);
        const request = { ...claudeGateRequest(toolName, input), cwd: data.rootPath };
        const decision = await live.gate.decide(request, signal);
        live.events.push('log', { message: `${request.summary}: ${isAccept(decision) ? 'approved' : 'declined'}`, detail: request.detail });
        if (isAccept(decision)) return { behavior: 'allow', updatedInput: input };
        return { behavior: 'deny', message: decision === 'cancel'
          ? 'The task was cancelled in Conductor.'
          : data.sandboxOnly === true && (request.kind === 'command' || request.kind === 'file_change') ? SANDBOX_ONLY_NOTICE
            : 'The user declined this action in Conductor. Do not retry it; continue another way or explain what you need.' };
      },
    });
    live.cleanup.push(() => { session.dispose(); });
    // HTTP MCP requests time out after 60 s unless the server sets `timeout`
    // (https://code.claude.com/docs/en/env-vars, MCP_TOOL_TIMEOUT); the user
    // may take longer than that to answer.
    // Conductor's approval bridge plus every approved marketplace/manual MCP
    // server, so Claude Code gets the same servers as the other CLIs.
    const approved: Record<string, unknown> = {};
    const mcpEnv: Record<string, string> = {};
    for (const server of data.mcpServers ?? []) {
      const auth = claudeMcpAuth(server);
      Object.assign(mcpEnv, auth.env);
      approved[server.key] = server.url !== undefined
        ? { type: 'http', url: server.url, timeout: APPROVAL_TIMEOUT_MS, ...(auth.headers !== undefined ? { headers: auth.headers } : {}) }
        : { command: server.command ?? '', args: server.args ?? [], ...(server.env !== undefined ? { env: server.env } : {}) };
    }
    const mcpConfig = { mcpServers: { [CLAUDE_APPROVAL_SERVER]: { type: 'http', url: `${session.baseUrl}/mcp`, timeout: APPROVAL_TIMEOUT_MS }, ...approved } };
    // A sandbox agent's built-ins are limited to reading and chat questions.
    // The sandbox gateway already asks before risky calls, so pre-allow its
    // MCP tools to avoid asking twice.
    const sandboxOnly = data.sandboxOnly === true
      ? ['--tools', canAsk ? `Read,Glob,Grep,${CLAUDE_QUESTION_TOOL}` : 'Read,Glob,Grep', '--allowedTools', `mcp__${SANDBOX_MCP_KEY}`, `mcp__${SANDBOX_MCP_KEY}__*`]
      : [];
    return {
      args: ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'default',
        '--mcp-config', JSON.stringify(mcpConfig), '--permission-prompt-tool', `mcp__${CLAUDE_APPROVAL_SERVER}__${PERMISSION_TOOL}`, ...sandboxOnly, ...modelArgs],
      cwd: data.rootPath, stdin, env: mcpEnv,
    };
  }

  /**
   * `stream-json` emits one JSON object per line: assistant thinking/tool-use
   * and tool results as they happen, then the final result envelope. Thinking
   * and tool calls become activity rows; assistant text streams as the reply.
   * Older builds and the read-only JSON mode still produce a single result
   * envelope, which `parseResult` handles.
   */
  protected attach(live: GatedLive, child: ChildProcessWithoutNullStreams): void {
    const lines: string[] = [];
    let envelope: Json | null = null;
    const backgroundTasks = new Map<string, string>();
    let assistantText = '';
    let contextUsed: number | undefined;
    // Arguments per tool_use id, so the matching tool_result can show what
    // ran above what it produced.
    const toolArgs = new Map<string, string>();
    const taskToolIds = new Set<string>();
    let agentTasks: AgentTaskItem[] = [];
    let nextTaskNum = 1;
    const emitTasks = (): void => {
      if (agentTasks.length === 0) return;
      const snapshot = agentTasks.map((t) => ({ ...t }));
      const allDone = snapshot.every((t) => t.status === 'completed' || t.status === 'skipped');
      live.events.push('log', {
        message: agentTasksLabel(snapshot),
        detail: agentTasksDetail(snapshot),
        kind: 'plan',
        key: 'claude:tasks',
        tasks: snapshot,
        status: allDone ? 'completed' : 'running',
        source: 'Claude Code',
      });
    };
    // Token-by-token streaming from `--include-partial-messages` (`stream_event`
    // envelopes): accumulate the active text/thinking block and emit throttled
    // snapshots every ~50ms (leading + trailing) so the UI streams smoothly
    // instead of waiting for an entire assistant turn to complete.
    const STREAM_INTERVAL_MS = 50;
    let partialReply = '';
    let partialReplyPushed = 0;
    let partialReplySeq = 0;
    let lastReplyPush = 0;
    let replyTimer: ReturnType<typeof setTimeout> | undefined;
    let partialThought = '';
    let partialThoughtPushed = 0;
    let partialThoughtSeq = 0;
    let lastThoughtPush = 0;
    let thoughtTimer: ReturnType<typeof setTimeout> | undefined;
    let activeThoughtKey: string | undefined;

    const pushPartialReply = (force = false): void => {
      if (replyTimer !== undefined) { clearTimeout(replyTimer); replyTimer = undefined; }
      if (partialReply.trim() === '' || (!force && partialReply.length === partialReplyPushed)) return;
      const now = Date.now();
      const wait = STREAM_INTERVAL_MS - (now - lastReplyPush);
      if (!force && wait > 0) {
        replyTimer = setTimeout(() => { pushPartialReply(true); }, wait);
        return;
      }
      partialReplyPushed = partialReply.length;
      lastReplyPush = now;
      live.events.push('log', {
        message: partialReply,
        kind: 'reply',
        key: `claude:reply:${partialReplySeq}`,
        status: force ? 'neutral' : 'running',
        source: 'Claude Code',
      });
    };
    const pushPartialThought = (force = false): void => {
      if (thoughtTimer !== undefined) { clearTimeout(thoughtTimer); thoughtTimer = undefined; }
      if (partialThought.trim() === '' || (!force && partialThought.length === partialThoughtPushed)) return;
      const now = Date.now();
      const wait = STREAM_INTERVAL_MS - (now - lastThoughtPush);
      if (!force && wait > 0) {
        thoughtTimer = setTimeout(() => { pushPartialThought(true); }, wait);
        return;
      }
      partialThoughtPushed = partialThought.length;
      lastThoughtPush = now;
      activeThoughtKey = `claude:thought:${partialThoughtSeq}`;
      live.events.push('log', {
        message: partialThought.trim(),
        kind: 'reasoning',
        key: activeThoughtKey,
        status: force ? 'neutral' : 'running',
        source: 'Claude Code',
      });
    };
    const clearTimers = (): void => {
      if (replyTimer !== undefined) { clearTimeout(replyTimer); replyTimer = undefined; }
      if (thoughtTimer !== undefined) { clearTimeout(thoughtTimer); thoughtTimer = undefined; }
    };

    createInterface({ input: child.stdout }).on('line', (line) => {
      lines.push(line);
      let event: Json | null = null;
      try { event = obj(JSON.parse(line)); } catch { return; }
      if (event === null) return;
      if (event['type'] === 'stream_event') {
        const inner = obj(event['event']);
        const innerType = str(inner?.['type']);
        if (innerType === 'content_block_start') {
          const blockType = str(obj(inner?.['content_block'])?.['type']);
          if (blockType === 'text') {
            if (replyTimer !== undefined) { clearTimeout(replyTimer); replyTimer = undefined; }
            partialReply = '';
            partialReplyPushed = 0;
            partialReplySeq += 1;
          } else if (blockType === 'thinking') {
            if (thoughtTimer !== undefined) { clearTimeout(thoughtTimer); thoughtTimer = undefined; }
            partialThought = '';
            partialThoughtPushed = 0;
            partialThoughtSeq += 1;
            activeThoughtKey = undefined;
          }
        } else if (innerType === 'content_block_delta') {
          const delta = obj(inner?.['delta']);
          const deltaType = str(delta?.['type']);
          if (deltaType === 'text_delta' && typeof delta?.['text'] === 'string') {
            partialReply += delta['text'];
            pushPartialReply();
          } else if (deltaType === 'thinking_delta' && typeof delta?.['thinking'] === 'string') {
            partialThought += delta['thinking'];
            pushPartialThought();
          }
        } else if (innerType === 'content_block_stop') {
          if (partialReply !== '') pushPartialReply(true);
          if (partialThought !== '') pushPartialThought(true);
        }
        return;
      }
      if (event['type'] === 'assistant') {
        // Per-request usage: how full the context window is right now.
        // Ignore subagent messages (parent_tool_use_id != null) so a subagent's
        // smaller fresh context does not overwrite the main thread's occupancy.
        const isSubagent = event['parent_tool_use_id'] !== undefined && event['parent_tool_use_id'] !== null;
        if (!isSubagent) {
          const used = claudeContextUsed(obj(event['message']));
          if (used !== undefined && used !== contextUsed) {
            contextUsed = used;
            const context = contextSample(used);
            if (context !== undefined) live.events.push('log', { context, source: 'Claude Code' });
          }
        }
        const content = Array.isArray(obj(event['message'])?.['content']) ? obj(event['message'])!['content'] as unknown[] : [];
        for (const raw of content) {
          const block = obj(raw);
          if (block === null) continue;
          const type = str(block['type']);
          if (type === 'text') {
            const text = str(block['text']);
            if (text !== undefined) {
              if (replyTimer !== undefined) { clearTimeout(replyTimer); replyTimer = undefined; }
              partialReply = '';
              partialReplyPushed = 0;
              assistantText += text;
              live.events.push('stdout', text.replace(/\n+$/, ''));
            }
          } else if (type === 'thinking') {
            const text = str(block['thinking']) ?? str(block['text']);
            if (text !== undefined && text.trim() !== '') {
              if (thoughtTimer !== undefined) { clearTimeout(thoughtTimer); thoughtTimer = undefined; }
              const key = activeThoughtKey;
              activeThoughtKey = undefined;
              partialThought = '';
              partialThoughtPushed = 0;
              live.events.push('log', { message: text.trim(), kind: 'reasoning', ...(key !== undefined ? { key, status: 'neutral' } : {}), source: 'Claude Code' });
            }
          } else if (type === 'tool_use') {
            const tool = str(block['name']) ?? 'tool';
            const id = str(block['id']);
            const input = obj(block['input']) ?? {};
            if (tool === 'TodoWrite') {
              if (id !== undefined) taskToolIds.add(id);
              const normalized = normalizeAgentTasks(input['todos']);
              if (normalized.length > 0) {
                agentTasks = normalized;
                emitTasks();
              }
              continue;
            }
            if (tool === 'TaskCreate') {
              if (id !== undefined) taskToolIds.add(id);
              const title = str(input['subject']) ?? str(input['description']);
              if (title !== undefined) {
                const taskId = String(nextTaskNum++);
                agentTasks.push({ id: taskId, title, status: 'pending' });
                emitTasks();
              }
              continue;
            }
            if (tool === 'TaskUpdate') {
              if (id !== undefined) taskToolIds.add(id);
              const targetId = str(input['taskId']) ?? (typeof input['taskId'] === 'number' ? String(input['taskId']) : undefined);
              const rawStatus = str(input['status']);
              if (targetId !== undefined) {
                const idx = agentTasks.findIndex((t) => t.id === targetId);
                if (idx >= 0) {
                  if (rawStatus?.toLowerCase() === 'deleted') {
                    agentTasks.splice(idx, 1);
                  } else {
                    const current = agentTasks[idx]!;
                    const nextTitle = str(input['subject']) ?? current.title;
                    const nextStatus = rawStatus !== undefined ? normalizeAgentTaskStatus(rawStatus) : current.status;
                    agentTasks[idx] = { ...current, title: nextTitle, status: nextStatus };
                  }
                  emitTasks();
                }
              }
              continue;
            }
            const detail = claudeToolDetail(tool, input);
            if (id !== undefined && detail !== undefined) toolArgs.set(id, detail);
            live.events.push('log', {
              message: claudeToolLabel(tool, input),
              kind: claudeToolKind(tool),
              ...(detail !== undefined ? { detail } : {}),
              ...(id !== undefined ? { key: id } : {}),
              status: 'running',
              source: 'Claude Code',
            });
          }
        }
        return;
      }
      if (event['type'] === 'user') {
        const content = Array.isArray(obj(event['message'])?.['content']) ? obj(event['message'])!['content'] as unknown[] : [];
        // A replayed stdin message (no tool results): Claude has taken it.
        if (!content.some((raw) => obj(raw)?.['type'] === 'tool_result')) {
          const input = this.inputs.get(live.handle.sessionId);
          if (input !== undefined) input.replayed += 1;
          return;
        }
        for (const raw of content) {
          const block = obj(raw);
          const id = str(block?.['tool_use_id']);
          if (block?.['type'] !== 'tool_result' || id === undefined) continue;
          if (taskToolIds.delete(id)) continue;
          const output = claudeToolOutput(block);
          const args = toolArgs.get(id);
          const detail = [args, output].filter((part): part is string => part !== undefined && part !== '').join('\n\n');
          live.events.push('log', {
            key: id,
            ...(detail !== '' ? { detail } : {}),
            ...this.config.screenshots?.capture(block['content']),
            status: block['is_error'] === true ? 'failed' : 'completed',
            source: 'Claude Code',
          });
        }
        return;
      }
      if (event['type'] === 'rate_limit_event') {
        const quota = quotaSampleFromClaudeRateLimit(event, { source: 'claude-code' });
        if (quota !== undefined) live.events.push('log', { quota });
        return;
      }
      // Background tasks: Claude Code keeps itself running until they finish
      // and then takes another turn, so only show them in the thread.
      if (event['type'] === 'system' && (event['subtype'] === 'task_started' || event['subtype'] === 'task_updated')) {
        const taskId = str(event['task_id']);
        const status = str(obj(event['patch'])?.['status']);
        if (taskId !== undefined && event['subtype'] === 'task_started' && event['is_backgrounded'] === true) {
          backgroundTasks.set(taskId, str(event['description']) ?? 'Background command');
          live.events.push('log', { message: `Background job: ${backgroundTasks.get(taskId)!}`, kind: 'tool', key: `background:${taskId}`, status: 'running', source: 'Claude Code' });
        } else if (taskId !== undefined && backgroundTasks.has(taskId) && status !== undefined && status !== 'running') {
          live.events.push('log', { message: `Background job: ${backgroundTasks.get(taskId)!}`, kind: 'tool', key: `background:${taskId}`, status: status === 'completed' ? 'completed' : 'failed', source: 'Claude Code' });
          backgroundTasks.delete(taskId);
        }
        return;
      }
      if (event['type'] === 'result') { envelope = event; this.settleInput(live); }
    });
    child.once('close', () => {
      clearTimers();
      const final = envelope ?? parseResult(lines.join('\n'));
      if (final === null) {
        for (const line of lines) if (!line.trim().startsWith('{')) live.events.push('stdout', line);
        return; // the exit code decides
      }
      const usage = claudeUsage(final, pinnedModel(live.data, 'claude-code'));
      if (usage !== undefined) live.events.push('log', { usage });
      // The result names the model's window size; pair it with the last
      // per-request usage (the envelope's own usage is a sum over requests).
      const context = contextUsed !== undefined ? contextSample(contextUsed, claudeContextWindow(final)) : undefined;
      if (context?.windowTokens !== undefined) live.events.push('log', { context, source: 'Claude Code' });
      const text = str(final['result']) ?? '';
      if (final['is_error'] === true) {
        this.finish(live, live.cancelled ? { status: 'cancelled' } : { status: 'failed', error: text || 'Claude Code reported an error' });
        return;
      }
      // Streamed assistant text is already in the timeline; the result envelope
      // repeats it, so only use it when no text block arrived.
      const reply = assistantText.trim() !== '' ? '' : text;
      if (reply.trim() !== '') live.events.push('stdout', reply);
      this.finish(live, live.cancelled ? { status: 'cancelled' } : { status: 'succeeded', exitCode: 0 });
    });
  }
}

function parseResult(output: string): Json | null {
  const trimmed = output.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = obj(JSON.parse(trimmed));
    return parsed?.['type'] === 'result' ? parsed : null;
  } catch {
    return null;
  }
}

/** The timeline icon family for a Claude Code tool. */
export function claudeToolKind(tool: string): string {
  if (tool === 'TodoWrite' || tool === 'TaskCreate' || tool === 'TaskUpdate') return 'plan';
  if (tool === 'Bash' || tool === 'BashOutput') return 'execute';
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') return 'edit';
  if (tool === 'Glob' || tool === 'Grep' || tool === 'LS') return 'search';
  if (tool === 'Read' || tool === 'NotebookRead') return 'read';
  if (tool === 'WebFetch' || tool === 'WebSearch') return 'fetch';
  return 'tool';
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part !== '');
  return parts[parts.length - 1] ?? path;
}

function shorten(text: string, limit = 90): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

/**
 * What the tool actually did, as the activity row's label — e.g. "Read
 * a.ts", "Run npm test", "Search needle" — not just the bare tool name.
 */
export function claudeToolLabel(tool: string, input: Json): string {
  const path = str(input['file_path']) ?? str(input['notebook_path']) ?? str(input['path']);
  const target = path !== undefined ? baseName(path) : undefined;
  switch (tool) {
    case 'Bash': case 'BashOutput': {
      const command = str(input['command']);
      return command !== undefined ? `Run ${shorten(command)}` : 'Run command';
    }
    case 'Read': case 'NotebookRead': return target !== undefined ? `Read ${target}` : 'Read file';
    case 'Edit': return target !== undefined ? `Edit ${target}` : 'Edit file';
    case 'Write': return target !== undefined ? `Write ${target}` : 'Write file';
    case 'MultiEdit': case 'NotebookEdit': return target !== undefined ? `Edit ${target}` : 'Edit file';
    case 'Glob': return `Search ${shorten(str(input['pattern']) ?? 'files', 60)}`;
    case 'Grep': return `Search ${shorten(str(input['pattern']) ?? 'files', 60)}`;
    case 'LS': return target !== undefined ? `List ${target}` : 'List files';
    case 'WebFetch': return `Fetch ${shorten(str(input['url']) ?? 'page', 60)}`;
    case 'WebSearch': return `Search ${shorten(str(input['query']) ?? 'the web', 60)}`;
    case 'Task': return `Delegate ${shorten(str(input['description']) ?? 'subtask', 60)}`;
    default: {
      const description = str(input['description']);
      if (target !== undefined) return `${tool} ${target}`;
      return description !== undefined ? `${tool}: ${shorten(description, 60)}` : tool;
    }
  }
}

/**
 * A tool_result's output: its text blocks (or plain string content), capped.
 * Non-text blocks are summarized by type, never dumped as data.
 */
export function claudeToolOutput(block: Json): string | undefined {
  const parts: string[] = [];
  const content = block['content'];
  if (typeof content === 'string' && content.trim() !== '') parts.push(content.trim());
  if (Array.isArray(content)) {
    for (const raw of content) {
      const item = obj(raw);
      if (item === null) continue;
      if (item['type'] === 'text' && typeof item['text'] === 'string' && item['text'].trim() !== '') parts.push(item['text'].trim());
      else if (typeof item['type'] === 'string') parts.push(`[${item['type']} output]`);
    }
  }
  const joined = parts.join('\n').trim();
  if (joined === '') return undefined;
  return joined.length > 4_000 ? `${joined.slice(0, 4_000)}\n… (output truncated)` : joined;
}

/** A short command/path/query summary for one Claude Code tool call. */
export function claudeToolDetail(tool: string, input: Json): string | undefined {
  if (tool === 'Bash' || tool === 'BashOutput') return str(input['command']);
  if (tool === 'Glob') return str(input['pattern']) ?? str(input['path']);
  if (tool === 'Grep') return [str(input['pattern']), str(input['path'])].filter(Boolean).join(' · ') || undefined;
  if (tool === 'WebFetch') return str(input['url']);
  if (tool === 'WebSearch') return str(input['query']);
  const path = str(input['file_path']) ?? str(input['notebook_path']) ?? str(input['path']);
  if (path !== undefined) return path;
  const description = str(input['description']);
  if (description !== undefined) return description;
  return Object.keys(input).length > 0 ? JSON.stringify(input).slice(0, 2000) : undefined;
}

/**
 * Tokens in context after one Claude API request: its input (including cache
 * reads and writes) plus the output it added.
 */
export function claudeContextUsed(message: Json | null): number | undefined {
  const usage = obj(message?.['usage']);
  if (usage === null) return undefined;
  const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const total = n(usage['input_tokens']) + n(usage['cache_creation_input_tokens']) + n(usage['cache_read_input_tokens']) + n(usage['output_tokens']);
  return total > 0 ? total : undefined;
}

/** The context window of the model that did most of the work, from `result.modelUsage`. */
export function claudeContextWindow(envelope: Json): number | undefined {
  let best: { weight: number; window: number } | undefined;
  for (const value of Object.values(obj(envelope['modelUsage']) ?? {})) {
    const m = obj(value) ?? {};
    const window = m['contextWindow'];
    if (typeof window !== 'number' || !(window > 0)) continue;
    const n = (v: unknown): number => (typeof v === 'number' ? v : 0);
    const weight = n(m['inputTokens']) + n(m['outputTokens']) + n(m['cacheReadInputTokens']) + n(m['cacheCreationInputTokens']);
    if (best === undefined || weight > best.weight) best = { weight, window };
  }
  return best?.window;
}

/** Token usage from a Claude Code result envelope. Input counts include cache reads and writes. */
export function claudeUsage(envelope: Json, pinned?: string): Record<string, unknown> | undefined {
  const usage = obj(envelope['usage']);
  if (usage === null) return undefined;
  const n = (v: unknown): number => (typeof v === 'number' ? v : 0);
  const cacheRead = n(usage['cache_read_input_tokens']);
  const cacheWrite = n(usage['cache_creation_input_tokens']);
  const input = n(usage['input_tokens']) + cacheWrite + cacheRead;
  const output = n(usage['output_tokens']);
  // The model that did most of the work (a run can also call a small helper
  // model); its price is what the whole run is estimated at.
  const byModel = Object.entries(obj(envelope['modelUsage']) ?? {}).map(([name, value]) => {
    const m = obj(value) ?? {};
    return { name, weight: n(m['inputTokens']) + n(m['outputTokens']) + n(m['cacheReadInputTokens']) + n(m['cacheCreationInputTokens']) };
  }).sort((a, b) => b.weight - a.weight);
  const model = byModel[0]?.name ?? pinned;
  // `total_cost_usd` is deliberately not forwarded: cost is estimated from
  // these tokens at public prices, never taken from the harness report.
  return {
    inputTokens: input, cachedInputTokens: cacheRead, cacheWriteTokens: cacheWrite, outputTokens: output,
    reasoningTokens: n(obj(usage['output_tokens_details'])?.['thinking_tokens']), totalTokens: input + output,
    ...(model ? { model } : {}),
  };
}

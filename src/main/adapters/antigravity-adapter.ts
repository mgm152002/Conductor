import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { BACKGROUND_ROUNDS, jobsFinishedPrompt, pendingJobs, waitForBackground } from './background-jobs';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { sharedApprovalBridge, type ApprovalBridge } from './approval-bridge';
import { GatedAgentAdapter, pinnedModel, promptParts, type GatedAdapterConfig, type GatedLive, type Launch } from './gated-agent-adapter';
import type { CliEnvironment } from './local-cli-adapter';
import { argvPrompt } from './objective-cli-adapter';
import { isAccept, type GateRequest, type QuestionAsker, type ToolApprover } from './tool-gate';
import { AGY_QUESTION_TOOL, askThroughTool } from './question-tools';
import { agentTasksDetail, agentTasksLabel, normalizeAgentTasks } from '@shared/agent-tasks';
import { contextSample, knownContextWindow, type ContextSample } from '@shared/context-usage';

// Antigravity CLI (`agy -p`) asking Conductor before each tool call.
//
// Print mode cannot prompt, and a PreToolUse hook's "allow" does not grant a
// permission there, so the run uses --dangerously-skip-permissions (terminal
// commands stay inside Antigravity's --sandbox) and a PreToolUse hook on every
// tool becomes the gate: the hook asks Conductor and answers allow or deny.
// Verified against agy 1.4.7: a hook in an --add-dir folder's
// .agents/hooks.json runs for every tool; "deny" blocks the call and the
// agent continues; the hook may wait (timeout set to an hour) for the user.
//
// The hook script lives outside every directory the agent can write to, and
// fails closed (deny) if Conductor cannot be reached.
//
//   read_only          → reads and searches only; everything else denied
//   assisted_execution → reads and searches run; other tools ask the user
//   trusted_automation → no hook; Antigravity auto-approves (as before)

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Json : null);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Tools that only read or report state; they run without asking (inside the workspace). */
export const AGY_READ_TOOLS: ReadonlySet<string> = new Set([
  'view_file', 'read_file', 'list_dir', 'grep_search', 'find_by_name', 'command_status', 'wait', 'wait_5_seconds', 'finish',
  'ask_question', 'list_permissions', 'list_resources', 'read_resource', 'manage_task', 'list_browser_pages',
  'view_file_outline', 'view_code_item', 'codebase_search', 'update_steps',
]);
// write_file and edit_file are the names agy 1.4.7 reports at run time.
const FILE_TOOLS = new Set(['write_to_file', 'write_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content', 'sed_file', 'notebook_edit']);
const COMMAND_TOOLS = new Set(['run_command', 'send_command_input', 'notebook_execution', 'execute_browser_javascript']);
/** Antigravity's own web search and page reading: allowed when the run has web access (casual chat). */
const WEB_TOOLS = new Set(['search_web', 'read_url_content']);
const PATH_KEY = /path|file|dir|uri/i;
const HOOK_TIMEOUT_S = 3600;

/** The timeline icon family for an Antigravity tool. */
export function agyToolKind(name: string): string {
  if (name === 'update_steps') return 'plan';
  if (COMMAND_TOOLS.has(name)) return 'execute';
  if (FILE_TOOLS.has(name)) return 'edit';
  if (/grep|search|find|list/i.test(name)) return 'search';
  if (/view|read|outline/i.test(name)) return 'read';
  return 'tool';
}

function shorten(text: string, limit = 90): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

const AGY_VERBS: [RegExp, string][] = [
  [/run|command|execute/, 'Run'],
  [/view|read|outline|code_item/, 'View'],
  [/grep|search|find/, 'Search'],
  [/list/, 'List'],
  [/write|create/, 'Write'],
  [/edit|replace|sed/, 'Edit'],
  [/delete|remove/, 'Delete'],
];

function extractArgs(info: Json): Json {
  const direct = obj(info['args']) ?? obj(info['tool_args']) ?? obj(info['input']) ?? obj(info['arguments']);
  if (direct !== null) return direct;
  if (typeof info['arguments'] === 'string') {
    try {
      const parsed = obj(JSON.parse(info['arguments']));
      if (parsed !== null) return parsed;
    } catch { /* ignore */ }
  }
  return info;
}

/**
 * What the tool actually did, as the activity row's label — e.g. "View
 * a.ts", "Run npm test" — not the raw snake_case tool name.
 */
export function agyToolLabel(name: string, info: Json): string {
  const args = extractArgs(info);
  if (name === 'update_steps') {
    const tasks = normalizeAgentTasks(args['steps']);
    return tasks.length > 0 ? agentTasksLabel(tasks) : 'Update tasks';
  }
  const command = str(args['CommandLine']) ?? str(args['command']) ?? str(args['command_line']) ?? str(args['cmd']);
  const summary = str(args['toolSummary']) ?? str(args['tool_summary']) ?? str(info['summary']) ?? str(info['description']);
  const query = str(args['Query']) ?? str(args['pattern']) ?? str(args['SearchTerm']);
  const path = str(args['AbsolutePath']) ?? str(args['TargetFile']) ?? str(args['Path']) ?? str(args['DirectoryPath']);
  const target = path !== undefined ? basename(path) : undefined;
  const verb = AGY_VERBS.find(([pattern]) => pattern.test(name))?.[1];
  if (verb === 'Run' && command !== undefined) return `Run ${shorten(command)}`;
  if (verb === 'Run' && summary !== undefined) return `Run ${shorten(summary)}`;
  if (verb === 'Search' && query !== undefined) return `Search ${shorten(query, 60)}`;
  if (verb !== undefined && target !== undefined) return `${verb} ${target}`;
  if (verb !== undefined && command !== undefined) return `${verb} ${shorten(command)}`;
  const humanized = name.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  return target !== undefined ? `${humanized} ${target}` : humanized;
}

/**
 * A finished step's output, from whichever field the step info carries it
 * in, capped. Non-text payloads are JSON-summarized, never dumped raw.
 */
export function agyToolOutput(info: Json): string | undefined {
  const args = obj(info['args']) ?? obj(info['tool_args']) ?? obj(info['input']) ?? info;
  for (const source of [info, args]) {
    for (const key of ['response', 'output', 'result', 'stdout', 'observation', 'content']) {
      const value = source[key];
      if (typeof value === 'string' && value.trim() !== '') {
        const clean = value.trim();
        return clean.length > 4_000 ? `${clean.slice(0, 4_000)}\n… (output truncated)` : clean;
      }
      if (value !== null && typeof value === 'object') {
        const inner = obj(value);
        const text = str(inner?.['text']) ?? str(inner?.['response']) ?? str(inner?.['output']);
        if (text !== undefined && text.trim() !== '') return text.trim();
      }
    }
  }
  return undefined;
}

/** A concise command/path summary for an Antigravity tool step. */
export function agyToolDetail(info: Json): string | undefined {
  const args = extractArgs(info);
  const command = str(args['CommandLine']) ?? str(args['command']) ?? str(args['command_line']) ?? str(args['cmd']);
  if (command !== undefined) return command;
  for (const key of ['AbsolutePath', 'TargetFile', 'Path', 'DirectoryPath', 'pattern', 'Query']) {
    const value = str(args[key]);
    if (value !== undefined) return value;
  }
  const summary = str(args['toolSummary']) ?? str(args['tool_summary']);
  if (summary !== undefined) return summary;
  // A completion update may carry only the error; the caller renders that.
  if (args['error'] !== undefined) return undefined;
  return Object.keys(args).length > 0 ? JSON.stringify(args).slice(0, 2000) : undefined;
}

function pathArgs(args: Json): string[] {
  return Object.entries(args)
    .filter(([key, value]) => PATH_KEY.test(key) && typeof value === 'string' && /^(\/|~|file:\/\/)/.test(value))
    .map(([, value]) => (value as string).replace(/^file:\/\//, ''));
}

/** Real path (symlinks such as /var → /private/var resolved), even for a file that does not exist yet. */
function canonical(path: string): string {
  try { return realpathSync(path); } catch { /* missing */ }
  try { return join(realpathSync(dirname(path)), basename(path)); } catch { return resolve(path); }
}

function inside(root: string, path: string): boolean {
  if (path.startsWith('~')) return false;
  const within = (r: string, p: string): boolean => {
    const rel = relative(r, p);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  };
  return within(resolve(root), resolve(path)) || within(canonical(root), canonical(path));
}

export type AgyGate = { allow: true } | { allow: false; request: GateRequest } | { allow: 'never' };

/** Read-only commands that run without asking, like Codex's and Claude Code's safe sets. */
const SAFE_COMMANDS = new Set(['ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'tree', 'stat', 'file', 'du', 'which', 'echo']);
const SAFE_GIT = new Set(['status', 'diff', 'log', 'show', 'branch', 'rev-parse', 'ls-files', 'blame']);

/**
 * A single simple read-only command whose paths stay in the workspace: no
 * shell operators, redirects, substitutions, or options that execute or delete.
 */
export function isSafeReadCommand(command: string, rootPath: string): boolean {
  if (/[;&|<>`$\n\\(){}]/.test(command) || command.length > 500) return false;
  const words = command.trim().split(/\s+/).map((w) => w.replace(/^(['"])(.*)\1$/, '$2'));
  const [program, sub] = words;
  if (program === undefined) return false;
  if (program === 'git' ? !SAFE_GIT.has(sub ?? '') : !SAFE_COMMANDS.has(program)) return false;
  if (program === 'find' && words.some((w) => /^-(exec|execdir|ok|okdir|delete|fprint|fprintf|fls)$/.test(w))) return false;
  if (program === 'git' && words.some((w) => /^--(output|ext-diff)/.test(w))) return false;
  return words.slice(1).every((w) => !w.split('/').includes('..') && !/(^|\/)\.env/.test(w) && (!/^[/~]/.test(w) || inside(rootPath, w)));
}

/** How one Antigravity tool call is handled. */
export function classifyAgyTool(name: string, args: Json, rootPath: string, readOnly: boolean): AgyGate {
  const paths = pathArgs(args);
  const purpose = str(args['toolSummary']);
  if (AGY_READ_TOOLS.has(name)) {
    const outside = paths.filter((p) => !inside(rootPath, p));
    if (outside.length === 0) return { allow: true };
    return { allow: false, request: { kind: 'permissions', summary: 'Antigravity wants to read outside the workspace', detail: outside.join('\n'), rememberKey: `read:${outside.join('|')}` } };
  }
  if (name === 'run_command' && str(args['CommandLine']) !== undefined && isSafeReadCommand(str(args['CommandLine'])!, rootPath)) return { allow: true };
  // A web lookup goes to the gate even in a read-only run: it accepts it when
  // the run has web access and declines it otherwise.
  if (WEB_TOOLS.has(name)) {
    const detail = str(args['query']) ?? str(args['Query']) ?? str(args['Url']) ?? str(args['url']);
    return { allow: false, request: { kind: 'permissions', web: true, summary: `Antigravity wants to ${name === 'search_web' ? 'search the web' : 'read a web page'}${purpose ? ` (${purpose})` : ''}`, ...(detail !== undefined ? { detail } : {}), rememberKey: `tool:${name}` } };
  }
  if (readOnly) return { allow: 'never' };
  if (COMMAND_TOOLS.has(name)) {
    const command = str(args['CommandLine']) ?? str(args['Input']) ?? JSON.stringify(args).slice(0, 2000);
    return { allow: false, request: { kind: 'command', summary: `Antigravity wants to run a command${purpose ? ` (${purpose})` : ''}`, detail: command } };
  }
  if (FILE_TOOLS.has(name)) {
    return { allow: false, request: { kind: 'file_change', summary: `Antigravity wants to change files${purpose ? ` (${purpose})` : ''}`, ...(paths.length > 0 ? { detail: paths.join('\n') } : {}) } };
  }
  const detail = JSON.stringify(Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'toolSummary'))).slice(0, 2000);
  return { allow: false, request: { kind: 'permissions', summary: `Antigravity wants to use ${name}${purpose ? ` (${purpose})` : ''}`, detail, rememberKey: `tool:${name}` } };
}

/** POSIX shell single-quoted literal. */
const shq = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

export class AntigravityAdapter extends GatedAgentAdapter {
  /** Model named in hook payloads, per session (agy only reports it there). */
  private readonly models = new Map<string, string>();
  /** Per run: the conversation to resume, and follow-up turns used for background jobs. */
  private readonly conversations = new Map<string, string>();
  private readonly backgroundRounds = new Map<string, number>();
  /** Tool arguments observed in PreToolUse hooks, to enrich stream-json step_update rows that omit args. */
  private readonly hookArgs = new Map<string, { byStep: Map<string, Json>; byName: Map<string, Json[]> }>();
  /** Sessions currently showing a "waiting for N background task(s)" activity row from stderr. */
  private readonly bgWaitActive = new Set<string>();

  protected override handleStderr(live: GatedLive, line: string): boolean {
    const bgMatch = /^root agent idle;\s*waiting for (\d+) background task\(s\) to finish\b/i.exec(line.trim());
    if (bgMatch === null) return false;
    const count = Number.parseInt(bgMatch[1]!, 10);
    this.bgWaitActive.add(live.handle.sessionId);
    live.events.push('log', {
      message: `Waiting for ${count} background task${count === 1 ? '' : 's'} to finish`,
      kind: 'tool',
      key: 'agy:bg-wait',
      status: 'running',
      source: 'Antigravity',
    });
    return true;
  }

  private settleBgWait(live: GatedLive): void {
    if (!this.bgWaitActive.delete(live.handle.sessionId)) return;
    live.events.push('log', {
      message: 'Background task finished',
      kind: 'tool',
      key: 'agy:bg-wait',
      status: 'completed',
      source: 'Antigravity',
    });
  }

  private recordHookArgs(sessionId: string, payload: Json, name: string, args: Json): void {
    if (Object.keys(args).length === 0) return;
    let bucket = this.hookArgs.get(sessionId);
    if (bucket === undefined) {
      bucket = { byStep: new Map(), byName: new Map() };
      this.hookArgs.set(sessionId, bucket);
    }
    const cid = str(payload['conversationId']) ?? str(payload['conversation_id']);
    const idx = typeof payload['stepIdx'] === 'number' ? payload['stepIdx'] : typeof payload['step_index'] === 'number' ? payload['step_index'] : undefined;
    if (cid !== undefined && idx !== undefined) bucket.byStep.set(`${cid}:${idx}`, args);
    const queue = bucket.byName.get(name) ?? [];
    queue.push(args);
    bucket.byName.set(name, queue);
  }

  private consumeHookArgs(sessionId: string, stepKey: string, name: string): Json | undefined {
    const bucket = this.hookArgs.get(sessionId);
    if (bucket === undefined) return undefined;
    const byStep = bucket.byStep.get(stepKey);
    if (byStep !== undefined) {
      bucket.byStep.delete(stepKey);
      const queue = bucket.byName.get(name);
      if (queue !== undefined) {
        const pos = queue.indexOf(byStep);
        if (pos >= 0) queue.splice(pos, 1);
      }
      return byStep;
    }
    return bucket.byName.get(name)?.shift();
  }

  constructor(config: GatedAdapterConfig, approver: ToolApprover, env?: CliEnvironment, beforeStart?: (id: string) => void,
    private readonly bridge: ApprovalBridge = sharedApprovalBridge(), private readonly questioner?: QuestionAsker) {
    super(config, approver, env, beforeStart, 'pre-tool-hook');
  }

  protected async prepare(live: GatedLive): Promise<Launch> {
    const { data } = live;
    const autoApprove = this.config.autoApprove?.() === true;
    const readOnly = !autoApprove && data.mode !== 'assisted_execution' && data.mode !== 'trusted_automation';
    const model = pinnedModel(data, 'antigravity');
    const { header, body } = promptParts(data);
    // Effort is part of the model id (e.g. "gemini-3.8-flash-high"); a separate
    // --effort flag conflicts with --model, so it is never passed.
    // Prompts include Conductor guidance and reference data. A mention of
    // /learn in that text must not invoke Antigravity's own command.
    const sandboxArgs = data.mode === 'trusted_automation' && data.sandboxOnly !== true ? [] : ['--sandbox'];
    const args = [...(model !== undefined ? ['--model', model] : []), ...sandboxArgs, '--dangerously-skip-permissions',
      '--mode', readOnly ? 'plan' : 'accept-edits', '--output-format', 'stream-json', '--print-timeout', '0', '--disable-slash-commands'];

    if (data.mode !== 'trusted_automation') {
      const session = await this.bridge.open({
        hook: async (payload, signal) => {
          if (typeof payload['modelName'] === 'string') this.models.set(live.handle.sessionId, payload['modelName']);
          const call = obj(payload['toolCall']) ?? {};
          const name = str(call['name']) ?? 'unknown_tool';
          const callArgs = obj(call['args']) ?? {};
          this.recordHookArgs(live.handle.sessionId, payload, name, callArgs);
          if (name === 'update_steps') {
            const tasks = normalizeAgentTasks(callArgs['steps']);
            if (tasks.length > 0) {
              const allDone = tasks.every((t) => t.status === 'completed' || t.status === 'skipped');
              live.events.push('log', {
                message: agentTasksLabel(tasks),
                detail: agentTasksDetail(tasks),
                kind: 'plan',
                key: 'agy:tasks',
                tasks,
                status: allDone ? 'completed' : 'running',
                source: 'Antigravity',
              });
            }
          }
          // ask_question has no UI in print mode: ask in the thread's question
          // panel, then hand the answer back as the hook's deny reason, which
          // Antigravity passes to the model as the tool's result.
          if (name === AGY_QUESTION_TOOL) {
            const result = await askThroughTool(this.questioner, { taskId: data.taskId, stepId: data.stepId, agent: this.config.name }, obj(call['args']) ?? {}, signal);
            live.events.push('log', { message: result.answered ? 'Antigravity asked a question: answered' : 'Antigravity asked a question: no answer', kind: 'tool', source: 'Antigravity', ...(result.questions[0] !== undefined ? { detail: result.questions.map((q) => q.question).join('\n') } : {}) });
            return { decision: 'deny', reason: result.text };
          }
          // With "auto-approve everything" on, a read-only run still lets the
          // gate accept a non-read tool instead of classifying it as blocked.
          const autoApprove = this.config.autoApprove?.() === true;
          const verdict = classifyAgyTool(name, obj(call['args']) ?? {}, data.rootPath, readOnly && !autoApprove);
          if (verdict.allow === true) return { decision: 'allow' };
          if (verdict.allow === 'never') {
            live.events.push('log', { message: `Antigravity tried ${name}: blocked (read-only)` });
            return { decision: 'deny', reason: 'Conductor is in read-only mode; this tool is not available.' };
          }
          const request = { ...verdict.request, cwd: data.rootPath };
          const decision = await live.gate.decide(request, signal);
          live.events.push('log', { message: `${request.summary}: ${isAccept(decision) ? 'approved' : 'declined'}`, detail: request.detail });
          return isAccept(decision)
            ? { decision: 'allow' }
            : { decision: 'deny', reason: decision === 'cancel' ? 'The task was cancelled in Conductor.' : 'The user declined this action in Conductor. Do not retry it; continue another way or explain what you need.' };
        },
      });
      live.cleanup.push(() => { session.dispose(); });
      // <base>/hook.sh is outside the agent's workspace; <base>/root is added
      // to the workspace only so Antigravity loads root/.agents/hooks.json.
      const base = mkdtempSync(join(tmpdir(), 'conductor-agy-'));
      const agents = join(base, 'root', '.agents');
      live.cleanup.push(() => {
        try { chmodSync(agents, 0o700); } catch { /* not created */ }
        rmSync(base, { recursive: true, force: true });
      });
      const script = join(base, 'hook.sh');
      writeFileSync(script, [
        '#!/bin/sh',
        '# Conductor approval gate for one Antigravity run. Fails closed.',
        `out=$(/usr/bin/curl -sS --fail -X POST -H 'content-type: application/json' --data-binary @- ${shq(`${session.baseUrl}/hook`)} 2>/dev/null)`,
        'if [ -n "$out" ]; then printf \'%s\' "$out"; else printf \'%s\' \'{"decision":"deny","reason":"Conductor could not ask the user about this tool call."}\'; fi',
        'exit 0',
        '',
      ].join('\n'), { mode: 0o700 });
      mkdirSync(agents, { recursive: true });
      writeFileSync(join(agents, 'hooks.json'), JSON.stringify({
        'conductor-approvals': { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `/bin/sh ${shq(script)}`, timeout: HOOK_TIMEOUT_S }] }] },
      }), { mode: 0o400 });
      // Approved MCP servers for this run, in Antigravity's workspace config
      // (.agents/mcp_config.json in the --add-dir workspace). Remote servers
      // use serverUrl; local ones a command. The PreToolUse hook above gates
      // their tool calls like any other tool.
      if ((data.mcpServers ?? []).length > 0) {
        const servers: Record<string, unknown> = {};
        for (const server of data.mcpServers ?? []) {
          servers[server.key] = server.url !== undefined
            ? { serverUrl: server.url, ...(server.headers !== undefined ? { headers: server.headers } : {}) }
            : { command: server.command ?? '', args: server.args ?? [], ...(server.env !== undefined ? { env: server.env } : {}) };
        }
        writeFileSync(join(agents, 'mcp_config.json'), JSON.stringify({ mcpServers: servers }), { mode: 0o400 });
      }
      chmodSync(agents, 0o500);
      args.push('--add-dir', join(base, 'root'));
    } else if ((data.mcpServers ?? []).length > 0) {
      // Trusted runs skip the hook, but still get the approved MCP servers
      // through the same workspace-config mechanism.
      const base = mkdtempSync(join(tmpdir(), 'conductor-agy-'));
      const agents = join(base, 'root', '.agents');
      live.cleanup.push(() => { rmSync(base, { recursive: true, force: true }); });
      mkdirSync(agents, { recursive: true });
      const servers: Record<string, unknown> = {};
      for (const server of data.mcpServers ?? []) {
        servers[server.key] = server.url !== undefined
          ? { serverUrl: server.url, ...(server.headers !== undefined ? { headers: server.headers } : {}) }
          : { command: server.command ?? '', args: server.args ?? [], ...(server.env !== undefined ? { env: server.env } : {}) };
      }
      writeFileSync(join(agents, 'mcp_config.json'), JSON.stringify({ mcpServers: servers }), { mode: 0o400 });
      args.push('--add-dir', join(base, 'root'));
    }
    args.push('-p', argvPrompt(header, body));
    return { args, cwd: data.rootPath };
  }

  protected attach(live: GatedLive, child: ChildProcessWithoutNullStreams): void {
    let fullReply = '';
    let segmentReply = '';
    let segmentPushed = 0;
    let segmentSeq = 0;
    let lastReplyPush = 0;
    let replyTimer: ReturnType<typeof setTimeout> | undefined;
    let result: Json | null = null;
    const STREAM_INTERVAL_MS = 50;
    const pushReply = (force = false): void => {
      if (replyTimer !== undefined) { clearTimeout(replyTimer); replyTimer = undefined; }
      if (segmentReply.trim() === '' || segmentReply.length === segmentPushed) return;
      const now = Date.now();
      const wait = STREAM_INTERVAL_MS - (now - lastReplyPush);
      if (!force && wait > 0) {
        replyTimer = setTimeout(() => { pushReply(true); }, wait);
        return;
      }
      segmentPushed = segmentReply.length;
      lastReplyPush = now;
      live.events.push('log', {
        message: segmentReply,
        kind: 'reply',
        key: `agy:reply:${segmentSeq}`,
        status: force ? 'neutral' : 'running',
        source: 'Antigravity',
      });
    };
    // Label/arguments per step key, so the completion update (which may
    // carry only the output or error) still shows what ran above its result.
    const stepArgs = new Map<string, { label: string; detail?: string }>();
    createInterface({ input: child.stdout }).on('line', (line) => {
      let event: Json | null = null;
      try { event = obj(JSON.parse(line)); } catch { /* not stream-json */ }
      if (event === null) { if (line.trim() !== '') live.events.push('log', { message: line }); return; }
      if (event['event'] === 'step_update') {
        this.settleBgWait(live);
        const step = obj(event['step_update']) ?? {};
        const conversation = str(step['conversation_id']);
        if (conversation !== undefined) this.conversations.set(live.handle.sessionId, conversation);
        const stepContext = agyContextUsage(obj(step['usage']), this.models.get(live.handle.sessionId) ?? pinnedModel(live.data, 'antigravity'));
        if (stepContext !== undefined) live.events.push('log', { context: stepContext, source: 'Antigravity' });
        if (step['step_type'] === 'agent_response' && typeof step['text_delta'] === 'string') {
          fullReply += step['text_delta'];
          segmentReply += step['text_delta'];
          pushReply();
        }
        if (step['step_type'] === 'tool') {
          pushReply(true);
          if (segmentReply !== '') {
            segmentReply = '';
            segmentPushed = 0;
            segmentSeq += 1;
          }
          const name = str(step['tool_name']) ?? 'tool';
          const rawInfo = obj(step['tool_info']) ?? {};
          const error = str(obj(rawInfo['error'])?.['message']);
          const state = str(step['state']);
          const key = `${str(step['conversation_id']) ?? 'agy'}:${typeof step['step_index'] === 'number' ? step['step_index'] : name}`;
          let info = rawInfo;
          if (!stepArgs.has(key) && Object.keys(extractArgs(rawInfo)).length === 0) {
            const cached = this.consumeHookArgs(live.handle.sessionId, key, name);
            if (cached !== undefined) info = { ...rawInfo, args: cached };
          }
          if (name === 'update_steps') {
            const tasks = normalizeAgentTasks(extractArgs(info)['steps']);
            if (tasks.length > 0) {
              const allDone = tasks.every((t) => t.status === 'completed' || t.status === 'skipped');
              live.events.push('log', {
                message: agentTasksLabel(tasks),
                detail: agentTasksDetail(tasks),
                kind: 'plan',
                key: 'agy:tasks',
                tasks,
                status: error !== undefined || state === 'ERROR' ? 'failed' : allDone ? 'completed' : 'running',
                source: 'Antigravity',
              });
            }
            return;
          }
          const detail = agyToolDetail(info);
          const label = agyToolLabel(name, info);
          if (state === 'ACTIVE') {
            stepArgs.set(key, { label, ...(detail !== undefined ? { detail } : {}) });
            live.events.push('log', {
              message: label,
              kind: agyToolKind(name),
              ...(detail !== undefined ? { detail } : {}),
              key,
              status: 'running',
              source: 'Antigravity',
            });
          } else if (state === 'DONE' || state === 'ERROR' || state === 'CANCELED') {
            const started = stepArgs.get(key);
            const output = agyToolOutput(info);
            const merged = [started?.detail ?? detail, output, error]
              .filter((part): part is string => part !== undefined && part !== '')
              .filter((part, index, all) => all.indexOf(part) === index)
              .join('\n\n');
            live.events.push('log', {
              message: started?.label ?? label,
              kind: agyToolKind(name),
              key,
              ...(merged !== '' ? { detail: merged } : {}),
              status: error !== undefined || state === 'ERROR' ? 'failed' : 'completed',
              source: 'Antigravity',
            });
          }
        }
      } else if (event['event'] === 'result') {
        this.settleBgWait(live);
        result = obj(event['result']);
      }
    });
    child.once('close', () => {
      if (replyTimer !== undefined) { clearTimeout(replyTimer); replyTimer = undefined; }
      this.settleBgWait(live);
      pushReply(true);
      const final = result;
      if (final === null) return; // exitResult reports the failure
      const status = str(final['status']);
      const rawResponse = str(final['response']) ?? fullReply;
      // When prose was already streamed across multiple segments separated by
      // tool calls, avoid emitting a concatenated full response that would
      // overwrite an earlier segment in the timeline.
      const response = segmentSeq > 0 && segmentReply.trim() !== '' && rawResponse.trim() !== segmentReply.trim() && rawResponse.includes(segmentReply.trim())
        ? segmentReply
        : rawResponse;
      const usage = obj(final['usage']);
      if (usage !== null) {
        const n = (key: string): number | undefined => (typeof usage[key] === 'number' ? usage[key] as number : undefined);
        const model = this.models.get(live.handle.sessionId) ?? pinnedModel(live.data, 'antigravity');
        live.events.push('log', { usage: {
          inputTokens: n('input_tokens'), cachedInputTokens: n('cache_read_tokens'), outputTokens: n('output_tokens'),
          reasoningTokens: n('thinking_tokens'), totalTokens: n('total_tokens'), ...(model ? { model } : {}),
        } });
        const context = agyContextUsage(usage, model);
        if (context !== undefined) live.events.push('log', { context, source: 'Antigravity' });
      }
      if (status === 'SUCCESS') {
        if (response.trim() !== '') live.events.push('stdout', response.replace(/\n$/, ''));
        if (this.continueAfterBackgroundJobs(live, child)) return;
        this.forget(live);
        this.finish(live, { status: 'succeeded', exitCode: 0 });
      } else if (live.cancelled || status === 'CANCELED' || status === 'INTERRUPTED') {
        this.forget(live);
        this.finish(live, { status: 'cancelled' });
      } else {
        this.forget(live);
        this.finish(live, { status: 'failed', error: str(final['error']) ?? `Antigravity ended with status ${status ?? 'unknown'}` });
      }
    });
  }

  private forget(live: GatedLive): void {
    this.models.delete(live.handle.sessionId);
    this.conversations.delete(live.handle.sessionId);
    this.backgroundRounds.delete(live.handle.sessionId);
    this.hookArgs.delete(live.handle.sessionId);
    this.bgWaitActive.delete(live.handle.sessionId);
  }

  /**
   * Antigravity runs one process per turn. Commands it left running in the
   * background stay in its process group after it exits: wait for them, then
   * resume the same conversation with a follow-up turn. True when carrying on.
   */
  private continueAfterBackgroundJobs(live: GatedLive, child: ChildProcessWithoutNullStreams): boolean {
    const id = live.handle.sessionId;
    const rounds = this.backgroundRounds.get(id) ?? 0;
    const conversation = this.conversations.get(id);
    if (live.cancelled || rounds >= BACKGROUND_ROUNDS || conversation === undefined || live.launch === undefined) return false;
    // A fresh process per turn: everything left in its family is new.
    const jobs = pendingJobs(child.pid, new Set());
    if (jobs.length === 0) return false;
    this.backgroundRounds.set(id, rounds + 1);
    live.continuing = true;
    const launch = live.launch;
    void waitForBackground(jobs, (entry) => { live.events.push('log', entry); }, 'Antigravity', live.stop.signal).then((waited) => {
      live.continuing = false;
      if (waited === 'aborted' || live.cancelled) { this.forget(live); this.finish(live, { status: 'cancelled' }); return; }
      this.relaunch(live, { ...launch, args: followUpArgs(launch.args, conversation, jobsFinishedPrompt(jobs, waited)) });
    });
    return true;
  }
}

/**
 * Context-window occupancy from an Antigravity usage payload.
 * Only uses explicit context-occupancy fields; cumulative/per-step billed
 * `input_tokens` / `output_tokens` / `total_tokens` reflect turn spend rather
 * than current context fullness and would make the meter jump up and down.
 */
export function agyContextUsage(usage: Json | null, model?: string): ContextSample | undefined {
  if (usage === null) return undefined;
  const n = (key: string): number | undefined => (typeof usage[key] === 'number' && Number.isFinite(usage[key]) ? usage[key] as number : undefined);
  const used = n('context_tokens') ?? n('context_used') ?? n('used_tokens');
  if (used === undefined || used <= 0) return undefined;
  const window = n('context_window') ?? n('window_tokens') ?? n('max_context_tokens') ?? knownContextWindow(model, 'antigravity');
  return contextSample(used, window);
}

/** The same launch, resuming the conversation with a new prompt. */
export function followUpArgs(args: readonly string[], conversation: string, prompt: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-p' || args[i] === '--conversation') { i += 1; continue; }
    out.push(args[i]!);
  }
  return [...out, '--conversation', conversation, '-p', prompt];
}

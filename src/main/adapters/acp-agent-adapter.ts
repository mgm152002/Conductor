import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { BACKGROUND_ROUNDS, familySnapshot, jobsFinishedPrompt, pendingJobs, waitForBackground } from './background-jobs';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { GatedAgentAdapter, objectivePrompt, pinnedEffort, pinnedModel, type GatedAdapterConfig, type GatedLive, type Launch } from './gated-agent-adapter';
import type { CliEnvironment } from './local-cli-adapter';
import { isAccept, isSensitivePath, type GateRequest, type QuestionAsker, type ToolApprovalDecision, type ToolApprover } from './tool-gate';
import { contextSample, knownContextWindow } from '@shared/context-usage';
import { agentTasksDetail, normalizeAgentTasks } from '@shared/agent-tasks';

// Agents driven over the Agent Client Protocol (JSON-RPC 2.0, one JSON object
// per line on stdio; https://agentclientprotocol.com):
//   OpenCode  `opencode acp`   (https://opencode.ai/docs/cli/#acp)
//   Kiro CLI  `kiro-cli acp`   (https://kiro.dev/docs/cli/acp/)
//
// The agent sends `session/request_permission` before a tool runs; Conductor
// answers it through the tool gate. Conductor advertises no file-system or
// terminal capabilities, so the agent uses its own tools and every action it
// would ask about comes through that one request.
//
// OpenCode allows most tools by default, so for read-only and assisted runs
// Conductor adds an inline config (OPENCODE_CONFIG_CONTENT, the highest
// user-level precedence) that makes everything except reads and searches
// ask. Subagents (`task`) are denied there, because OpenCode does not forward
// a subagent's permission requests over ACP.

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Json : null);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/**
 * Approved MCP servers in ACP's session/new shape, so OpenCode and Kiro get
 * the same servers Codex and Claude Code do. HTTP servers use the http
 * variant; command servers the stdio variant. Credentials are passed only to
 * the selected child agent over its local ACP session.
 */
export function acpMcpServers(servers: GatedLive['data']['mcpServers']): Json[] {
  return (servers ?? []).map((server) => server.url !== undefined
    ? { name: server.key, type: 'http', url: server.url, headers: Object.entries(server.headers ?? {}).map(([name, value]) => ({ name, value })) }
    : { name: server.key, command: server.command ?? '', args: server.args ?? [], env: Object.entries(server.env ?? {}).map(([name, value]) => ({ name, value })) });
}

const RPC_TIMEOUT_MS = 120_000;
/** How long a first prompt waits for the agent to pick up an MCP server. */
const MCP_READY_MS = 15_000;
const PROTOCOL_VERSION = 1;
/** How many times a turn ended by a declined tool is continued. */
const DECLINE_CONTINUATIONS = 2;

/** Native ACP content blocks, restricted to capabilities advertised by the agent. */
function attachmentBlocks(data: GatedLive['data'], imageCapable: boolean): Json[] {
  return (data.attachments ?? []).map((attachment): Json => {
    if (attachment.kind === 'image' && imageCapable) {
      return { type: 'image', mimeType: attachment.mimeType, data: readFileSync(attachment.path).toString('base64') };
    }
    return {
      type: 'resource_link', uri: pathToFileURL(attachment.path).href, name: attachment.name,
      mimeType: attachment.mimeType, size: attachment.sizeBytes,
    };
  });
}

/**
 * Sent when the agent ended its turn right after Conductor declined a tool
 * (OpenCode does this instead of carrying on). Read-only runs have no shell,
 * so point the agent at the tools that are actually allowed; assisted runs
 * (and plan mode, where the user can deny a command) only had one action
 * denied.
 */
export function declinedToolContinuation(mode: GatedLive['data']['mode'], approveCommands = false): string {
  if (mode === 'assisted_execution' || approveCommands) {
    return 'The user declined that tool call. Do not repeat it. Continue the task another way, or finish with what you have; '
      + 'only ask for actions you actually need.';
  }
  return 'Conductor declined that tool call because this run is read-only. Do not use shell commands or change files. '
    + 'Continue the task with the read, glob, grep and list tools, then give your full final answer.';
}

/** Inline OpenCode config: ask for everything except reads and searches. */
export const OPENCODE_ASK_CONFIG = {
  permission: {
    '*': 'ask',
    read: { '*': 'allow', '*.env': 'ask', '*.env.*': 'ask', '*.env.example': 'allow' },
    glob: 'allow', grep: 'allow', list: 'allow', lsp: 'allow', todoread: 'allow', todowrite: 'allow', question: 'allow',
    task: 'deny',
  },
  // Without this, denying one tool call ends OpenCode's turn with no reply
  // (seen with OpenCode 1.19.4). It is kept for older versions; 2.x ignores it
  // and returns stopReason "cancelled", which `run` handles by continuing the
  // turn with DECLINED_TOOL_CONTINUATION.
  experimental: { continue_loop_on_deny: true },
};

/** Tools a sandbox agent never gets locally: its shell, file edits and web access are the sandbox's. */
const OPENCODE_SANDBOX_DENY = { bash: 'deny', edit: 'deny', write: 'deny', patch: 'deny', webfetch: 'deny', websearch: 'deny' } as const;

function openCodeConfig(existing: string | undefined, sandboxOnly = false): string {
  let base: Json = {};
  try { base = obj(JSON.parse(existing ?? '{}')) ?? {}; } catch { /* replace an invalid value */ }
  return JSON.stringify({
    ...base,
    permission: { ...(obj(base['permission']) ?? {}), ...OPENCODE_ASK_CONFIG.permission, ...(sandboxOnly ? OPENCODE_SANDBOX_DENY : {}) },
    experimental: { ...(obj(base['experimental']) ?? {}), ...OPENCODE_ASK_CONFIG.experimental },
  });
}

/** What the user is asked for one ACP permission request. */
/**
 * The kind of a tool call that arrives without one. Kiro's permission
 * requests carry only a title ("Running: …", "Creating w.txt") and the raw
 * input, so reading the kind off them is what lets a sandbox agent's local
 * shell and file edits be recognised and turned away rather than passed
 * through as an unknown tool.
 */
export function inferToolKind(title: string, input: Json | null): 'execute' | 'edit' | undefined {
  // An MCP server's tool ("Running: @sandbox/…") is not a local tool: it has its own gate.
  if (/@[\w.-]+\//.test(title)) return undefined;
  const path = str(input?.['path']) ?? str(input?.['filePath']) ?? str(input?.['file_path']);
  const verb = str(input?.['command']);
  const edits = /^(creat|writ|edit|replac|delet|remov|mov|renam|append|insert|updat|modif|patch|overwrit)/i;
  if (path !== undefined && (edits.test(title) || (verb !== undefined && /^(create|write|str_replace|insert|delete|append|edit|replace|patch|move|rename)$/i.test(verb)))) return 'edit';
  if (/^(running|executing):?\s/i.test(title)) return 'execute';
  // Kiro often titles a shell call with the command itself ("set -e RUN=…", "brew install …"):
  // anything carrying a command line and no file path is a local shell command.
  if (path === undefined && (verb !== undefined || Array.isArray(input?.['command']) || str(input?.['cmd']) !== undefined)) return 'execute';
  return undefined;
}

export function acpGateRequest(agentName: string, toolCall: Json): GateRequest {
  const title = str(toolCall['title']) ?? 'use a tool';
  const raw = toolCall['rawInput'];
  const input = obj(raw);
  const locations = Array.isArray(toolCall['locations'])
    ? (toolCall['locations'] as unknown[]).map((l) => str(obj(l)?.['path'])).filter((p): p is string => p !== undefined) : [];
  const paths = locations.length > 0 ? locations : [str(input?.['filePath']) ?? str(input?.['path']) ?? str(input?.['file_path'])].filter((p): p is string => p !== undefined);
  switch (str(toolCall['kind']) ?? inferToolKind(title, input)) {
    case 'read':
    case 'search': {
      const sensitive = paths.some(isSensitivePath);
      return {
        kind: 'permissions',
        readOnly: !sensitive,
        summary: `${agentName} wants to ${str(toolCall['kind']) === 'search' ? 'search files' : 'read files'}${title !== 'use a tool' ? ` (${title})` : ''}`,
        ...(paths.length > 0 ? { detail: paths.join('\n') } : {}),
        ...(sensitive ? { rememberKey: `read:${paths.join('|')}` } : {}),
      };
    }
    case 'execute': {
      const command = input?.['command'];
      const line = Array.isArray(command) ? command.filter((c) => typeof c === 'string').join(' ') : str(command) ?? str(input?.['cmd']) ?? title;
      return { kind: 'command', summary: `${agentName} wants to run a command`, detail: line };
    }
    case 'edit':
    case 'delete':
    case 'move': {
      const files = paths;
      return { kind: 'file_change', summary: `${agentName} wants to change files (${title})`, ...(files.length > 0 ? { detail: files.join('\n') } : {}) };
    }
    case 'fetch': {
      const url = str(input?.['url']) ?? title;
      return { kind: 'permissions', web: true, summary: `${agentName} wants to fetch a web page`, detail: url, rememberKey: 'tool:fetch' };
    }
    default: {
      const detail = raw !== undefined && raw !== null ? JSON.stringify(raw).slice(0, 2000) : locations.join('\n');
      // OpenCode's websearch/webfetch and Kiro's web_search/web_fetch may arrive without a kind.
      const web = /^web[_ ]?(search|fetch)\b/i.test(title);
      return { kind: 'permissions', ...(web ? { web: true } : {}), summary: `${agentName} asks to ${title}`, ...(detail ? { detail } : {}), rememberKey: `tool:${title}` };
    }
  }
}

/** Questions embedded in an ACP permission/tool request (e.g. OpenCode's question tool), if any. */
export function acpQuestions(toolCall: Json): { id: string; question: string; options?: { id: string; label: string; description?: string }[]; multiSelect?: boolean }[] {
  const raw = obj(toolCall['rawInput']);
  const list = Array.isArray(raw?.['questions']) ? raw['questions'] : Array.isArray(toolCall['questions']) ? toolCall['questions'] : [];
  return list.map(obj).filter((q): q is Json => q !== null).map((q, index) => {
    const options = Array.isArray(q['options']) ? q['options'].map(obj).filter((o): o is Json => o !== null)
      .map((o, optionIndex) => ({ id: str(o['id']) ?? `option-${optionIndex}`, label: str(o['label']) ?? str(o['id']) ?? `Option ${optionIndex + 1}`, ...(str(o['description']) ? { description: str(o['description'])! } : {}) })) : [];
    return {
      id: str(q['id']) ?? `q${index + 1}`,
      question: str(q['question']) ?? str(q['header']) ?? 'The agent has a question',
      ...(str(q['header']) ? { header: str(q['header'])! } : {}),
      ...(options.length > 0 ? { options } : {}),
      ...(q['multiSelect'] === true || q['multiple'] === true ? { multiSelect: true } : {}),
    };
  }).filter((q) => q.question.trim() !== '');
}

type ElicitationQuestion = { id: string; question: string; header?: string; options?: { id: string; label: string; description?: string }[]; multiSelect?: boolean };

/** Choice entries of a form-elicitation property (single: oneOf/enum; multi: items.anyOf/oneOf/enum). */
function elicitationChoices(prop: Json): { id: string; label: string; description?: string }[] {
  const items = obj(prop['items']);
  const list = Array.isArray(prop['oneOf']) ? prop['oneOf'] : Array.isArray(prop['anyOf']) ? prop['anyOf']
    : items !== null && Array.isArray(items['anyOf']) ? items['anyOf'] : items !== null && Array.isArray(items['oneOf']) ? items['oneOf']
      : Array.isArray(prop['enum']) ? prop['enum'] : items !== null && Array.isArray(items['enum']) ? items['enum'] : [];
  return (list as unknown[]).flatMap((entry) => {
    if (typeof entry === 'string') return [{ id: entry, label: entry }];
    const o = obj(entry);
    const value = o !== null ? (typeof o['const'] === 'string' ? o['const'] : undefined) : undefined;
    if (value === undefined) return [];
    const description = str(o!['description']);
    return [{ id: value, label: str(o!['title']) ?? value, ...(description !== undefined ? { description } : {}) }];
  });
}

/**
 * OpenCode 2.4+ asks the user over ACP with `elicitation/create` in form mode
 * (one property per question, `<key>_custom` for a typed answer). Turn it into
 * question-panel questions; anything but a form elicitation yields none.
 */
export function elicitationQuestions(params: Json): ElicitationQuestion[] {
  if (params['mode'] !== undefined && params['mode'] !== 'form') return [];
  const schema = obj(params['requestedSchema']);
  const properties = obj(schema?.['properties']) ?? {};
  return Object.entries(properties).flatMap(([key, raw]): ElicitationQuestion[] => {
    const prop = obj(raw);
    if (prop === null) return [];
    // A `<key>_custom` field is the typed-answer companion of `<key>`.
    if (key.endsWith('_custom') && key.slice(0, -'_custom'.length) in properties) return [];
    const header = str(prop['title']);
    const question = str(prop['description']) ?? header ?? str(params['message']);
    if (question === undefined) return [];
    const options = elicitationChoices(prop);
    return [{
      id: key,
      question,
      ...(header !== undefined && header !== question ? { header } : {}),
      ...(options.length > 0 ? { options } : {}),
      ...(prop['type'] === 'array' ? { multiSelect: true } : {}),
    }];
  });
}

/** The elicitation result content for the user's answers (labels or typed text). */
export function elicitationContent(params: Json, questions: readonly ElicitationQuestion[], answers: Record<string, string[]>): Json {
  const properties = obj(obj(params['requestedSchema'])?.['properties']) ?? {};
  const content: Json = {};
  for (const q of questions) {
    const given = (answers[q.id] ?? []).map((a) => a.trim()).filter((a) => a !== '');
    if (given.length === 0) continue;
    const toValue = (answer: string): string | undefined => q.options?.find((o) => o.label === answer || o.id === answer)?.id;
    const values = given.map(toValue).filter((v): v is string => v !== undefined);
    const typed = given.filter((a) => toValue(a) === undefined);
    if (q.multiSelect === true) { if (values.length > 0) content[q.id] = values; }
    else if (values[0] !== undefined) content[q.id] = values[0];
    if (typed.length > 0) {
      const custom = `${q.id}_custom`;
      if (custom in properties) content[custom] = typed.join(', ');
      else if (!(q.id in content) && (q.options === undefined || q.options.length === 0)) content[q.id] = typed.join(', ');
    }
  }
  return content;
}

/** The ACP outcome for a gate decision, using only options the agent offered. */
export function acpOutcome(options: unknown, decision: ToolApprovalDecision): Json {
  const list = Array.isArray(options) ? options.map(obj).filter((o): o is Json => o !== null) : [];
  const pick = (...kinds: string[]): string | undefined => {
    for (const kind of kinds) {
      const found = list.find((o) => o['kind'] === kind && typeof o['optionId'] === 'string');
      if (found !== undefined) return found['optionId'] as string;
    }
    return undefined;
  };
  // "Allow for this task" is remembered by Conductor, never persisted as an
  // agent rule, so a one-time allow is preferred.
  const optionId = decision === 'cancel' ? undefined
    : isAccept(decision) ? pick('allow_once', 'allow_always') : pick('reject_once', 'reject_always');
  return optionId !== undefined ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } };
}

function acpPaths(update: Json): string[] {
  const paths = Array.isArray(update['locations'])
    ? (update['locations'] as unknown[]).map((location) => str(obj(location)?.['path'])).filter((path): path is string => path !== undefined)
    : [];
  const raw = obj(update['rawInput']);
  for (const key of ['path', 'filePath', 'file_path']) {
    const value = str(raw?.[key]);
    if (value !== undefined) paths.push(value);
  }
  return [...new Set(paths)];
}

/**
 * A concise, human-readable detail for an ACP tool call. The timeline shows
 * this under the activity row, so users can see the command, path or query the
 * agent is working with instead of only "tool call".
 */
export function acpToolDetail(update: Json): string | undefined {
  const lines: string[] = [];
  const raw = obj(update['rawInput']);
  if (raw !== null) {
    const command = raw['command'];
    const line = Array.isArray(command) ? command.filter((part): part is string => typeof part === 'string').join(' ') : str(command);
    if (line !== undefined) lines.push(line);
    for (const key of ['query', 'pattern', 'url']) {
      const value = str(raw[key]);
      if (value !== undefined) lines.push(value);
    }
  }
  for (const path of acpPaths(update)) if (!lines.includes(path)) lines.push(path);
  if (lines.length === 0 && raw !== null && Object.keys(raw).length > 0) lines.push(JSON.stringify(raw).slice(0, 2000));
  // The result of the tool call, when the completion update carries it, goes
  // under its arguments so expanding the row shows what the tool produced.
  const output = acpToolOutput(update);
  if (output !== undefined && !lines.includes(output)) {
    if (lines.length > 0) lines.push('');
    lines.push(output);
  }
  return lines.length > 0 ? lines.join('\n') : undefined;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part !== '');
  return parts[parts.length - 1] ?? path;
}

function shorten(text: string, limit = 90): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

const TOOL_VERBS: Record<string, string> = {
  read: 'Read', search: 'Search', execute: 'Run', edit: 'Edit', write: 'Write',
  delete: 'Delete', move: 'Move', fetch: 'Fetch', think: 'Think', switch_mode: 'Switch mode',
};

/**
 * What the tool actually did, as the activity row's label — e.g. "Read
 * image.png", "Run git status", "Search “needle”". ACP titles alone are
 * often just a bare file path (the row then shows only a long folder path),
 * so the label is built from the tool kind plus its target instead.
 */
export function acpToolLabel(update: Json): string | undefined {
  const kind = str(update['kind']);
  const title = str(update['title']);
  const raw = obj(update['rawInput']);
  const command = raw?.['command'];
  const commandLine = Array.isArray(command) ? command.filter((part): part is string => typeof part === 'string').join(' ') : str(command);
  const query = str(raw?.['query']) ?? str(raw?.['pattern']);
  const url = str(raw?.['url']);
  const target = acpPaths(update)[0];
  const verb = kind !== undefined ? TOOL_VERBS[kind] : undefined;
  if (kind === 'execute' && commandLine !== undefined && commandLine !== '') return `Run ${shorten(commandLine)}`;
  if (kind === 'search' && query !== undefined) return `Search ${shorten(query, 60)}`;
  if (kind === 'fetch' && url !== undefined) return `Fetch ${shorten(url, 60)}`;
  if (verb !== undefined && target !== undefined) return `${verb} ${baseName(target)}`;
  if (verb !== undefined && title !== undefined && !title.includes('/')) return title === verb ? title : `${verb}: ${shorten(title, 60)}`;
  if (title !== undefined) {
    // A path-like title shows the file it names, not its folder path.
    if (title.includes('/') && !title.includes(' ')) return verb !== undefined ? `${verb} ${baseName(title)}` : baseName(title);
    return shorten(title);
  }
  return verb;
}

/**
 * The tool's output from a completion update: text content blocks and
 * `rawOutput`, capped so a huge file read cannot flood the timeline. Image
 * and other non-text blocks are summarized by type, never dumped as data.
 */
export function acpToolOutput(update: Json): string | undefined {
  const parts: string[] = [];
  const content = Array.isArray(update['content']) ? update['content'].map(obj).filter((b): b is Json => b !== null) : [];
  for (const block of content) {
    if (block['type'] === 'content') {
      const inner = obj(block['content']);
      if (inner?.['type'] === 'text' && typeof inner['text'] === 'string' && inner['text'].trim() !== '') parts.push(inner['text'].trim());
      else if (typeof inner?.['type'] === 'string') parts.push(`[${inner['type']} output]`);
    } else if (block['type'] === 'diff') {
      const path = str(block['path']);
      parts.push(path !== undefined ? `Edited ${baseName(path)}` : 'Edited a file');
    }
  }
  const rawOutput = update['rawOutput'];
  if (typeof rawOutput === 'string' && rawOutput.trim() !== '') parts.push(rawOutput.trim());
  else if (rawOutput !== null && typeof rawOutput === 'object') {
    const out = obj(rawOutput);
    const text = str(out?.['text']) ?? str(out?.['output']) ?? str(out?.['stdout']);
    parts.push(text !== undefined && text.trim() !== '' ? text.trim() : JSON.stringify(rawOutput).slice(0, 2_000));
  }
  const joined = parts.join('\n').trim();
  if (joined === '') return undefined;
  return joined.length > 4_000 ? `${joined.slice(0, 4_000)}\n… (output truncated)` : joined;
}

/** "Plan · 2/5 done" for an ACP plan update, or "Plan updated". */
export function acpPlanLabel(update: Json): string {
  const entries = Array.isArray(update['entries']) ? update['entries'].map(obj).filter((entry): entry is Json => entry !== null) : [];
  if (entries.length === 0) return 'Plan updated';
  const done = entries.filter((entry) => str(entry['status']) === 'completed').length;
  return `Plan · ${done}/${entries.length} done`;
}

/** The model a new ACP session reports (config option or the unstable `models` field). */
function currentModel(created: Json): string | undefined {
  const options = Array.isArray(created['configOptions']) ? (created['configOptions'] as unknown[]).map(obj) : [];
  const option = options.find((o) => o?.['id'] === 'model');
  return str(option?.['currentValue']) ?? str(obj(created['models'])?.['currentModelId']);
}

export interface AcpAgentSpec {
  /** Arguments that start the ACP server, e.g. ['acp']. */
  args: string[];
  /** Agent id used for Settings → Agent models. */
  modelKey: string;
  /** Command that signs the user in, for error messages. */
  loginHint: string;
  /** Extra environment for a run. */
  env?: (mode: GatedLive['data']['mode'], sandboxOnly: boolean) => Record<string, string> | undefined;
}

export const ACP_AGENTS: Record<string, AcpAgentSpec> = {
  opencode: {
    args: ['acp'], modelKey: 'opencode', loginHint: 'opencode auth login',
    // Trusted automation normally runs without prompts; a sandbox agent still
    // gets the config, which hard-denies its local shell, edits and web tools.
    env: (mode, sandboxOnly) => (mode === 'trusted_automation' && !sandboxOnly ? undefined : { OPENCODE_CONFIG_CONTENT: openCodeConfig(process.env['OPENCODE_CONFIG_CONTENT'], sandboxOnly) }),
  },
  kiro: { args: ['acp'], modelKey: 'kiro', loginHint: 'kiro-cli login' },
};

export class AcpAgentAdapter extends GatedAgentAdapter {
  constructor(config: GatedAdapterConfig, private readonly spec: AcpAgentSpec, approver: ToolApprover, env?: CliEnvironment, beforeStart?: (id: string) => void, private readonly questioner?: QuestionAsker) {
    super(config, approver, env, beforeStart, 'acp');
  }

  protected async prepare(live: GatedLive): Promise<Launch> {
    const env = this.spec.env?.(live.data.mode, live.data.sandboxOnly === true);
    return { args: this.spec.args, cwd: live.data.rootPath, ...(env !== undefined ? { env } : {}) };
  }

  protected attach(live: GatedLive, child: ChildProcessWithoutNullStreams): void {
    const name = this.config.name;
    const { data } = live;
    let nextId = 1;
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> }>();
    const send = (message: Json): void => { if (!child.stdin.destroyed) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`); };
    const request = (method: string, params: unknown, timeoutMs: number | null = RPC_TIMEOUT_MS): Promise<unknown> => new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = timeoutMs === null ? undefined : setTimeout(() => { pending.delete(id); reject(new Error(`${name} did not answer ${method}`)); }, timeoutMs);
      pending.set(id, { resolve, reject, ...(timer ? { timer } : {}) });
      send({ id, method, params });
    });

    let sessionId: string | undefined;
    let model: string | undefined;
    let sawContextUpdate = false;
    let message = '';
    let thought = '';
    // Streamed snapshots: thought and reply text are pushed incrementally
    // under a stable key so the timeline updates one row in place instead of
    // staying silent until the turn ends. Leading+trailing 50ms throttle keeps
    // streaming smooth without stalling on short chunks.
    const STREAM_INTERVAL_MS = 50;
    let thoughtPushed = 0;
    let messagePushed = 0;
    let lastThoughtPush = 0;
    let lastMessagePush = 0;
    let thoughtTimer: ReturnType<typeof setTimeout> | undefined;
    let messageTimer: ReturnType<typeof setTimeout> | undefined;
    const pushThought = (force = false): void => {
      if (thoughtTimer !== undefined) { clearTimeout(thoughtTimer); thoughtTimer = undefined; }
      if (thought.trim() === '' || (!force && thought.length === thoughtPushed)) return;
      const now = Date.now();
      const wait = STREAM_INTERVAL_MS - (now - lastThoughtPush);
      if (!force && wait > 0) {
        thoughtTimer = setTimeout(() => { pushThought(true); }, wait);
        return;
      }
      thoughtPushed = thought.length;
      lastThoughtPush = now;
      live.events.push('log', { message: thought, kind: 'reasoning', key: 'acp:thought', status: force ? 'neutral' : 'running', source: name });
    };
    const pushMessage = (force = false): void => {
      if (messageTimer !== undefined) { clearTimeout(messageTimer); messageTimer = undefined; }
      if (message.trim() === '' || (!force && message.length === messagePushed)) return;
      const now = Date.now();
      const wait = STREAM_INTERVAL_MS - (now - lastMessagePush);
      if (!force && wait > 0) {
        messageTimer = setTimeout(() => { pushMessage(true); }, wait);
        return;
      }
      messagePushed = message.length;
      lastMessagePush = now;
      live.events.push('log', { message, kind: 'reply', key: 'acp:reply', status: force ? 'neutral' : 'running', source: name });
    };
    // Tool calls declined during the current turn. ACP agents such as OpenCode
    // end the turn with stopReason "cancelled" when one is declined; that is
    // not a user cancellation, so `run` can ask the agent to carry on.
    let declinedTools = 0;
    const flushThought = (): void => {
      if (thoughtTimer !== undefined) { clearTimeout(thoughtTimer); thoughtTimer = undefined; }
      pushThought(true);
      thought = '';
      thoughtPushed = 0;
    };
    const flush = (): void => {
      flushThought();
      if (messageTimer !== undefined) { clearTimeout(messageTimer); messageTimer = undefined; }
      pushMessage(true);
      if (message.trim() !== '') live.events.push('stdout', message.replace(/\n+$/, ''));
      message = '';
      messagePushed = 0;
    };
    const activity = (update: Json, status: string): void => {
      const label = acpToolLabel(update);
      const kind = str(update['kind']);
      const key = str(update['toolCallId']);
      const detail = acpToolDetail(update);
      live.events.push('log', {
        ...this.config.screenshots?.capture(update['content']),
        ...(label !== undefined ? { message: label } : {}),
        ...(kind !== undefined ? { kind } : {}),
        ...(detail !== undefined ? { detail } : {}),
        ...(key !== undefined ? { key } : {}),
        status,
        source: name,
      });
    };

    const onPermission = async (id: unknown, params: Json): Promise<void> => {
      const toolCall = obj(params['toolCall']) ?? {};
      // A question tool asks the user something instead of requesting a
      // permission: surface it for human review and answer with the option
      // whose label matches the user's choice.
      const questions = acpQuestions(toolCall);
      if (questions.length > 0 && this.questioner !== undefined && data.taskId !== undefined) {
        const controller = new AbortController();
        const abort = (): void => { controller.abort(); };
        live.cleanup.push(abort);
        const answers = await this.questioner({ taskId: data.taskId, ...(data.stepId ? { stepId: data.stepId } : {}), agent: name, questions }, controller.signal).catch(() => null);
        const first = answers?.[questions[0]!.id]?.[0];
        const options = Array.isArray(params['options']) ? params['options'].map(obj).filter((o): o is Json => o !== null) : [];
        const match = first === undefined ? undefined : options.find((o) => str(o['name']) === first || str(o['optionId']) === first);
        send({ id, result: match !== undefined && typeof match['optionId'] === 'string'
          ? { outcome: { outcome: 'selected', optionId: match['optionId'] } }
          : { outcome: { outcome: 'cancelled' } } });
        return;
      }
      const gateRequest = { ...acpGateRequest(name, toolCall), cwd: data.rootPath };
      const decision = await live.gate.decide(gateRequest);
      if (!isAccept(decision) && decision !== 'cancel') declinedTools += 1;
      live.events.push('log', { message: `${gateRequest.summary}: ${isAccept(decision) ? 'approved' : 'declined'}`, detail: gateRequest.detail, source: name });
      send({ id, result: acpOutcome(params['options'], decision) });
    };

    // A question asked through ACP elicitation: show it in the thread's
    // question panel and answer with the form content; no thread or no
    // answer declines, so the agent continues without one.
    const onElicitation = async (id: unknown, params: Json): Promise<void> => {
      const questions = elicitationQuestions(params);
      if (questions.length === 0 || this.questioner === undefined || data.taskId === undefined) {
        send({ id, result: { action: 'decline' } });
        return;
      }
      const controller = new AbortController();
      const abort = (): void => { controller.abort(); };
      live.cleanup.push(abort);
      const answers = await this.questioner({ taskId: data.taskId, ...(data.stepId ? { stepId: data.stepId } : {}), agent: name, questions }, controller.signal).catch(() => null);
      send({ id, result: answers === null ? { action: 'cancel' } : { action: 'accept', content: elicitationContent(params, questions, answers) } });
    };

    const onUpdate = (params: Json): void => {
      const update = obj(params['update']) ?? {};
      switch (update['sessionUpdate']) {
        case 'agent_message_chunk': {
          const content = obj(update['content']);
          if (content?.['type'] === 'text' && typeof content['text'] === 'string') { message += content['text']; pushMessage(); }
          break;
        }
        case 'agent_thought_chunk': {
          const content = obj(update['content']);
          if (content?.['type'] === 'text' && typeof content['text'] === 'string') { thought += content['text']; pushThought(); }
          break;
        }
        case 'tool_call':
          flush();
          activity(update, str(update['status']) === 'failed' ? 'failed' : 'running');
          break;
        case 'tool_call_update': {
          const status = str(update['status']);
          if (status === 'completed') activity(update, 'completed');
          else if (status === 'failed') activity(update, 'failed');
          break;
        }
        case 'plan': {
          flushThought();
          const tasks = normalizeAgentTasks(update['entries']);
          const allDone = tasks.length > 0 && tasks.every((t) => t.status === 'completed' || t.status === 'skipped');
          live.events.push('log', {
            message: acpPlanLabel(update),
            ...(tasks.length > 0 ? { detail: agentTasksDetail(tasks), tasks, key: 'acp:tasks', status: allDone ? 'completed' : 'running' } : {}),
            kind: 'plan',
            source: name,
          });
          break;
        }
        case 'usage_update': {
          // Context-window usage only. The ACP `cost` amount is deliberately
          // ignored: cost is estimated from recorded tokens at public prices,
          // never taken from the harness report.
          const context = contextSample(update['used'], update['size']);
          if (context !== undefined) {
            sawContextUpdate = true;
            live.events.push('log', { context, source: name });
          }
          break;
        }
        default:
          break; // thoughts, plans, commands, modes, usage
      }
    };

    createInterface({ input: child.stdout }).on('line', (line) => {
      let msg: Json | null = null;
      try { msg = obj(JSON.parse(line)); } catch { /* not JSON-RPC */ }
      if (msg === null) return;
      const id = msg['id'];
      const method = str(msg['method']);
      if (method === undefined) {
        if (typeof id !== 'number') return;
        const waiter = pending.get(id);
        if (waiter === undefined) return;
        pending.delete(id);
        if (waiter.timer) clearTimeout(waiter.timer);
        const error = obj(msg['error']);
        if (error !== null) waiter.reject(Object.assign(new Error(str(error['message']) ?? `${name} request failed`), { code: error['code'] }));
        else waiter.resolve(msg['result']);
        return;
      }
      const params = obj(msg['params']) ?? {};
      if (id !== undefined && id !== null) {
        if (method === 'session/request_permission') void onPermission(id, params);
        else if (method === 'elicitation/create') void onElicitation(id, params);
        else send({ id, error: { code: -32601, message: `Conductor does not provide ${method}` } });
        return;
      }
      // Kiro says when it has connected an MCP server, under either of its namespaces.
      if (method === '_kiro.dev/mcp/server_initialized' || method === '_kiro/mcp/status') {
        const connected = method === '_kiro/mcp/status'
          ? (Array.isArray(params['servers']) ? (params['servers'] as unknown[]).map(obj).filter((server) => server?.['status'] === 'connected').map((server) => str(server?.['name'])) : [])
          : [str(params['serverName'])];
        for (const server of connected) if (server !== undefined) initializedServers.add(server);
        for (const wake of initializedWaiters.splice(0)) wake();
        return;
      }
      if (method === 'session/update' && (sessionId === undefined || params['sessionId'] === sessionId)) onUpdate(params);
    });
    child.once('close', () => {
      if (thoughtTimer !== undefined) { clearTimeout(thoughtTimer); thoughtTimer = undefined; }
      if (messageTimer !== undefined) { clearTimeout(messageTimer); messageTimer = undefined; }
      for (const waiter of pending.values()) { if (waiter.timer) clearTimeout(waiter.timer); waiter.reject(new Error(`${name} exited`)); }
      pending.clear();
    });

    live.interrupt = () => {
      if (sessionId !== undefined) send({ method: 'session/cancel', params: { sessionId } });
      else child.kill('SIGTERM');
    };

    const initializedServers = new Set<string>();
    const initializedWaiters: Array<() => void> = [];
    const run = async (): Promise<void> => {
      const initialized = obj(await request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        // Form elicitation lets agents (OpenCode 2.4+) ask the user questions,
        // shown in Conductor's question panel; without it OpenCode refuses.
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, ...(this.questioner !== undefined ? { elicitation: { form: {} } } : {}) },
        // Kiro decides how to treat a client from this name: under "conductor" (and most
        // other names) its model is never offered the MCP servers we pass in, so the sandbox
        // tools vanish. The generic ACP client name gets them (checked against a live sandbox).
        clientInfo: { name: 'acp-client', version: '0.1.0' },
      }));
      const promptCapabilities = obj(obj(initialized?.['agentCapabilities'])?.['promptCapabilities']);
      const imageCapable = promptCapabilities?.['image'] === true;
      const pinned = pinnedModel(data, this.spec.modelKey);
      const effort = pinnedEffort(data, this.spec.modelKey);
      const created = obj(await request('session/new', {
        cwd: data.rootPath, mcpServers: acpMcpServers(data.mcpServers),
        ...(pinned !== undefined || effort !== undefined ? { _meta: { kiro: { ...(pinned !== undefined ? { modelId: pinned } : {}), ...(effort !== undefined ? { effortLevel: effort } : {}) } } } : {}),
      }));
      sessionId = str(created?.['sessionId']);
      if (sessionId === undefined) throw new Error(`${name} did not return a session id`);
      model = pinned ?? currentModel(created ?? {});
      if (pinned !== undefined) await this.selectModel(live, request, sessionId, created ?? {}, pinned);
      if (effort !== undefined) await this.selectEffort(live, request, sessionId, created ?? {}, effort);
      if (live.cancelled) { this.finish(live, { status: 'cancelled' }); return; }
      const sid = sessionId;
      const turn = async (text: string, includeAttachments = false): Promise<Json | null> => {
        declinedTools = 0;
        sawContextUpdate = false;
        const prompt = [{ type: 'text', text }, ...(includeAttachments ? attachmentBlocks(data, imageCapable) : [])];
        const reply = obj(await request('session/prompt', { sessionId: sid, prompt }, null));
        flush();
        const usage = obj(reply?.['usage']);
        if (usage !== null) {
          const n = (key: string): number | undefined => (typeof usage[key] === 'number' ? usage[key] as number : undefined);
          live.events.push('log', { usage: {
            inputTokens: n('inputTokens'), cachedInputTokens: n('cachedReadTokens'), outputTokens: n('outputTokens'),
            reasoningTokens: n('thoughtTokens'), totalTokens: n('totalTokens'), ...(model ? { model } : {}),
          } });
          if (!sawContextUpdate) {
            // Only use explicit context-occupancy fields; totalTokens is cumulative turn spend.
            const used = n('contextTokens') ?? n('contextUsed') ?? n('used');
            if (used !== undefined && used > 0) {
              const context = contextSample(used, n('contextWindow') ?? n('size') ?? knownContextWindow(model, this.record.id));
              if (context !== undefined) live.events.push('log', { context, source: name });
            }
          }
        }
        return reply;
      };
      // Kiro loads MCP servers in the background after session/new. A prompt sent
      // straight away can reach the model before the sandbox's tools exist, and
      // it then works with its local tools instead. Wait until it has fetched them.
      const awaited = (data.mcpServers ?? []).filter((server) => server.ready !== undefined);
      if (awaited.length > 0) {
        const everyInitialized = async (): Promise<void> => {
          while (!awaited.every((server) => initializedServers.has(server.key))) await new Promise<void>((resolve) => { initializedWaiters.push(resolve); });
        };
        const picked = await Promise.race([
          Promise.all(awaited.map((server) => server.ready)).then(() => true),
          new Promise<boolean>((resolve) => { setTimeout(resolve, MCP_READY_MS, false); }),
        ]);
        if (!picked) live.events.push('log', { message: `${name} had not loaded the sandbox’s tools after ${MCP_READY_MS / 1000}s; continuing without waiting.`, kind: 'other', source: name });
        else {
          // Agents that announce a connected server get a moment to say so; the rest just settle.
          await Promise.race([everyInitialized(), new Promise<void>((resolve) => { setTimeout(resolve, 3_000); })]);
          await new Promise<void>((resolve) => { setTimeout(resolve, 300); });
        }
      }
      let before = await familySnapshot(live.child?.pid);
      let done = await turn(objectivePrompt(data), true);
      // A declined tool is not a user cancellation: OpenCode ends the turn
      // instead of carrying on, so continue the same session and ask it to use
      // the read-only tools. Bounded, and skipped for real cancellations.
      for (let attempt = 0; attempt < DECLINE_CONTINUATIONS; attempt += 1) {
        const reason = str(done?.['stopReason']) ?? 'end_turn';
        if (reason !== 'cancelled' || live.cancelled || declinedTools === 0) break;
        live.events.push('log', { message: `${name} stopped after a tool was declined; asking it to continue with read-only tools.` });
        done = await turn(declinedToolContinuation(data.mode, data.approveCommands === true));
      }
      // Background jobs: commands the agent left running when its turn ended.
      // Keep the session open until they finish, then let it report results.
      for (let round = 0; round < BACKGROUND_ROUNDS && !live.cancelled; round += 1) {
        if ((str(done?.['stopReason']) ?? 'end_turn') !== 'end_turn') break;
        const jobs = await pendingJobs(live.child?.pid, before);
        if (jobs.length === 0) break;
        const waited = await waitForBackground(jobs, (entry) => { live.events.push('log', entry); }, name, live.stop.signal);
        if (waited === 'aborted' || live.cancelled) break;
        before = await familySnapshot(live.child?.pid);
        done = await turn(jobsFinishedPrompt(jobs, waited));
      }
      const stop = str(done?.['stopReason']) ?? 'end_turn';
      if (live.cancelled) this.finish(live, { status: 'cancelled' });
      else if (stop === 'cancelled') {
        // The agent ended the turn on its own; keep a reason so the planner can
        // say more than "did not finish".
        this.finish(live, { status: 'failed', error: declinedTools > 0
          ? `${name} stopped after a tool was declined.`
          : `${name} cancelled the turn before finishing.` });
      }
      else if (stop === 'refusal') this.finish(live, { status: 'failed', error: `${name} refused the request` });
      else {
        if (stop !== 'end_turn') live.events.push('stderr', `${name} stopped early (${stop}).`);
        this.finish(live, { status: 'succeeded', exitCode: 0 });
      }
    };
    void run().catch((error: unknown) => {
      flush();
      const code = (error as { code?: unknown }).code;
      const text = error instanceof Error ? error.message : String(error);
      const auth = code === -32000 || /auth/i.test(text);
      this.finish(live, live.cancelled ? { status: 'cancelled' }
        : { status: 'failed', error: auth ? `${text}. Sign in with \`${this.spec.loginHint}\` in a terminal.` : text });
    });
  }

  /** Set reasoning effort when the agent advertises an effort option (Kiro: effortLevel). */
  private async selectEffort(live: GatedLive, request: (m: string, p: unknown) => Promise<unknown>, sessionId: string, created: Json, effort: string): Promise<void> {
    const options = Array.isArray(created['configOptions']) ? (created['configOptions'] as unknown[]).map(obj) : [];
    const option = options.find((o) => typeof o?.['id'] === 'string' && /effort|reasoning/i.test(o['id'] as string));
    if (option == null) return; // e.g. OpenCode has no effort setting
    try { await request('session/set_config_option', { sessionId, configId: option['id'], value: effort }); }
    catch (error) { live.events.push('stderr', `${this.config.name} did not accept effort ${effort}: ${error instanceof Error ? error.message : String(error)}`); }
  }

  /** Pin the model through whichever mechanism the agent advertised. */
  private async selectModel(live: GatedLive, request: (m: string, p: unknown) => Promise<unknown>, sessionId: string, created: Json, model: string): Promise<void> {
    const options = Array.isArray(created['configOptions']) ? (created['configOptions'] as unknown[]).map(obj) : [];
    try {
      if (options.some((o) => o?.['id'] === 'model')) await request('session/set_config_option', { sessionId, configId: 'model', value: model });
      else if (obj(created['models']) !== null) await request('session/set_model', { sessionId, modelId: model });
    } catch (error) {
      live.events.push('stderr', `${this.config.name} did not accept model ${model}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

// A2UI (https://a2ui.org) in Conductor: an agent that needs a choice, a
// confirmation or a few details from the user answers with one fenced
// ```a2ui block of A2UI v1.0 messages. The chat draws it with Conductor's own
// controls; pressing a button sends the A2UI `action` back as the user's
// next message, inside a fenced ```a2ui-action block. This module is the
// pure half shared by the renderer, the phone and the prompts.

export const A2UI_BASIC_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';

/** Agent-supplied UI is bounded: a form, not an app. */
export const MAX_A2UI_SOURCE = 64 * 1024;
export const MAX_A2UI_MESSAGES = 50;

export type A2uiParseResult = { ok: true; messages: Record<string, unknown>[] } | { ok: false; error: string };

/** A block holds a JSON array of messages, one message object, or JSON Lines. */
export function parseA2uiSource(source: string): A2uiParseResult {
  const text = source.trim();
  if (text === '') return { ok: false, error: 'The interactive block is empty.' };
  if (text.length > MAX_A2UI_SOURCE) return { ok: false, error: 'The interactive block is too large to show.' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    try {
      parsed = text.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as unknown);
    } catch {
      return { ok: false, error: 'The interactive block is not valid JSON.' };
    }
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  if (list.length === 0) return { ok: false, error: 'The interactive block has no messages.' };
  if (list.length > MAX_A2UI_MESSAGES) return { ok: false, error: 'The interactive block has too many messages.' };
  if (!list.every((m) => m !== null && typeof m === 'object' && !Array.isArray(m))) {
    return { ok: false, error: 'Every A2UI message must be a JSON object.' };
  }
  const messages = repairComponentIds((list as Record<string, unknown>[]).map(repairA2uiMessage));
  return { ok: true, messages: mapComponents(messages, (c, all) => repairButtonAction(repairChecks(repairCalls(repairRequiredFlag(c))), all)) };
}

/** A2UI component ids must be Unicode identifiers (UAX #31), as the reference validator checks. */
const IDENTIFIER = /^[\p{XID_Start}_][\p{XID_Continue}]*$/u;

/** Component properties that hold child ids in the basic catalog. */
const CHILD_KEYS = ['child', 'trigger', 'content'];

function componentsOf(message: Record<string, unknown>): Record<string, unknown>[] {
  const body = (message.createSurface ?? message.updateComponents) as { components?: unknown } | undefined;
  return Array.isArray(body?.components) ? body.components.filter((c): c is Record<string, unknown> => c !== null && typeof c === 'object') : [];
}

/**
 * Agents often write ids like "submit-btn", which A2UI rejects. Such ids are
 * renamed (non-identifier characters become "_") consistently across every
 * message: the component's own id and every child reference to it. Valid
 * ids, surface ids and data paths are untouched.
 */
export function repairComponentIds(messages: Record<string, unknown>[]): Record<string, unknown>[] {
  const all = messages.flatMap(componentsOf);
  const taken = new Set(all.map((c) => c.id).filter((id): id is string => typeof id === 'string' && IDENTIFIER.test(id)));
  const renamed = new Map<string, string>();
  for (const component of all) {
    const id = component.id;
    if (typeof id !== 'string' || id === '' || IDENTIFIER.test(id) || renamed.has(id)) continue;
    let base = id.replace(/[^\p{XID_Continue}]+/gu, '_');
    if (!/^[\p{XID_Start}_]/u.test(base)) base = `_${base}`;
    let next = base;
    for (let n = 2; taken.has(next); n += 1) next = `${base}_${n}`;
    taken.add(next);
    renamed.set(id, next);
  }
  if (renamed.size === 0) return messages;
  const ref = (value: unknown): unknown => (typeof value === 'string' ? renamed.get(value) ?? value : value);
  const fix = (component: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...component, id: ref(component.id) };
    for (const key of CHILD_KEYS) if (key in out) out[key] = ref(out[key]);
    const kids = out.children;
    if (Array.isArray(kids)) out.children = kids.map(ref);
    else if (kids !== null && typeof kids === 'object' && 'componentId' in kids) out.children = { ...kids, componentId: ref((kids as { componentId: unknown }).componentId) };
    if (Array.isArray(out.tabs)) out.tabs = out.tabs.map((tab: unknown) => (tab !== null && typeof tab === 'object' ? { ...tab, child: ref((tab as { child?: unknown }).child) } : tab));
    return out;
  };
  return messages.map((message) => {
    const key = 'createSurface' in message ? 'createSurface' : 'updateComponents' in message ? 'updateComponents' : null;
    if (key === null) return message;
    const body = message[key] as { components?: unknown };
    if (!Array.isArray(body.components)) return message;
    return { ...message, [key]: { ...body, components: body.components.map((c: unknown) => (c !== null && typeof c === 'object' ? fix(c as Record<string, unknown>) : c)) } };
  });
}

/** The message kinds an agent may send in A2UI v1.0. */
const AGENT_MESSAGE_KEYS = ['createSurface', 'updateComponents', 'updateDataModel', 'deleteSurface', 'callRendererFunction', 'agentFunctionResponse'];

/**
 * Agents sometimes flatten a createSurface message, putting surfaceId,
 * catalogId, components and dataModel on the message itself. That shape is
 * unambiguous, so it is wrapped back into createSurface instead of failing.
 */
export function repairA2uiMessage(message: Record<string, unknown>): Record<string, unknown> {
  if (AGENT_MESSAGE_KEYS.some((key) => key in message)) return message;
  if (typeof message.surfaceId !== 'string' || !('catalogId' in message || 'components' in message)) return message;
  const { version, ...surface } = message;
  return { version: version ?? '1.0', createSurface: surface };
}

export interface A2uiActionReply {
  name: string;
  surfaceId: string;
  sourceComponentId: string;
  timestamp: string;
  context: Record<string, unknown>;
  userMessage?: string;
}

const ACTION_FENCE = /\n*```a2ui-action[^\S\r\n]*\r?\n([\s\S]*?)```\s*$/;

/** The user's reply for an A2UI action: a readable line plus the spec's action message. */
export function formatA2uiActionReply(action: A2uiActionReply): string {
  const label = action.userMessage?.trim() || `Chose "${action.name}"`;
  const message = {
    version: '1.0',
    action: {
      name: action.name,
      surfaceId: action.surfaceId,
      sourceComponentId: action.sourceComponentId,
      timestamp: action.timestamp,
      context: action.context,
    },
  };
  return `${label}\n\n\`\`\`a2ui-action\n${JSON.stringify(message)}\n\`\`\``;
}

/** Split a user message into what to show and the attached action, if any. */
export function splitA2uiActionReply(text: string): { display: string; action: A2uiActionReply | null } {
  const match = ACTION_FENCE.exec(text);
  if (match === null) return { display: text, action: null };
  try {
    const parsed = JSON.parse(match[1]!) as { action?: A2uiActionReply };
    if (parsed.action === undefined || typeof parsed.action.name !== 'string') return { display: text, action: null };
    return { display: text.slice(0, match.index).trimEnd(), action: parsed.action };
  } catch {
    return { display: text, action: null };
  }
}

/** Apply `fix` to every component of every createSurface/updateComponents message. */
function mapComponents(
  messages: Record<string, unknown>[],
  fix: (component: Record<string, unknown>, all: Record<string, unknown>[]) => Record<string, unknown>,
): Record<string, unknown>[] {
  const all = messages.flatMap(componentsOf);
  return messages.map((message) => {
    const key = 'createSurface' in message ? 'createSurface' : 'updateComponents' in message ? 'updateComponents' : null;
    if (key === null) return message;
    const body = message[key] as { components?: unknown };
    if (!Array.isArray(body.components)) return message;
    return { ...message, [key]: { ...body, components: body.components.map((c: unknown) => (c !== null && typeof c === 'object' ? fix(c as Record<string, unknown>, all) : c)) } };
  });
}

/**
 * Agents often mark an input `"required": true`, which A2UI does not have:
 * the spec expresses it as a validation check. Such a flag becomes the
 * standard `required` check on the field's own value binding.
 */
export function repairRequiredFlag(component: Record<string, unknown>): Record<string, unknown> {
  if (!('required' in component)) return component;
  const { required, ...rest } = component;
  if (required !== true || !('value' in rest)) return rest;
  const label = typeof rest.label === 'string' && rest.label !== '' ? rest.label : 'This field';
  const checks = Array.isArray(rest['@checks']) ? rest['@checks'] : [];
  return { ...rest, '@checks': [...checks, { condition: { '@call': 'required', args: { value: rest.value } }, message: `${label} is required.` }] };
}

/** Rename v0.9-style `call` to v1.0 `@call` in a function call, at any depth. */
function atCall(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(atCall);
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, atCall(v)] as const);
  const out = Object.fromEntries(entries);
  // Only an object shaped like a function call: a name plus its arguments.
  if (typeof out.call === 'string' && !('@call' in out) && ('args' in out || 'returnType' in out)) {
    const { call, ...rest } = out;
    return { '@call': call, ...rest };
  }
  return out;
}

/**
 * Function calls written the v0.9 way ({"call":"formatString","args":…}) are
 * accepted by the v1.0 schema as plain objects and never evaluated, so a
 * Text would receive the object itself. Every property is rewritten to the
 * v1.0 spelling ({"@call":…}) so the function runs.
 */
export function repairCalls(component: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(component)) out[key] = key === 'id' || key === 'component' ? value : atCall(value);
  return out;
}

/**
 * Validation checks written as `checks` (without the @) or with `call`
 * instead of `@call` are the v0.9 spelling; they are moved to the v1.0 form
 * rather than dropped, so a required field still guards its button.
 */
export function repairChecks(component: Record<string, unknown>): Record<string, unknown> {
  const { checks, ...rest } = component;
  const list = [...(Array.isArray(rest['@checks']) ? rest['@checks'] : []), ...(Array.isArray(checks) ? checks : [])];
  if (list.length === 0) return checks === undefined ? component : rest;
  return { ...rest, '@checks': list.map((check: unknown) => (check !== null && typeof check === 'object' ? { ...check, condition: atCall((check as { condition?: unknown }).condition) } : check)) };
}

/**
 * Every A2UI Button needs an action, but agents leave it off buttons that
 * only open a Modal (the modal handles that click). Give such a button an
 * event named after it; for a modal trigger the modal swallows the click.
 */
export function repairButtonAction(component: Record<string, unknown>, all: Record<string, unknown>[]): Record<string, unknown> {
  if (component.component !== 'Button' || 'action' in component) return component;
  const modal = all.find((c) => c.component === 'Modal' && c.trigger === component.id);
  const name = modal !== undefined ? `open_${String(modal.id)}` : String(component.id);
  return { ...component, action: { event: { name } } };
}

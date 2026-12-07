// Binary-safe JSON codec for RPC payloads crossing the HTTP boundary between
// a local Conductor app and a remote headless Conductor host. Preserves
// Uint8Array / Buffer values (used by attachment uploads and file bytes).

const U8_MARKER = '__conductorU8';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

export function encodeRpcValue(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return { [U8_MARKER]: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
  }
  if (Array.isArray(value)) return value.map(encodeRpcValue);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined && !FORBIDDEN_KEYS.has(k)) {
        Object.defineProperty(out, k, { value: encodeRpcValue(v), enumerable: true, writable: true, configurable: true });
      }
    }
    return out;
  }
  return value;
}

export function decodeRpcValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeRpcValue);
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === U8_MARKER && typeof value[U8_MARKER] === 'string') {
      return new Uint8Array(Buffer.from(value[U8_MARKER], 'base64'));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      Object.defineProperty(out, k, { value: decodeRpcValue(v), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  return value;
}

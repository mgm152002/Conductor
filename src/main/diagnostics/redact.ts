// Redaction for diagnostics bundles. Stricter than the IPC redaction: a
// bundle leaves the machine (attached to a support request), so anything
// under a key that names a credential, every email address, and every value
// shaped like a token is removed.

export const REDACTED = '[redacted]';

const SENSITIVE_KEY = /token|secret|key|password|passwd|authorization|cookie|credential|email/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const TOKEN_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, // OpenAI / Anthropic / Stripe style
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?-----END [^-\r\n]*PRIVATE KEY-----/g,
  /\b(?:[A-Z][A-Z0-9_]*_)?(?:API_KEY|TOKEN|SECRET|PASSWORD)\s*=\s*[^\s"']+/g,
];

/** A whole value that looks like a credential: long, no spaces, mixing letters and digits. */
function looksLikeToken(value: string): boolean {
  const v = value.trim();
  if (v.length < 32 || /\s/.test(v) || v.startsWith('/')) return false;
  if (/^[0-9a-f-]{36}$/i.test(v)) return false; // UUIDs are ids, not secrets
  return /^[A-Za-z0-9._~+/=-]+$/.test(v) && /[A-Za-z]/.test(v) && /\d/.test(v);
}

export function redactText(text: string): string {
  if (looksLikeToken(text)) return REDACTED;
  let out = text;
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, REDACTED);
  return out.replace(EMAIL, REDACTED);
}

/** Deep copy of `value` with credentials, emails and token-like values replaced. Pure. */
export function redactDiagnostics(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return typeof value === 'function' || typeof value === 'symbol' ? undefined : value;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactDiagnostics(item, seen));
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const safeKey = redactText(key);
    out[safeKey] = SENSITIVE_KEY.test(key) && child !== null && child !== undefined && typeof child !== 'boolean' ? REDACTED : redactDiagnostics(child, seen);
  }
  return out;
}

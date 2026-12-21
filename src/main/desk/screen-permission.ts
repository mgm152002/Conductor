import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { appBundlePath } from '../domain/update-service';

export const SCREEN_RECORDING_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

const BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const execFileAsync = promisify(execFile);

/** Reads CFBundleIdentifier from the enclosing macOS .app bundle's Info.plist. */
export function readBundleIdentifier(
  execPath: string,
  fallback?: string,
  readText: (path: string) => string = (p) => readFileSync(p, 'utf8'),
): string | undefined {
  const bundle = appBundlePath(execPath);
  if (bundle) {
    try {
      const plist = readText(join(bundle, 'Contents', 'Info.plist'));
      const match = /<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>\s*([^<\s]+)\s*<\/string>/.exec(plist);
      if (match?.[1] && BUNDLE_ID_RE.test(match[1])) return match[1];
    } catch {
      // Fall back below if Info.plist is unavailable or binary-encoded.
    }
  }
  return fallback && BUNDLE_ID_RE.test(fallback) ? fallback : undefined;
}

export interface ResetPermissionResult {
  reset: boolean;
  bundleId?: string;
  error?: string;
}

/**
 * Clears a stale macOS Screen Recording TCC entry for the given bundle ID so
 * System Settings can record the current ad-hoc build's code signature.
 */
export async function resetScreenCapturePermission(
  bundleId: string | undefined,
  run: (file: string, args: string[], options: { timeout: number }) => Promise<unknown> = execFileAsync,
): Promise<ResetPermissionResult> {
  if (!bundleId || !BUNDLE_ID_RE.test(bundleId)) {
    return { reset: false, error: 'Could not determine the macOS bundle identifier for this app.' };
  }
  try {
    await run('/usr/bin/tccutil', ['reset', 'ScreenCapture', bundleId], { timeout: 5000 });
    return { reset: true, bundleId };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { reset: false, bundleId, error: detail };
  }
}

export function formatScreenRecordingDeniedError(status: string, detail?: string): string {
  const base =
    `Screen Recording permission is ${status}. ` +
    'If Conductor is already toggled on in System Settings after an update or rebuild, ' +
    'macOS is holding a stale build signature — reset the entry, re-enable Conductor in ' +
    'System Settings → Privacy & Security → Screen & System Audio Recording, then relaunch Conductor.';
  return detail ? `${base} (${detail})` : base;
}

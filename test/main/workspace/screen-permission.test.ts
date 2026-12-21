import { describe, expect, it, vi } from 'vitest';
import {
  formatScreenRecordingDeniedError,
  readBundleIdentifier,
  resetScreenCapturePermission,
} from '@main/desk/screen-permission';

describe('screen-permission helpers', () => {
  it('reads CFBundleIdentifier from the enclosing .app Info.plist', () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key>
  <string>com.conductor.app</string>
</dict></plist>`;
    const readText = vi.fn(() => plist);
    expect(readBundleIdentifier('/Applications/Conductor.app/Contents/MacOS/Conductor', undefined, readText)).toBe('com.conductor.app');
    expect(readText).toHaveBeenCalledWith('/Applications/Conductor.app/Contents/Info.plist');
  });

  it('falls back when outside an app bundle or Info.plist cannot be read', () => {
    const failingRead = vi.fn(() => { throw new Error('ENOENT'); });
    expect(readBundleIdentifier('/Applications/Conductor.app/Contents/MacOS/Conductor', 'com.conductor.app', failingRead)).toBe('com.conductor.app');
    expect(readBundleIdentifier('/usr/local/bin/node', undefined, failingRead)).toBeUndefined();
    expect(readBundleIdentifier('/usr/local/bin/node', 'bad id with spaces', failingRead)).toBeUndefined();
  });

  it('invokes tccutil reset ScreenCapture for a valid bundle id', async () => {
    const run = vi.fn(async () => ({ stdout: '', stderr: '' }));
    const result = await resetScreenCapturePermission('com.conductor.app', run);
    expect(result).toEqual({ reset: true, bundleId: 'com.conductor.app' });
    expect(run).toHaveBeenCalledWith('/usr/bin/tccutil', ['reset', 'ScreenCapture', 'com.conductor.app'], { timeout: 5000 });
  });

  it('rejects invalid or missing bundle identifiers without running tccutil', async () => {
    const run = vi.fn(async () => ({}));
    expect(await resetScreenCapturePermission(undefined, run)).toMatchObject({ reset: false });
    expect(await resetScreenCapturePermission('com.conductor.app; rm -rf /', run)).toMatchObject({ reset: false });
    expect(run).not.toHaveBeenCalled();
  });

  it('surfaces tccutil errors cleanly', async () => {
    const run = vi.fn(async () => { throw new Error('tccutil failed'); });
    const result = await resetScreenCapturePermission('com.conductor.app', run);
    expect(result).toEqual({ reset: false, bundleId: 'com.conductor.app', error: 'tccutil failed' });
  });

  it('formats denied errors with stale-signature guidance and optional detail', () => {
    const msg = formatScreenRecordingDeniedError('denied', 'Failed to get sources.');
    expect(msg).toContain('Screen Recording permission is denied.');
    expect(msg).toContain('stale build signature');
    expect(msg).toContain('(Failed to get sources.)');
  });
});

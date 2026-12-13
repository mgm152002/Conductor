// The macOS prebuilt PTY helper ships without its executable bit on npm.
import { chmodSync, existsSync } from 'node:fs';
if (process.platform === 'darwin') {
  const helper = new URL('../node_modules/node-pty/prebuilds/darwin-' + process.arch + '/spawn-helper', import.meta.url);
  if (existsSync(helper)) chmodSync(helper, 0o755);
}

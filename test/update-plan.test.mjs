import assert from 'node:assert/strict';
import { test } from 'node:test';
import { components } from '../scripts/update-plan.mjs';

test('selects the components that depend on changed sources', () => {
  assert.deepEqual(components(['src/renderer/App.tsx', 'README.md']), ['renderer']);
  assert.deepEqual(components(['src/main/headless.ts']), ['main']);
  assert.deepEqual(components(['src/renderer/lib/threads.ts']), ['main', 'renderer']);
  assert.deepEqual(components(['src/preload/index.ts']), ['preload']);
  assert.deepEqual(components(['src/shared/domain.ts']), ['main', 'preload', 'renderer']);
});

test('forces a full release even when an eligible file is also present', () => {
  for (const file of ['src/main/db/migrations/index.ts', 'src/main/updates/runtime.ts',
    'electron-builder.yml', 'electron.vite.config.ts', 'services/mem0/Dockerfile', 'scripts/install-launchers.mjs']) {
    assert.equal(components(['src/shared/domain.ts', file]), null);
  }
});

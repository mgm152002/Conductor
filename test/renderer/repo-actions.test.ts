import { describe, expect, it } from 'vitest';
import { mergeActions } from '../../src/renderer/components/desk/repo-actions';

describe('project actions', () => {
  it('lets local actions override repo actions by name and keeps the repo origin visible', () => {
    const merged = mergeActions(
      [{ name: 'Dev', command: 'npm run dev', preview: 'http://localhost:3000' }, { name: 'Test', command: 'npm test', hotkey: 'Mod+Shift+t' }],
      [{ name: 'test', command: 'npx vitest', port: '' }, { name: 'Lint', command: 'npm run lint', port: '' }],
    );
    expect(merged).toEqual([
      { name: 'Dev', command: 'npm run dev', port: '3000', repo: true, preview: 'http://localhost:3000' },
      { name: 'test', command: 'npx vitest', port: '', overridden: true, hotkey: 'Mod+Shift+t' },
      { name: 'Lint', command: 'npm run lint', port: '' },
    ]);
  });
});

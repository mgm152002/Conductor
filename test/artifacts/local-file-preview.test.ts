import { mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localPathFrom, previewLocalFile } from '@main/artifacts/local-file-preview';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'conductor-local-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('localPathFrom', () => {
  it('decodes file URLs, expands ~ and drops line anchors', () => {
    expect(localPathFrom('file:///Users/me/a%20b.md')).toBe('/Users/me/a b.md');
    expect(localPathFrom('~/notes/x.md')).toBe(join(homedir(), 'notes/x.md'));
    expect(localPathFrom('/tmp/x.ts#L12')).toBe('/tmp/x.ts');
    expect(localPathFrom('notes/x.md')).toBeNull();
    expect(localPathFrom('https://example.com/x.md')).toBeNull();
  });
});

describe('previewLocalFile', () => {
  it('renders a Markdown file from a file:// link', async () => {
    const file = join(dir, 'learning proposal.md');
    writeFileSync(file, '# Proposal\n\n- one');
    const preview = await previewLocalFile(`file://${encodeURI(file)}`);
    expect(preview.fileName).toBe('learning proposal.md');
    expect(preview.format).toBe('markdown');
  });

  it('refuses folders, missing files and files outside home/temp', async () => {
    mkdirSync(join(dir, 'sub'));
    await expect(previewLocalFile(join(dir, 'sub'))).rejects.toThrow(/not a file/);
    await expect(previewLocalFile(join(dir, 'missing.md'))).rejects.toThrow(/no longer exists/);
    await expect(previewLocalFile('/etc/hosts')).rejects.toThrow(/home folder/);
    symlinkSync('/etc/hosts', join(dir, 'link.md'));
    await expect(previewLocalFile(join(dir, 'link.md'))).rejects.toThrow(/home folder/);
  });
});

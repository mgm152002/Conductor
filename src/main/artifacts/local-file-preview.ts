import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, sep } from 'node:path';
import { MAX_VIEWABLE_BYTES, type FilePreview } from '@shared/file-preview';
import { previewFile } from './file-preview';

// A reply that links a file on this Mac (an agent writes `[plan.md](file:///…)`
// or a bare absolute path) opens it in the in-app viewer when the user clicks.
// Only the rendered preview crosses IPC, and only for a regular file under the
// user's home folder or the temp folder.

function allowedRoots(): string[] {
  return [homedir(), tmpdir(), '/tmp', '/private/tmp', '/private/var/folders'];
}

/** `file:///a%20b.md` or `/a b.md` → `/a b.md`; anything else → null. */
export function localPathFrom(target: string): string | null {
  let path = target.trim();
  if (/^file:/i.test(path)) {
    try { path = decodeURIComponent(new URL(path).pathname); } catch { return null; }
  } else if (path.startsWith('~/')) {
    path = `${homedir()}${path.slice(1)}`;
  }
  // Drop a trailing #L12 / :12 line anchor an agent adds.
  path = path.replace(/#L?\d+(?:-L?\d+)?$/i, '');
  return isAbsolute(path) && !path.includes('\0') ? path : null;
}

async function within(path: string): Promise<boolean> {
  for (const root of allowedRoots()) {
    let real: string;
    try { real = await realpath(root); } catch { continue; }
    if (path === real || path.startsWith(real.endsWith(sep) ? real : `${real}${sep}`)) return true;
  }
  return false;
}

export async function previewLocalFile(target: string): Promise<FilePreview & { fileName: string }> {
  const path = localPathFrom(target);
  if (path === null) throw new Error('This link is not a file on this Mac.');
  let real: string;
  try { real = await realpath(path); } catch { throw new Error(`${basename(path)} no longer exists.`); }
  if (!(await within(real))) throw new Error('Only files in your home folder can be opened here.');
  const info = await stat(real);
  if (!info.isFile()) throw new Error(`${basename(real)} is not a file.`);
  const fileName = basename(real);
  if (info.size > MAX_VIEWABLE_BYTES) throw new Error(`${fileName} is too large to open here.`);
  return { ...(await previewFile(fileName, await readFile(real))), fileName };
}

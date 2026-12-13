import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const pkg = file => JSON.parse(readFileSync(file, 'utf8'));

function withoutVersion(json) {
  delete json.version;
  if (json.packages?.['']) delete json.packages[''].version;
  return JSON.stringify(json);
}

// Compare to the last installer, never the previous patch. A user can skip
// any number of patches without missing files or carrying a reverted change.
export function components(paths) {
  const changed = new Set();
  for (const path of paths) {
    if (/^(test\/|site\/|README\.md$|\.agents\/)/.test(path)) continue;
    if (/^src\/main\/(updates|db)\//.test(path)) return null;
    if (/^src\/shared\//.test(path)) {
      for (const name of ['main', 'preload', 'renderer']) changed.add(name);
      continue;
    }
    // The headless phone API also imports timeline and thread helpers.
    if (path.startsWith('src/renderer/lib/')) changed.add('main');
    const part = /^src\/(main|preload|renderer)\//.exec(path)?.[1];
    if (!part) return null;
    changed.add(part);
  }
  return [...changed];
}

export function plan(tag, version) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) return null;
  const order = version.localeCompare(tag.slice(1), 'en', { numeric: true });
  if (order < 0 || (order === 0 && process.env.GITHUB_REF_TYPE === 'tag')) return null;
  git('merge-base', '--is-ancestor', tag, 'HEAD');
  for (const file of ['package.json', 'package-lock.json']) {
    if (withoutVersion(pkg(file)) !== withoutVersion(JSON.parse(git('show', tag + ':' + file)))) return null;
  }
  const paths = git('diff', '--no-renames', '--name-only', '-z', tag, 'HEAD')
    .split('\0').filter(p => p && !['package.json', 'package-lock.json'].includes(p));
  return components(paths);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version } = pkg('package.json');
  const tag = process.env.GITHUB_REF_NAME;
  if (process.env.GITHUB_REF_TYPE === 'tag' && tag !== 'v' + version) throw Error('Tag must match package version');
  let parts = null;
  let base = '';
  if (process.env.GITHUB_EVENT_NAME === 'push') {
    try {
      const latest = JSON.parse(execFileSync('gh', ['api', 'repos/{owner}/{repo}/releases/latest'], { encoding: 'utf8' }));
      if (latest.assets.some(a => a.name === 'Conductor-runtime-v1.json')) {
        base = latest.tag_name.slice(1);
        parts = plan(latest.tag_name, version);
      }
    } catch (error) { console.warn('Unable to confirm compatibility. Building full installer.', error.message); }
  }
  const result = `kind=${parts ? 'patch' : 'full'}\nbase=${base}\nparts=${parts?.join(',') ?? ''}\n`;
  console.log(result);
  appendFileSync(process.env.GITHUB_OUTPUT, result);
}

import { resolveConfig } from 'electron-vite';
import { build } from 'vite';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const version = JSON.parse(readFileSync('package.json')).version;
const base = process.env.UPDATE_BASE;
if (!/^\d+\.\d+\.\d+$/.test(base ?? '')) throw Error('Missing update base');
process.env.NODE_ENV_ELECTRON_VITE = 'production';
const { config } = await resolveConfig({}, 'build', 'production');
const files = {};
for (const part of ['main', 'preload', 'renderer']) {
  if (!process.env.UPDATE_PARTS.split(',').includes(part)) continue;
  await build(config[part]);
  for (const item of readdirSync('out/' + part, { recursive: true, withFileTypes: true })) {
    if (item.isFile()) {
      const path = item.parentPath + '/' + item.name;
      files[path.slice('out/'.length)] = readFileSync(path).toString('base64');
    }
  }
}
mkdirSync('release', { recursive: true });
for (const target of ['desktop', 'cloud']) {
  const selected = Object.fromEntries(Object.entries(files).filter(([path]) => target === 'desktop'
    ? path !== 'main/headless.js'
    : path.startsWith('main/') && path !== 'main/index.js'));
  const body = gzipSync(JSON.stringify({ version, base, target, files: selected }), { level: 9 });
  if (body.length + 64 > 64 * 1024 * 1024) throw Error('Patch too large. Build a full installer.');
  writeFileSync(`release/Conductor-${version}-${target}-from-${base}.gz`, body);
}

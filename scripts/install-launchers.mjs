// Keep the launchers independent of the application chunks they verify.
// They use only Node builtins (plus Electron on desktop).
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

for (const name of ['payload', 'runtime', 'public-key', 'desktop', 'cloud']) {
  const source = readFileSync(`src/main/updates/${name}.ts`, 'utf8');
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  const entry = name === 'desktop' ? 'index' : name === 'cloud' ? 'headless' : name;
  if (entry !== name) renameSync(`out/main/${entry}.js`, `out/main/${name}-entry.js`);
  writeFileSync(`out/main/${entry}.js`, result.outputText);
}

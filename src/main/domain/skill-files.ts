import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { WorkingStyleSkillView } from '@shared/working-style';

// Saved skills as real skill files in every CLI's own skill folder, so each
// CLI finds them by name the way it finds any other skill. Conductor owns only
// the folders it marks; a folder the user wrote is never touched, even when
// its name collides.

/** Marks a skill folder as written (and removable) by Conductor. */
const MARKER = '.conductor-skill';

/**
 * Each supported CLI's user-level skill folder. A CLI's folder is used only
 * when its config folder exists (it is installed), so Conductor does not
 * create folders for CLIs the user never set up. ~/.agents/skills is the
 * shared folder (Codex reads it; Command Code and OpenCode also do), so it is
 * always written.
 */
export function defaultSkillRoots(home = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const config = env['XDG_CONFIG_HOME'] ?? join(home, '.config');
  const perCli: Array<{ installed: string; skills: string }> = [
    { installed: join(home, '.claude'), skills: join(home, '.claude', 'skills') }, // Claude Code
    { installed: join(home, '.gemini'), skills: join(home, '.gemini', 'config', 'skills') }, // Antigravity
    { installed: join(config, 'opencode'), skills: join(config, 'opencode', 'skills') }, // OpenCode
    { installed: join(home, '.kiro'), skills: join(home, '.kiro', 'skills') }, // Kiro
    { installed: join(home, '.commandcode'), skills: join(home, '.commandcode', 'skills') }, // Command Code
  ];
  return [
    join(home, '.agents', 'skills'), // Codex, and shared by other CLIs
    ...perCli.filter((cli) => existsSync(cli.installed)).map((cli) => cli.skills),
  ];
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
}

// "this skills name is council", "call it deep-review", "named council"
const STATED_NAME = /\b(?:skill'?s?\s+name\s+is|name\s+(?:it|this(?:\s+skill)?)|call\s+(?:it|this(?:\s+skill)?)|named)\s*:?\s*["'`]?([a-z0-9][a-z0-9_-]{0,63})/i;

/** The folder/skill name: the one the user stated in the text, else a slug of the title. */
export function skillFileName(skill: Pick<WorkingStyleSkillView, 'name' | 'preference'>): string {
  const stated = STATED_NAME.exec(skill.preference)?.[1];
  return slug(stated ?? '') || slug(skill.name) || 'skill';
}

function skillMarkdown(name: string, skill: WorkingStyleSkillView): string {
  const preference = skill.preference.trim();
  // A JSON string is a valid YAML double-quoted scalar.
  const description = JSON.stringify(preference.replace(/\s+/g, ' '));
  return [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    '---',
    '',
    `# ${skill.name}`,
    '',
    preference,
    '',
    '<!-- Saved in Conductor (Learning). Conductor rewrites this file; edit the skill there. -->',
    '',
  ].join('\n');
}

/**
 * Make each root hold exactly the enabled global skills Conductor saved:
 * write new or changed ones, remove Conductor's folders for skills that are
 * gone or turned off. Project skills stay prompt-only, since these roots are
 * shared by every project.
 */
export function syncSkillFiles(skills: readonly WorkingStyleSkillView[], roots: readonly string[] = defaultSkillRoots()): void {
  const desired = new Map<string, string>();
  for (const skill of skills) {
    if (!skill.enabled || skill.scope !== 'global') continue;
    const base = skillFileName(skill);
    let name = base;
    for (let n = 2; desired.has(name); n += 1) name = `${base}-${n}`;
    desired.set(name, skillMarkdown(name, skill));
  }
  for (const root of roots) {
    mkdirSync(root, { recursive: true });
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && !desired.has(entry.name) && existsSync(join(root, entry.name, MARKER))) {
        rmSync(join(root, entry.name), { recursive: true, force: true });
      }
    }
    for (const [name, content] of desired) {
      const dir = join(root, name);
      if (existsSync(dir) && !existsSync(join(dir, MARKER))) continue; // the user's own skill
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'SKILL.md');
      if (existsSync(file) && readFileSync(file, 'utf8') === content) continue;
      writeFileSync(join(dir, MARKER), 'Written by Conductor from a saved skill.\n');
      writeFileSync(file, content);
    }
  }
}

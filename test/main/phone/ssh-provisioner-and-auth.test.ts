import { describe, expect, it } from 'vitest';
import { buildSshArgs, cliInstallScript, isAsarPath } from '@main/remote-conductor/ssh-provisioner';
import {
  extractAuthUrl,
  extractCallbackPort,
  extractDeviceCode,
  stripAnsi,
} from '@main/remote-conductor/remote-cli-auth';

describe('SSH provisioner helpers', () => {
  it('builds safe BatchMode ssh args with optional port and identity key', () => {
    const args = buildSshArgs({ sshHost: 'ubuntu@10.0.0.5', sshPort: 2222, sshKeyPath: '~/.ssh/id_ed25519' }, ['-T']);
    expect(args).toContain('BatchMode=yes');
    expect(args).toContain('-T');
    expect(args).toContain('-p');
    expect(args).toContain('2222');
    expect(args).toContain('-i');
    expect(args).toContain('~/.ssh/id_ed25519');
    expect(args.at(-2)).toBe('--');
    expect(args.at(-1)).toBe('ubuntu@10.0.0.5');
  });

  it('rejects option-like SSH hostnames', () => {
    expect(() => buildSshArgs({ sshHost: '-oProxyCommand=bad' })).toThrow();
  });

  it('produces cross-platform CLI install scripts for Linux and macOS', () => {
    expect(cliInstallScript('codex', 'Linux')).toContain('@openai/codex');
    expect(cliInstallScript('claude-code', 'Linux')).toContain('@anthropic-ai/claude-code');
    expect(cliInstallScript('opencode', 'Darwin')).toContain('opencode-ai');
    expect(cliInstallScript('antigravity', 'Darwin')).toContain('brew install --cask antigravity-cli');
    expect(cliInstallScript('antigravity', 'Linux')).toContain('https://antigravity.google/cli/install.sh');
    expect(cliInstallScript('kiro', 'Linux')).toContain('cli.kiro.dev/install');
  });

  it('detects packaged Electron .asar paths so bundle upload stages them first', () => {
    expect(isAsarPath('/Applications/Conductor.app/Contents/Resources/app.asar')).toBe(true);
    expect(isAsarPath('/Applications/Conductor.app/Contents/Resources/app.asar/out/main')).toBe(true);
    expect(isAsarPath('C:\\Program Files\\Conductor\\resources\\app.asar')).toBe(true);
    expect(isAsarPath('/Users/manoj/Desktop/Conductor-repo')).toBe(false);
    expect(isAsarPath('/Users/manoj/Desktop/Conductor-repo/app.asar.unpacked')).toBe(false);
  });
});

describe('remote CLI auth output parsers', () => {
  it('strips ANSI sequences and extracts OAuth URL, localhost callback port, and device code', () => {
    const sample = '\u001b[32mOpen:\u001b[0m https://auth.openai.com/oauth/authorize?client_id=abc&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback\nEnter code: WXYZ-4829\n';
    expect(stripAnsi(sample)).not.toContain('\u001b[');
    expect(extractAuthUrl(sample)).toBe('https://auth.openai.com/oauth/authorize?client_id=abc&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback');
    expect(extractCallbackPort(sample)).toBe(1455);
    expect(extractDeviceCode(sample)).toBe('WXYZ-4829');
  });

  it('extracts raw 127.0.0.1 callback ports too', () => {
    expect(extractCallbackPort('Listening on http://127.0.0.1:8765/callback')).toBe(8765);
    expect(extractCallbackPort('No port here')).toBeUndefined();
  });

  it('prefers CONDUCTOR_AUTH_URL and splits glued URLs without duplicating query params', () => {
    const wrapped = 'noise https://short.example\nCONDUCTOR_AUTH_URL=https://accounts.google.com/o/oauth2/v2/auth?client_id=123&redirect_uri=http%3A%2F%2Flocalhost%3A4321%2Fcb\n';
    expect(extractAuthUrl(wrapped)).toBe('https://accounts.google.com/o/oauth2/v2/auth?client_id=123&redirect_uri=http%3A%2F%2Flocalhost%3A4321%2Fcb');
    expect(extractCallbackPort(wrapped)).toBe(4321);

    const glued = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=123https://accounts.google.com/o/oauth2/v2/auth?client_id=123';
    expect(extractAuthUrl(glued)).toBe('https://accounts.google.com/o/oauth2/v2/auth?client_id=123');
  });
});

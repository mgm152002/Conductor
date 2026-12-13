import { describe, expect, it } from 'vitest';
import {
  CONVERSATION_SCHEMAS, PROMPT_LINK_LIMITS, dictationPrompt, parsePromptLink, parseSessionCommand, promptLinkFromArgv, promptLinkUrl,
  sessionCommandsFor, validTranscriptionEndpoint,
} from '@shared/conversation';

describe('prompt links', () => {
  it('parses text, project, model and pr', () => {
    expect(parsePromptLink('conductor://prompt?text=Fix%20the%20build&project=Web&model=codex%2Fgpt-5&pr=42')).toEqual({
      text: 'Fix the build', project: 'Web', model: 'codex/gpt-5', pr: 42,
    });
    expect(parsePromptLink('conductor://prompt/?text=hi')).toEqual({ text: 'hi' });
  });

  it('round-trips through promptLinkUrl', () => {
    const link = { text: 'Line one\nLine two & more', project: 'My project', model: 'claude', pr: 7 };
    const url = promptLinkUrl(link);
    expect(url.startsWith('conductor://prompt?')).toBe(true);
    expect(url).not.toContain('+');
    expect(parsePromptLink(url)).toEqual(link);
  });

  it('rejects other hosts, schemes, unknown or repeated params and missing text', () => {
    for (const bad of [
      'https://prompt?text=x', 'conductor://thread/abc', 'conductor://prompt?text=', 'conductor://prompt?text=x&run=1',
      'conductor://prompt?text=a&text=b', 'conductor://user:pw@prompt?text=x', 'not a url',
    ]) expect(parsePromptLink(bad)).toBeNull();
  });

  it('validates and limits each value', () => {
    expect(parsePromptLink(`conductor://prompt?text=${'a'.repeat(PROMPT_LINK_LIMITS.text + 1)}`)).toBeNull();
    expect(parsePromptLink(`conductor://prompt?text=x&project=${'p'.repeat(PROMPT_LINK_LIMITS.project + 1)}`)).toBeNull();
    expect(parsePromptLink('conductor://prompt?text=x&model=rm%20-rf')).toBeNull();
    expect(parsePromptLink('conductor://prompt?text=x&pr=0')).toBeNull();
    expect(parsePromptLink('conductor://prompt?text=x&pr=12abc')).toBeNull();
    expect(parsePromptLink('conductor://prompt?text=x&project=a%0Ab')).toBeNull();
    // Control characters in the text are dropped; newlines are kept.
    expect(parsePromptLink('conductor://prompt?text=a%07b%0D%0Ac')?.text).toBe('ab\nc');
    expect(parsePromptLink(`conductor://prompt?text=${'x'.repeat(PROMPT_LINK_LIMITS.url)}`)).toBeNull();
  });

  it('finds the link in a second instance argv', () => {
    expect(promptLinkFromArgv(['/Applications/Conductor.app', '--flag', 'conductor://prompt?text=x'])).toBe('conductor://prompt?text=x');
    expect(promptLinkFromArgv(['conductor://thread/1'])).toBeUndefined();
  });
});

describe('session commands', () => {
  it('offers restart only for local agents', () => {
    expect(sessionCommandsFor(undefined)).toEqual([]);
    expect(sessionCommandsFor({ id: 'codex', remote: false }).map((c) => c.name)).toEqual(['compact', 'clear', 'restart']);
    expect(sessionCommandsFor({ id: 'remote:box', remote: true }).map((c) => c.name)).toEqual(['compact', 'clear']);
    expect(sessionCommandsFor({ id: 'codex' }).every((c) => c.description.length > 0)).toBe(true);
  });

  it('recognises a command typed alone', () => {
    expect(parseSessionCommand('/compact')).toBe('compact');
    expect(parseSessionCommand('  /clear  ')).toBe('clear');
    expect(parseSessionCommand('/restart now')).toBeUndefined();
    expect(parseSessionCommand('please /clear')).toBeUndefined();
  });

  it('requires confirmation to restore files on rewind', () => {
    const base = { taskId: '00000000-0000-4000-8000-000000000000', objective: 'x' };
    expect(CONVERSATION_SCHEMAS['task.rewind'].safeParse({ ...base, restoreFiles: true }).success).toBe(false);
    expect(CONVERSATION_SCHEMAS['task.rewind'].safeParse({ ...base, restoreFiles: true, confirmed: true }).success).toBe(true);
    expect(CONVERSATION_SCHEMAS['task.rewind'].safeParse({ ...base, restoreFiles: false }).success).toBe(true);
  });
});

describe('dictation helpers', () => {
  it('accepts https endpoints and local http only', () => {
    expect(validTranscriptionEndpoint('https://api.openai.com/v1/audio/transcriptions')).toBe(true);
    expect(validTranscriptionEndpoint('http://localhost:8080/v1/audio/transcriptions')).toBe(true);
    expect(validTranscriptionEndpoint('http://127.0.0.1/inference')).toBe(true);
    expect(validTranscriptionEndpoint('http://example.com/v1/audio/transcriptions')).toBe(false);
    expect(validTranscriptionEndpoint('https://user:key@example.com/')).toBe(false);
    expect(validTranscriptionEndpoint('file:///etc/passwd')).toBe(false);
  });

  it('builds a bounded prompt from the custom words', () => {
    expect(dictationPrompt(['Conductor', ' Kiro ', 'Conductor', ''])).toBe('Conductor, Kiro');
    expect(dictationPrompt(Array.from({ length: 200 }, (_, i) => `word${i}`.padEnd(30, 'x'))).length).toBeLessThanOrEqual(800);
  });
});

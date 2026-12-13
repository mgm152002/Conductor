import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { joinMarkdownLines, tokenizeInline, tokenizeMarkdown, type MarkdownSegment } from '../../src/renderer/components/chat/markdown-highlight';
import { LiveMarkdownLayer } from '../../src/renderer/components/chat/LiveMarkdownLayer';

const styled = (segments: MarkdownSegment[]): [string, string][] => segments.map((s) => [s.text, s.styles.join('+')]);

describe('live Markdown tokenizer', () => {
  it('reproduces the draft exactly, character for character', () => {
    const drafts = [
      '',
      '\n',
      'plain text',
      '# Title\n\nSome **bold** and *it* and `code`.\n> quote\n- item\n1. one\n```ts\nconst a = 1;\n```\n',
      'unclosed **bold and `tick and [link](',
      '***\n~~~\nfenced ~~~ still\n~~~\n  - [x] done\n> > nested',
      'emoji 🎉 **wörds** _ünder_ https://example.com/a?b=c.',
    ];
    for (const draft of drafts) expect(joinMarkdownLines(tokenizeMarkdown(draft))).toBe(draft);
  });

  it('styles headings and mutes their markers', () => {
    const [line] = tokenizeMarkdown('## Plan **now**');
    expect(styled(line!)).toEqual([
      ['##', 'heading+syntax'], [' Plan ', 'heading'], ['**', 'heading+syntax'], ['now', 'heading+bold'], ['**', 'heading+syntax'],
    ]);
  });

  it('styles bold, italic, strike, inline code and links inline', () => {
    expect(styled(tokenizeInline('a **b** *c* _d_ ~~e~~ `f` [g](h)'))).toEqual([
      ['a ', ''], ['**', 'syntax'], ['b', 'bold'], ['**', 'syntax'], [' ', ''],
      ['*', 'syntax'], ['c', 'italic'], ['*', 'syntax'], [' ', ''],
      ['_', 'syntax'], ['d', 'italic'], ['_', 'syntax'], [' ', ''],
      ['~~', 'syntax'], ['e', 'strike'], ['~~', 'syntax'], [' ', ''],
      ['`', 'syntax'], ['f', 'code'], ['`', 'syntax'], [' ', ''],
      ['[', 'syntax'], ['g', 'link'], ['](', 'syntax'], ['h', 'syntax+url'], [')', 'syntax'],
    ]);
  });

  it('leaves Markdown-looking text that is not Markdown alone', () => {
    expect(styled(tokenizeInline('snake_case_name and 2 * 3 * 4 and ** loose **'))).toEqual([
      ['snake_case_name and 2 * 3 * 4 and ** loose **', ''],
    ]);
    // Markdown inside a code span is code.
    expect(styled(tokenizeInline('`**not bold**`'))).toEqual([['`', 'syntax'], ['**not bold**', 'code'], ['`', 'syntax']]);
  });

  it('marks bare URLs as links without swallowing trailing punctuation', () => {
    expect(styled(tokenizeInline('see https://example.com/x.'))).toEqual([['see ', ''], ['https://example.com/x', 'link'], ['.', '']]);
  });

  it('styles fenced code blocks until the matching fence, ignoring Markdown inside', () => {
    const lines = tokenizeMarkdown('```js\n# not a heading **x**\n```\n# heading');
    expect(lines.map(styled)).toEqual([
      [['```js', 'fence+syntax']],
      [['# not a heading **x**', 'fence']],
      [['```', 'fence+syntax']],
      [['#', 'heading+syntax'], [' heading', 'heading']],
    ]);
    // An unclosed fence styles the rest of the draft as code.
    expect(tokenizeMarkdown('~~~\nstill code').map(styled)).toEqual([[['~~~', 'fence+syntax']], [['still code', 'fence']]]);
  });

  it('styles quotes, list markers and task checkboxes', () => {
    expect(tokenizeMarkdown('> said *so*').map(styled)).toEqual([[['> ', 'quote+syntax'], ['said ', 'quote'], ['*', 'quote+syntax'], ['so', 'quote+italic'], ['*', 'quote+syntax']]]);
    expect(tokenizeMarkdown('  - [ ] todo').map(styled)).toEqual([[['  ', ''], ['-', 'list'], [' ', ''], ['[ ]', 'syntax'], [' todo', '']]]);
    expect(tokenizeMarkdown('12. step').map(styled)).toEqual([[['12.', 'list'], [' step', '']]]);
    expect(tokenizeMarkdown('---').map(styled)).toEqual([[['---', 'syntax']]]);
  });
});

describe('live Markdown layer', () => {
  it('renders the same text it overlays, hidden from assistive tech', () => {
    const html = renderToStaticMarkup(createElement(LiveMarkdownLayer, { text: '# Hi\n**b**\n', textarea: createRef<HTMLTextAreaElement>() }));
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('pointer-events-none');
    // Text content (tags stripped) equals the draft, plus the zero-width
    // character that gives a trailing newline its line box.
    expect(html.replace(/<[^>]+>/g, '')).toBe('# Hi\n**b**\n\u200b');
  });
});

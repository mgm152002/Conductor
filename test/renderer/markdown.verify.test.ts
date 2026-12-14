import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Markdown, normalizeCodexCitations, splitMarkdownBlocks, stabilizeStreamingMarkdown } from '../../src/renderer/components/chat/Markdown';

const source = `# Heading one

## Heading two

A paragraph with **bold**, *italic*, ~~strike~~ and \`inline code\`.

> A quote

- item one
  - nested item
1. ordered
2. second

- [x] done
- [ ] open

| Name | Value |
| --- | ---: |
| Alpha | 1 |
| Beta | 2 |

[link](https://example.com)

\`\`\`ts
const x = 1;
\`\`\`
`;

it('renders GFM structures', () => {
  const html = renderToStaticMarkup(createElement(Markdown, { text: source }));
  console.log(html);
  expect(html).toContain('<h1');
  expect(html).toContain('<h2');
  expect(html).toContain('<strong');
  expect(html).toContain('<em');
  expect(html).toContain('<del');
  expect(html).toContain('<blockquote');
  expect(html).toContain('<ul');
  expect(html).toContain('<ol');
  expect(html).toContain('type="checkbox"');
  expect(html).toContain('<table');
  expect(html).toContain('<th');
  expect(html).toContain('<td');
  expect(html).toContain('overflow-x-auto');
  expect(html).toContain('<pre');
  expect(html).toContain('language-ts');
  // http(s) links open in the system browser (never in-app); other schemes stay inert.
  expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer"');
  expect(renderToStaticMarkup(createElement(Markdown, { text: "[x](javascript:alert(1)) [y](file:///etc/passwd)" }))).not.toContain('<a ');
});

it('does not render raw HTML', () => {
  const html = renderToStaticMarkup(
    createElement(Markdown, { text: '<script>alert(1)</script><b>bold</b>\n\nHi <img src="x" onerror="alert(1)">' }),
  );
  console.log('HTML:', html);
  expect(html).not.toContain('<script');
  expect(html).not.toContain('<b>');
  expect(html).not.toContain('onerror');
});

it('renders partial streaming text without crashing', () => {
  const html = renderToStaticMarkup(createElement(Markdown, { text: '## Stream\n\n- one\n- two' }));
  expect(html).toContain('Stream');
  expect(html).toContain('<li');
});

it('splits long markdown into memoizable blocks without breaking code fences, loose lists, or reference links', () => {
  const longPara = 'Alpha paragraph with enough text to cross the block-splitting threshold cleanly. '.repeat(4).trim();
  const codeBlock = '```ts\nconst a = 1;\n\nconst b = 2;\n```';
  const doc = `${longPara}\n\n${codeBlock}\n\nFinal paragraph here.`;
  const blocks = splitMarkdownBlocks(doc);
  expect(blocks).toEqual([longPara, codeBlock, 'Final paragraph here.']);

  const looseList = `${longPara}\n\n1. first item\n\n2. second item\n\nClosing note.`;
  const listBlocks = splitMarkdownBlocks(looseList);
  expect(listBlocks).toEqual([longPara, '1. first item\n\n2. second item', 'Closing note.']);

  const refDoc = `${longPara}\n\nSee [docs][1].\n\n[1]: https://example.com`;
  expect(splitMarkdownBlocks(refDoc)).toEqual([refDoc]);
});

it('formats Codex file citation directives as clickable local file links outside code', () => {
  const citation = 'Lecture 09 was unavailable.\n\n:codex-file-citation{path="/Users/manoj/Desktop/Cmpe272/output/pdf/CMPE-272-Final-Exam-Practice.pdf" purpose="output"}';
  const normalized = normalizeCodexCitations(citation);
  expect(normalized).toContain('[CMPE-272-Final-Exam-Practice.pdf](file:///Users/manoj/Desktop/Cmpe272/output/pdf/CMPE-272-Final-Exam-Practice.pdf)');
  const html = renderToStaticMarkup(createElement(Markdown, { text: citation }));
  expect(html).not.toContain(':codex-file-citation');
  expect(html).toContain('CMPE-272-Final-Exam-Practice.pdf');
  expect(html).toContain('<button');

  // Inline code and fenced code blocks keep literal directive text intact.
  const inCode = 'Literal `:codex-file-citation{path="/tmp/a.pdf"}`\n\n```\n:codex-file-citation{path="/tmp/b.pdf"}\n```';
  expect(normalizeCodexCitations(inCode)).toBe(inCode);

  // Incomplete trailing citation while streaming is suppressed until closed.
  expect(stabilizeStreamingMarkdown('Output:\n:codex-file-citation{path="/tmp/a.pdf"')).toBe('Output:\n');
});

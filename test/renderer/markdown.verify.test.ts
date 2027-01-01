import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Markdown, normalizeCodexCitations, normalizeTableNewlines, splitMarkdownBlocks, stabilizeStreamingMarkdown } from '../../src/renderer/components/chat/Markdown';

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

it('renders backslash-delimited equations in lists and display blocks', () => {
  const text = String.raw`1. **Burn rate.** \(2\%\div 0.1\%=20\times\).
2. **Budget used.** \(20\times 2/720=\boxed{5.6\%}\).

The general formula is

\[
\text{Budget consumed} = \frac{\text{Failed requests}}{\text{Allowed failures}}
\]

Dollar-delimited math still works: $x^2$.`;
  const html = renderToStaticMarkup(createElement(Markdown, { text }));

  expect(html.match(/class="katex"/g)).toHaveLength(4);
  expect(html.match(/class="katex-display"/g)).toHaveLength(1);
  expect(html.match(/<li\b/g)).toHaveLength(2);
  expect(html).toContain('<mfrac>');
});

it('keeps literal delimiters in code and renders a complete streamed equation', () => {
  const text = [
    'Inline code: `\\(x\\)`',
    '```tex',
    String.raw`\[x\]`,
    '```',
    '',
    String.raw`Escaped: \\(x\\).`,
    '',
    String.raw`Answer: \(x^2`,
  ].join('\n');
  const partial = renderToStaticMarkup(createElement(Markdown, { text, live: true }));
  const complete = renderToStaticMarkup(createElement(Markdown, { text: text + String.raw`\)`, live: true }));

  expect(partial).not.toContain('class="katex"');
  expect(complete.match(/class="katex"/g)).toHaveLength(1);
  expect(complete).toContain(String.raw`\(x\)`);
  expect(complete).toContain(String.raw`\[x\]`);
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

it('keeps currency amounts out of inline math while preserving real dollar math', () => {
  const prose = 'Half of it is the **$200.00** Mint Mobile payment (which is typically a multi-month/annual plan rather than a regular monthly cost), plus **$77.35** for HelloInterview and **$21.95** for cloud storage.';
  const proseHtml = renderToStaticMarkup(createElement(Markdown, { text: prose }));
  expect(proseHtml).not.toContain('class="katex"');
  expect(proseHtml).toContain('<strong class="font-semibold text-foreground">$200.00</strong>');
  expect(proseHtml).toContain('<strong class="font-semibold text-foreground">$77.35</strong>');
  expect(proseHtml).toContain('<strong class="font-semibold text-foreground">$21.95</strong>');

  // Mixing currency and real single-dollar or double-dollar math on the same line works cleanly.
  const mixed = 'It costs $50 for $x^2$ units, and display math $$a^2 + b^2 = c^2$$ still renders.';
  const mixedHtml = renderToStaticMarkup(createElement(Markdown, { text: mixed }));
  expect(mixedHtml).toContain('$50');
  expect(mixedHtml.match(/class="katex"/g)).toHaveLength(2);
});

it('renders financial tables cleanly even when a model emits a literal \\n after the separator row', () => {
  const brokenTable = [
    'Updated Monthly Summary (Sep – Dec 2026)',
    '',
    '| Month | Rent (Rounded) | Splitwise (Your Share) | Personal BofA Spend | Incoming Zelle Settlements | **Net Monthly Expense** |',
    '|---|---:|---:|---:|---:|---:|\\n| **Sep 2026** | $800.00 | $344.86 | $90.54 | -$92.28 | **$1,143.12** |',
    '| **Oct 2026** | $800.00 | $137.24 | $178.68 | $0.00 | **$1,115.92** |',
    '| **4-Month Total** | **$3,200.00** | **$806.68** | **$682.65** | **-$177.69** | **$4,511.64** |',
  ].join('\n');

  const html = renderToStaticMarkup(createElement(Markdown, { text: brokenTable }));
  expect(html).toContain('<table');
  expect(html).toContain('<thead');
  expect(html).toContain('<tbody');
  expect(html).not.toContain('class="katex"');
  expect(html).not.toContain('|---|');
  expect(html).not.toContain('\\n');
  expect(html).toContain('$800.00');
  expect(html).toContain('$1,143.12');
  expect(html).toContain('-$92.28');
  expect(html).toContain('$4,511.64');

  // Fenced code blocks and literal `\n` table cells remain untouched.
  const fenced = '```md\n|---|---:|\\n| a | b |\n```';
  expect(normalizeTableNewlines(fenced)).toBe(fenced);
  const literalCell = '| Escape | Meaning |\n|---|---|\n| \\n | Newline |';
  expect(normalizeTableNewlines(literalCell)).toBe(literalCell);
});

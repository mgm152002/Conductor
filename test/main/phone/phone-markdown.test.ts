import { describe, expect, it } from 'vitest';
import { phoneMarkdown } from '../../../src/main/phone/phone-markdown';
import { phoneChatVisuals } from '../../../src/main/phone/phone-visuals';

// Replies on the phone render with micromark + GFM, the parser under the
// Mac's chat, so the two read the same.

describe('phone markdown', () => {
  it('renders GitHub-flavoured markdown the way the Mac does', () => {
    const html = phoneMarkdown('# Plan\n\nOne line\nnext line\n\n| A | B |\n|:--|--:|\n| 1 | **2** |\n\n- [x] done\n- [ ] todo\n  - nested\n\n~~old~~ and `code`\n\n---\n\n1. first\n2. second');
    expect(html).toContain('<h1>Plan</h1>');
    expect(html).toContain('<p>One line\nnext line</p>');
    expect(html).toMatch(/<table>[\s\S]*<th align="left">A<\/th>[\s\S]*<td align="right"><strong>2<\/strong><\/td>/);
    expect(html).toContain('<input type="checkbox" disabled="" checked="" />');
    expect(html).toContain('<del>old</del>');
    expect(html).toContain('<hr />');
    expect(html).toContain('<ol>');
    expect(html).toMatch(/<li>[\s\S]*<ul>\s*<li>nested<\/li>/);
  });

  it('keeps fences as language-tagged code for the phone to turn into its own pieces', () => {
    expect(phoneMarkdown('```conductor-visual\nabc chart\n```')).toBe('<pre><code class="language-conductor-visual">abc chart\n</code></pre>');
  });

  it('never passes raw HTML or unsafe links through', () => {
    const html = phoneMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) and [ok](https://example.com)');
    expect(html).not.toMatch(/<script|<img|onerror="/);
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('<a href="https://example.com">ok</a>');
  });

  it('sends chat replies with their rendered HTML, and user messages as text', () => {
    const value = phoneChatVisuals({ thread: {}, messages: [{ role: 'user', content: '**hi**' }, { role: 'assistant', content: '| a |\n|---|\n| 1 |' }] }) as { messages: Array<{ content: string; html?: string }> };
    expect(value.messages[0]!.html).toBeUndefined();
    expect(value.messages[1]!.html).toContain('<table>');
  });
});

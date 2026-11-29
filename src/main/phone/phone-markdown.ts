import { micromark } from 'micromark';
import { gfm, gfmHtml } from 'micromark-extension-gfm';

// Replies on the phone render with the parser the Mac's chat uses
// (react-markdown and remark-gfm are built on micromark), so tables, task
// lists, strikethrough, nested lists, headings and paragraphs come out the
// same on both. micromark's defaults keep it safe to show: raw HTML in a
// reply stays visible text and links with unsafe protocols lose their href.
// Fenced blocks come out as <pre><code class="language-…">, which the phone
// turns into Conductor's own pieces (charts, diagrams, files, notes).

export function phoneMarkdown(text: string): string {
  try {
    return micromark(text, { extensions: [gfm()], htmlExtensions: [gfmHtml()] });
  } catch {
    return '';
  }
}

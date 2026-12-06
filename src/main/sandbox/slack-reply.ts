import { artifactFileName, splitArtifactBlocks } from '@shared/generated-artifacts';
import { generateArtifactFile } from '../artifacts/generate-artifact';

export interface SlackUpload {
  name: string;
  read(): Uint8Array | Promise<Uint8Array>;
}

export function prepareSlackReply(text: string): { markdown: string; files: SlackUpload[] } {
  const prose: string[] = [];
  const files: SlackUpload[] = [];
  for (const segment of splitArtifactBlocks(text)) {
    if (segment.type === 'markdown') {
      prose.push(segment.text
        .replace(/^\s*```conductor\.workingStyle[ \t]*\r?\n[\s\S]*?(?:^\s*```[ \t]*$|$(?![\s\S]))/gm, '')
        .replace(/^\s*```a2ui[ \t]*\r?\n[\s\S]*?(?:^\s*```[ \t]*$|$(?![\s\S]))/gm, 'Open this reply in Conductor to use its interactive form.'));
    } else if (segment.spec !== null) {
      const spec = segment.spec;
      files.push({ name: artifactFileName(spec), read: () => Buffer.from(generateArtifactFile(spec).dataBase64, 'base64') });
    } else {
      prose.push('Conductor could not generate one of the attached files.');
    }
  }
  return { markdown: prose.join('\n\n').trim(), files };
}

/** Slack accepts 12,000 characters of Markdown. Keep fenced code readable across posts. */
export function slackMarkdownChunks(markdown: string): string[] {
  const limit = 12_000;
  if (markdown.length <= limit) return [markdown];
  const chunks: string[] = [];
  let rest = markdown;
  let fence: { marker: string; opener: string } | undefined;
  while (rest.length > 0) {
    const prefix: string = fence === undefined ? '' : `${fence.opener}\n`;
    // Leave room to close a fence before sending and reopen it in the next post.
    const budget: number = limit - prefix.length - 260;
    let split: number = rest.length;
    if (split > budget) {
      const paragraph: number = rest.lastIndexOf('\n\n', budget - 2) + 2;
      const line: number = rest.lastIndexOf('\n', budget - 1) + 1;
      split = paragraph >= budget * 0.6 ? paragraph : line >= budget * 0.6 ? line : budget;
      if (/[\uD800-\uDBFF]/.test(rest.charAt(split - 1))) split -= 1;
    }
    const section: string = rest.slice(0, split);
    for (const match of section.matchAll(/^ {0,3}(`{3,256}|~{3,256})([^\r\n]{0,240})\r?$/gm)) {
      const marker: string = match[1]!;
      if (fence === undefined) fence = { marker, opener: match[0].trim() };
      else if (marker[0] === fence.marker[0] && marker.length >= fence.marker.length && match[2]?.trim() === '') fence = undefined;
    }
    chunks.push(`${prefix}${section}${fence === undefined ? '' : `\n${fence.marker}`}`);
    rest = rest.slice(split);
  }
  return chunks;
}

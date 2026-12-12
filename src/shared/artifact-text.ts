export interface Run { text: string; bold?: boolean; italic?: boolean; code?: boolean }

/** Parse **bold**, *italic*, `code`, and [label](url) into styled runs. */
export function parseInline(text: string): Run[] {
  const runs: Run[] = [];
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\n]+\*|(?<![\w])_[^_\n]+_(?![\w])|\[[^\]]+\]\([^)]*\))/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) runs.push({ text: text.slice(last, at) });
    const token = match[0];
    if (token.startsWith('**') || token.startsWith('__')) runs.push({ text: token.slice(2, -2), bold: true });
    else if (token.startsWith('`')) runs.push({ text: token.slice(1, -1), code: true });
    else if (token.startsWith('[')) runs.push({ text: /\[([^\]]+)\]/.exec(token)?.[1] ?? token });
    else runs.push({ text: token.slice(1, -1), italic: true });
    last = at + token.length;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs.filter((r) => r.text !== '');
}

const plainText = (runs: Run[]): string => runs.map((r) => r.text).join('');
export const stripInline = (text: string): string => plainText(parseInline(text));

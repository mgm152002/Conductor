// Tokenizer for the composer's live Markdown styling. It splits a draft into
// styled segments that, joined back together (lines with '\n'), reproduce the
// draft exactly — the styled layer sits under a transparent textarea, so every
// character must stay where the textarea puts it. Pure; no DOM.

export type MarkdownStyle =
  | 'syntax' // markers (#, **, `, >, [, ](…)) shown muted
  | 'heading'
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code' // inline code span content
  | 'fence' // a fenced code block line (``` lines and their content)
  | 'quote'
  | 'list' // list bullet / number
  | 'link' // link text or bare URL
  | 'url'; // the (target) of a [text](target) link

export interface MarkdownSegment {
  text: string;
  styles: readonly MarkdownStyle[];
}

export type MarkdownLine = MarkdownSegment[];

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^( {0,3})(#{1,6})(?=\s|$)/;
const QUOTE = /^( {0,3})((?:> ?)+)/;
const LIST = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(\[[ xX]\](?=\s))?/;
const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/;

function push(out: MarkdownSegment[], text: string, styles: readonly MarkdownStyle[]): void {
  if (text === '') return;
  const last = out[out.length - 1];
  if (last !== undefined && last.styles.length === styles.length && last.styles.every((s, i) => s === styles[i])) {
    last.text += text;
    return;
  }
  out.push({ text, styles });
}

const withStyle = (base: readonly MarkdownStyle[], ...add: MarkdownStyle[]): MarkdownStyle[] =>
  [...base, ...add.filter((s) => !base.includes(s))];

const isWord = (ch: string | undefined): boolean => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

/** Inline Markdown on one line: code spans, links, URLs, bold, italic, strikethrough. */
export function tokenizeInline(text: string, base: readonly MarkdownStyle[] = []): MarkdownSegment[] {
  const out: MarkdownSegment[] = [];
  let plain = '';
  const flush = (): void => { push(out, plain, base); plain = ''; };
  const emit = (segments: MarkdownSegment[]): void => { flush(); for (const s of segments) push(out, s.text, s.styles); };
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    const rest = text.slice(i);
    let m: RegExpExecArray | null;
    if (ch === '`' && (m = /^(`+)(?!`)([^\n]*?[^`])\1(?!`)/.exec(rest)) !== null) {
      const tick = m[1]!;
      emit([
        { text: tick, styles: withStyle(base, 'syntax') },
        { text: m[2]!, styles: withStyle(base, 'code') },
        { text: tick, styles: withStyle(base, 'syntax') },
      ]);
      i += m[0].length;
      continue;
    }
    if (ch === '[' && (m = /^\[([^\]\n]+)\]\(([^()\s]*(?:\s+"[^"]*")?)\)/.exec(rest)) !== null) {
      emit([
        { text: '[', styles: withStyle(base, 'syntax') },
        ...tokenizeInline(m[1]!, withStyle(base, 'link')),
        { text: '](', styles: withStyle(base, 'syntax') },
        { text: m[2]!, styles: withStyle(base, 'syntax', 'url') },
        { text: ')', styles: withStyle(base, 'syntax') },
      ]);
      i += m[0].length;
      continue;
    }
    if ((ch === 'h' || ch === 'w') && !isWord(text[i - 1]) && (m = /^(?:https?:\/\/|www\.)[^\s<>]*[^\s<>.,;:!?'")\]]/.exec(rest)) !== null) {
      emit([{ text: m[0], styles: withStyle(base, 'link') }]);
      i += m[0].length;
      continue;
    }
    if ((rest.startsWith('**') || rest.startsWith('__')) && (ch === '*' || !isWord(text[i - 1]))
      && (m = /^(\*\*|__)(?=\S)(.*?\S)\1/.exec(rest)) !== null && (ch === '*' || !isWord(text[i + m[0].length]))) {
      const mark = m[1]!;
      emit([
        { text: mark, styles: withStyle(base, 'syntax') },
        ...tokenizeInline(m[2]!, withStyle(base, 'bold')),
        { text: mark, styles: withStyle(base, 'syntax') },
      ]);
      i += m[0].length;
      continue;
    }
    if (rest.startsWith('~~') && (m = /^~~(?=\S)(.*?\S)~~/.exec(rest)) !== null) {
      emit([
        { text: '~~', styles: withStyle(base, 'syntax') },
        ...tokenizeInline(m[1]!, withStyle(base, 'strike')),
        { text: '~~', styles: withStyle(base, 'syntax') },
      ]);
      i += m[0].length;
      continue;
    }
    if ((ch === '*' || ch === '_') && text[i + 1] !== ch && (ch === '*' || !isWord(text[i - 1]))) {
      const re = ch === '*' ? /^\*(?=[^\s*])((?:[^*\n]|\*\*[^*\n]+\*\*)*?[^\s*])\*(?!\*)/ : /^_(?=[^\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/u;
      m = re.exec(rest);
      if (m !== null) {
        emit([
          { text: ch, styles: withStyle(base, 'syntax') },
          ...tokenizeInline(m[1]!, withStyle(base, 'italic')),
          { text: ch, styles: withStyle(base, 'syntax') },
        ]);
        i += m[0].length;
        continue;
      }
    }
    plain += ch;
    i += 1;
  }
  flush();
  return out;
}

/**
 * Tokenize a whole draft into lines of styled segments. Block structure:
 * fenced code (``` or ~~~, until the matching close), ATX headings, block
 * quotes, list items (with task checkboxes) and horizontal rules.
 */
export function tokenizeMarkdown(text: string): MarkdownLine[] {
  const lines = text.split('\n');
  const result: MarkdownLine[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const out: MarkdownSegment[] = [];
    if (fence !== null) {
      const close = FENCE.exec(line);
      if (close !== null && close[1]![0] === fence[0] && close[1]!.length >= fence.length && line.slice(close[0].length).trim() === '') {
        push(out, line, ['fence', 'syntax']);
        fence = null;
      } else push(out, line, ['fence']);
      result.push(out);
      continue;
    }
    const open = FENCE.exec(line);
    if (open !== null && !(open[1]![0] === '`' && line.slice(open[0].length).includes('`'))) {
      fence = open[1]!;
      push(out, line, ['fence', 'syntax']);
      result.push(out);
      continue;
    }
    if (RULE.test(line)) {
      push(out, line, ['syntax']);
      result.push(out);
      continue;
    }
    let rest = line;
    let base: MarkdownStyle[] = [];
    const quote = QUOTE.exec(rest);
    if (quote !== null) {
      push(out, quote[1]!, []);
      push(out, quote[2]!, ['quote', 'syntax']);
      rest = rest.slice(quote[0].length);
      base = ['quote'];
    }
    const heading = HEADING.exec(rest);
    if (heading !== null) {
      push(out, heading[1]!, base);
      push(out, heading[2]!, withStyle(base, 'heading', 'syntax'));
      for (const s of tokenizeInline(rest.slice(heading[0].length), withStyle(base, 'heading'))) push(out, s.text, s.styles);
      result.push(out);
      continue;
    }
    const list = LIST.exec(rest);
    if (list !== null) {
      push(out, list[1]!, base);
      push(out, list[2]!, withStyle(base, 'list'));
      push(out, list[3]!, base);
      if (list[4] !== undefined) push(out, list[4], withStyle(base, 'syntax'));
      rest = rest.slice(list[0].length);
    }
    for (const s of tokenizeInline(rest, base)) push(out, s.text, s.styles);
    result.push(out);
  }
  return result;
}

/** The draft the segments came from: the invariant the editor overlay depends on. */
export function joinMarkdownLines(lines: readonly MarkdownLine[]): string {
  return lines.map((line) => line.map((s) => s.text).join('')).join('\n');
}

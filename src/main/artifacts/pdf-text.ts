export type PdfFont = 'F1' | 'F2' | 'F3' | 'F4';
export interface PdfSpan { text: string; font: PdfFont }

// Standard Helvetica advances for ASCII 32–126 in 1/1000 em. Oblique has the
// same advances as regular Helvetica. Courier uses a fixed 600-unit advance.
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500,
  334, 260, 334, 584,
];
const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975,
  722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  333, 278, 333, 584, 556, 333,
  556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500,
  389, 280, 389, 584,
];

// WinAnsi punctuation outside Latin-1, in byte order from 128 to 159.
const WIN_ANSI = '€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ';

export function pdfEscape(text: string): string {
  return Array.from(text, (character) => {
    const code = character.codePointAt(0)!;
    if (code >= 32 && code <= 126) return /[\\()]/.test(character) ? `\\${character}` : character;
    if (code >= 160 && code <= 255) return `\\${code.toString(8)}`;
    const index = WIN_ANSI.indexOf(character);
    return index >= 0 && code !== 0 ? `\\${(128 + index).toString(8)}` : ' ';
  }).join('');
}

export function pdfTextWidth(text: string, font: PdfFont, size: number): number {
  if (font === 'F3') return Array.from(text).length * size * 0.6;
  const widths = font === 'F2' ? HELVETICA_BOLD : HELVETICA;
  let units = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    const base = character.normalize('NFD').charCodeAt(0);
    units += widths[code - 32] ?? widths[base - 32] ?? (character === '–' ? 556 : 1000);
  }
  return units * size / 1000;
}

/** Break on whitespace across style changes, splitting overlong words as needed. */
export function* wrapPdfSpans(spans: PdfSpan[], size: number, maxWidth: number): Generator<PdfSpan[]> {
  const tokens: { parts: PdfSpan[]; space: boolean }[] = [];
  for (const { text, font } of spans) {
    for (const part of text.match(/\s+|\S+/g) ?? []) {
      const space = /^\s/.test(part);
      const previous = tokens.at(-1);
      if (previous?.space !== space) tokens.push({ parts: [{ text: space ? ' ' : part, font }], space });
      else if (!space) previous.parts.push({ text: part, font });
    }
  }
  let line: PdfSpan[] = [];
  let lineWidth = 0;
  let space: PdfSpan | undefined;
  const append = (part: PdfSpan, width: number): void => {
    const previous = line.at(-1);
    if (previous?.font === part.font) previous.text += part.text;
    else line.push({ ...part });
    lineWidth += width;
  };
  for (const token of tokens) {
    if (token.space) { space = token.parts[0]; continue; }
    const widths = token.parts.map((part) => pdfTextWidth(part.text, part.font, size));
    const wordWidth = widths.reduce((total, width) => total + width, 0);
    const spaceWidth = space ? pdfTextWidth(space.text, space.font, size) : 0;
    if (lineWidth > 0 && lineWidth + spaceWidth + wordWidth > maxWidth) {
      yield line; line = []; lineWidth = 0;
    }
    if (lineWidth > 0 && space) append(space, spaceWidth);
    space = undefined;
    if (wordWidth <= maxWidth) {
      token.parts.forEach((part, index) => { append(part, widths[index]!); });
      continue;
    }
    for (const part of token.parts) {
      for (const character of part.text) {
        const width = pdfTextWidth(character, part.font, size);
        if (lineWidth > 0 && lineWidth + width > maxWidth) {
          yield line; line = []; lineWidth = 0;
        }
        append({ text: character, font: part.font }, width);
      }
    }
  }
  if (line.length > 0) yield line;
}

export function* wrapPdfCodeLine(text: string, maxColumns: number): Generator<string> {
  const expanded = text.replace(/\t/g, '    ');
  const characters = Array.from(expanded);
  const indent = /^ */.exec(expanded)![0].length;
  const continuation = ' '.repeat(Math.min(Math.floor(maxColumns / 3), indent + 2));
  let prefix = '';
  let start = 0;
  while (characters.length - start + prefix.length > maxColumns) {
    const limit = start + maxColumns - prefix.length;
    const halfway = Math.floor((start + limit) / 2);
    let end = limit;
    while (end > halfway && characters[end] !== ' ') end -= 1;
    if (end === halfway) end = limit;
    yield prefix + characters.slice(start, end).join('');
    start = end;
    while (characters[start] === ' ') start += 1;
    prefix = continuation;
  }
  if (start < characters.length || start === 0) yield prefix + characters.slice(start).join('');
}
